// 通过引擎公共方法验证「八面威风」的骰面数、三种掷骰场景与钉骰范围。
// 签面字符共用 constants.SIGN_FACES;场景由 planter 构造(ADR-0065)。
import { describe, it, expect } from "bun:test";
import type { GameEngine } from "@dafung/core/engine/authority";
import type { SeatConfig } from "@dafung/core/engine/authority";
import { YINGZI_DIE_FACES } from "@dafung/core/engine/dice";
import { SIGN_FACES } from "@dafung/core/engine/constants";
import {
  YINGZI_SKILL_ID,
  skillDieFaces,
  isActiveSkill,
  isStaticSkill,
  isTriggerSkill,
  skillById,
} from "@dafung/core/engine/skills";
import type { GameEvent } from "@dafung/core/engine/game-events";
import { armPhase, giveJinnang, pinDice, placePlayer, setCash } from "@dafung/core/engine/planter";

import { unownedRoute } from "./city-route";
import { prepareEmptyHands as prepared } from "./guanzhong-opening";
import { setSealPair } from "./treasure-deck";

const SEATS2: SeatConfig[] = [
  { name: "A", isBot: false, guohao: "魏" },
  { name: "B", isBot: false, guohao: "蜀" },
];

function marchCorridor(e: GameEngine, moverSeat: number) {
  const route = unownedRoute(e, 9);
  placePlayer(e, moverSeat, route[0].index);
  armPhase(e, { turnPhase: "Roll" });
  return route;
}

/** 拼点结算事件速读(同 test/reaction-window.test.ts 口径)。 */
const duelEventsOf = (e: GameEngine) =>
  e
    .snapshot()
    .events.filter(
      (ev): ev is Extract<GameEvent, { kind: "duelResolved" }> => ev.kind === "duelResolved",
    );

describe("八面威风的技能类型与骰面数（#1390）", () => {
  it("八面威风是持续生效的静态技能", () => {
    const s = skillById(YINGZI_SKILL_ID);
    expect(isStaticSkill(s)).toBe(true);
    expect(isTriggerSkill(s)).toBe(false);
    expect(isActiveSkill(s)).toBe(false);
  });

  it("签面字表钉(呈现面单源):「一」至「八」", () => {
    expect(SIGN_FACES).toEqual(["一", "二", "三", "四", "五", "六", "七", "八"]);
    expect(SIGN_FACES).toHaveLength(YINGZI_DIE_FACES);
  });

  it("两席都学会八面威风后，换下技能的那一席恢复使用六面骰", () => {
    const e = prepared();
    expect(e.players.map((player) => player.heldSkills)).toEqual([[], []]);
    e.gainSkill(0, "yingzi");
    e.gainSkill(1, "yingzi");
    expect([skillDieFaces(e, 0), skillDieFaces(e, 1)]).toEqual([8, 8]);
    e.replaceSkill(0, "yingzi", "huogong");
    expect([skillDieFaces(e, 0), skillDieFaces(e, 1)]).toEqual([6, 8]);
    expect(e.players[0].learnedSkillIds).toEqual(["yingzi", "huogong"]);
  });
});

describe("八面威风在行军、拼点与探宝中的结算", () => {
  it("持有八面威风时掷出 8 点，行军 8 步，签面显示「八」且无加成", () => {
    const e = prepared();
    const moverSeat = e.players.indexOf(e.activePlayer);
    e.gainSkill(moverSeat, YINGZI_SKILL_ID);
    const route = marchCorridor(e, moverSeat);
    pinDice(e, "march", [8]);
    e.rollAndMove();
    expect(e.players[moverSeat].position).toBe(route[8].index);
    const roll = e.log.filter((l) => l.category === "roll").pop()!;
    expect(roll.brief).toContain("八"); // 签面字表随域(SIGN_FACES 单源)
    expect(roll.detail).toContain("die=8");
    expect(roll.detail).toContain("bonus=0"); // 面数非步数加成:零加成(八面 ≠ +N 步)
  });

  it("未持有八面威风时，行军掷 7 点会报错，掷 6 点照常移动", () => {
    const e = prepared();
    const moverSeat = e.players.indexOf(e.activePlayer);
    const route = marchCorridor(e, moverSeat);
    pinDice(e, "march", [7]); // 钉骰允许 1 至 8 点，掷骰时再检查持有的技能。
    expect(() => e.rollAndMove()).toThrow(/钉值 7 超本次掷骰面数 6/);
    // 同一场换钉 6:六面世界行军照常(替身消费炸前已耗尽自还原,可重钉)
    pinDice(e, "march", [6]);
    e.rollAndMove();
    expect(e.players[moverSeat].position).toBe(route[6].index);
  });

  it("拼点时八面威风可掷出 8 点胜过 5 点，普通骰掷出 7 点报错", () => {
    const seats = [...SEATS2, { name: "C", isBot: false, guohao: "吴" }];
    const rollDuel = (e: GameEngine, dice: number[]) => {
      armPhase(e, { phase: "Playing", activeIndex: 2, turnPhase: "EndTurn" });
      for (const seat of [0, 1]) {
        giveJinnang(e, seat, []);
        setCash(e, seat, e.targetNetWorth);
      }
      pinDice(e, "duel", dice);
      e.endTurn();
    };
    const e = prepared(42, seats);
    e.gainSkill(1, YINGZI_SKILL_ID);
    rollDuel(e, [5, 8]);
    expect(duelEventsOf(e)[0]).toMatchObject({
      sides: [
        { seat: 0, roll: 5 },
        { seat: 1, roll: 8 },
      ],
      winnerSeat: 1,
    });
    // 双方都没有八面威风，第一席只能掷六面骰。
    expect(() => rollDuel(prepared(42, seats), [7, 1])).toThrow(/钉值 7 超本次掷骰面数 6/);
  });

  it("探宝抽中传国玉玺后，持有八面威风可掷出八点得宝，普通骰掷出六点则归堆", () => {
    const withYingzi = prepared();
    const withoutYingzi = prepared();
    const [seal, kept] = setSealPair(withYingzi);
    setSealPair(withoutYingzi);
    withYingzi.gainSkill(withYingzi.activeIndex, YINGZI_SKILL_ID);
    for (const engine of [withYingzi, withoutYingzi]) {
      // 两局都抽到第一件，随后掷出各自骰子的最高点数。
      engine.dice.setRngState(45);
      engine.drawTreasureAt(engine.activePlayer, "探宝测试城");
    }
    expect(withYingzi.gameEvents.find((event) => event.kind === "treasureExplored")).toMatchObject({
      outcome: { kind: "gained", treasure: { id: seal.id, level: 7 }, die: 8 },
    });
    expect(withYingzi.activePlayer.treasures).toEqual([seal]);
    expect(withYingzi.treasureDeck).toEqual([kept]);
    expect(
      withoutYingzi.gameEvents.find((event) => event.kind === "treasureExplored"),
    ).toMatchObject({
      outcome: { kind: "missed", treasure: { id: seal.id, level: 7 }, die: 6 },
    });
    expect(withoutYingzi.activePlayer.treasures).toEqual([]);
    expect(withoutYingzi.treasureDeck).toEqual([kept, seal]);
  });
});

describe("八面威风与六六大顺", () => {
  it("对手用八面骰行军时，六六大顺只在原骰为 6 点时生效", () => {
    const holderSetup = (seed: number) => {
      const eng = prepared(seed);
      const moverSeat = eng.players.indexOf(eng.activePlayer);
      const holderSeat = (moverSeat + 1) % eng.players.length;
      eng.gainSkill(moverSeat, YINGZI_SKILL_ID);
      eng.gainSkill(holderSeat, "zhijin");
      marchCorridor(eng, moverSeat);
      return { eng, holderSeat };
    };
    // 掷出 8 点时不触发六六大顺。
    const a = holderSetup(42);
    const cash0 = a.eng.players[a.holderSeat].cash;
    pinDice(a.eng, "march", [8]);
    a.eng.rollAndMove();
    expect(a.eng.players[a.holderSeat].cash).toBe(cash0);
    // 掷出 6 点时，六六大顺给持有者 50 两。
    const b = holderSetup(42);
    const cashB = b.eng.players[b.holderSeat].cash;
    pinDice(b.eng, "march", [6]);
    b.eng.rollAndMove();
    expect(b.eng.players[b.holderSeat].cash).toBe(cashB + 50);
  });
});
