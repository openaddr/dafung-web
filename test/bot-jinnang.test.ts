// 锦囊 bot 策略单测(#148/T6):策略表逐牌「用/不用 + 目标选择」、
// 策略决策不掷骰。代打行为单源(#580):托管/接管代驾与 bot 同走 botAct 裸调,
// 无独立口径,本套件的策略断言即代打口径。
// 缝约定同 test/jinnang.test.ts
// (makeEngine/finishSetup/armJinnang 模式复制,不 import 测试文件;只测引擎公共面
// + bot 纯决策入口 jinnangIntent)。
import { describe, it, expect } from "bun:test";
import type { GameEngine } from "@dafung/core/engine/authority";
import type { SeatConfig } from "@dafung/core/engine/authority";
import { type Dice } from "@dafung/core/engine/dice";
import { botAct, jinnangIntent } from "@dafung/core/engine/bot";
import {
  armPhase,
  armStratagem,
  giveJinnang,
  grantProperty,
  placePlayer,
  setDefense,
} from "@dafung/core/engine/planter";
import { armUnopposedJinnang as armJinnang } from "./jinnang-hand";
import { makeBotGame as makeEngine, prepareBotGame } from "./guanzhong-opening";

const SEATS3: SeatConfig[] = [
  { name: "A", isBot: false, guohao: "魏" },
  { name: "B", isBot: true },
  { name: "C", isBot: true },
];

/** 完成开局，将待测的出牌者置于座位 0。 */
function prepared(seed?: number, seats?: SeatConfig[]) {
  const e = prepareBotGame(seed, seats);
  armPhase(e, { activeIndex: 0 });
  return e;
}

/** 骰子替身:nextFloat 恒返回 float 并计数(dice 字段 readonly 只挡编译,测试注入走断言)。 */
function stubDice(e: GameEngine, float = 0.99) {
  let calls = 0;
  const dice: Dice = {
    roll: () => {
      throw new Error("测试路径不应 roll");
    },
    rollDie: () => {
      throw new Error("测试路径不应 rollDie");
    },
    nextFloat: () => {
      calls++;
      return float;
    },
    getRngState: () => 0,
    setRngState: () => {},
  };
  (e as unknown as { dice: Dice }).dice = dice;
  return { calls: () => calls };
}

describe("锦囊 bot 策略(#148)", () => {
  it("用无目标的急行令当投石，托管接手时沿用投石的目标段", () => {
    const e = makeEngine();
    armPhase(e, { phase: "Playing", round: 13, turnPhase: "AwaitingJinnang", activeIndex: 1 });
    armStratagem(e, "投石");
    giveJinnang(e, 1, ["急行令"]);
    grantProperty(e, 0, e.board.at(13).propertyId, 1);
    e.submitCommand({ type: "useJinnang", cardId: "急行令", handIndex: 0, asCardId: "投石" });
    botAct(e);
    expect(e.players[0].properties).toMatchObject([{ defense: 37 }]);
    expect(e.jinnangDiscard).toEqual(["急行令"]);
  });

  it("电脑用冲车攻陷第三格的敌城，城主棋子靠近也打不到第四格的城", () => {
    const e = makeEngine();
    const near = e.board.at(13);
    const far = e.board.at(12);
    armPhase(e, { phase: "Playing", turnPhase: "AwaitingJinnang", activeIndex: 1 });
    placePlayer(e, 1, 16);
    placePlayer(e, 0, 16);
    giveJinnang(e, 1, ["冲车"]);
    grantProperty(e, 0, near.propertyId, 1);
    setDefense(e, 0, near.propertyId, 5);
    grantProperty(e, 0, far.propertyId, 3);
    setDefense(e, 0, far.propertyId, 5);

    botAct(e);

    expect(e.findOwner(near.propertyId)?.id).toBe(e.players[1].id);
    expect(e.players[1].properties).toMatchObject([
      { propertyId: near.propertyId, defense: 40, damageRanking: [] },
    ]);
    expect(e.players[0].properties).toMatchObject([{ propertyId: far.propertyId, defense: 5 }]);
    expect(e.players[1].jinnangHand).toEqual([]);
  });

  it("电脑打出急行令并累计这次行军的步数", () => {
    const e = makeEngine();
    armPhase(e, { phase: "Playing", turnPhase: "AwaitingJinnang", activeIndex: 1 });

    armJinnang(e, ["急行令"]);
    botAct(e);
    expect(e.marchBonus).toBe(1);
    expect(e.activePlayer.jinnangHand).toEqual([]);
    expect(e.turnPhase).toBe("Roll");
  });

  it("横征暴敛:可用即用,无目标段直接执行,收卷进 Roll", () => {
    const e = prepared();
    const user = armJinnang(e, ["横征暴敛"]);
    e.players[1].cash = 550;
    const before = user.cash;
    const deckBefore = e.jinnangDeckCount;
    botAct(e);
    expect(e.players[1].cash).toBe(530);
    expect(user.cash).toBe(before + 20);
    expect(user.jinnangHand).toEqual([]);
    expect(e.turnPhase).toBe("Roll");
    expect(e.jinnangDeckCount).toBe(deckBefore); // 用牌不抽牌
  });

  it("电脑用随机应变从本席候选换掉一项技能，继续本回合", () => {
    const e = prepared();
    e.gainSkill(e.activeIndex, "jixing");
    const user = armJinnang(e, ["随机应变"]);
    const turn = e.turnNumber;
    botAct(e);
    expect(e.turnPhase).toBe("AwaitingSkillSwap");
    const candidates = e.pendingSkillSwap!.candidates;
    expect(user.jinnangHand).toEqual([]);
    botAct(e);
    expect(user.heldSkills).toHaveLength(1);
    expect(candidates).toContain(user.heldSkills[0].skillId);
    expect(e.activePlayer).toBe(user);
    expect(e.turnNumber).toBe(turn);
  });

  it("bot 与托管共用的出牌逻辑可连续打出两张同标签锦囊", () => {
    const e = prepared();
    const user = armJinnang(e, ["横征暴敛", "横征暴敛"]);
    const target = e.players.find((p) => p !== user)!;
    target.cash = 500;
    botAct(e);
    expect(user.jinnangHand).toEqual([]);
    expect(e.jinnangDiscard).toEqual(["横征暴敛", "横征暴敛"]);
    expect(target.cash).toBe(460);
    expect(e.turnPhase).toBe("Roll");
  });

  it("兵粮寸断:仅对当前身价领先者;自己是领先者则今不用", () => {
    // 对手领先(netWorth=现金)→ 用在其身
    const e = prepared();
    e.players[1].cash = e.players[0].cash + 500;
    const user = armJinnang(e, ["兵粮寸断"]);
    botAct(e);
    expect(e.players[1].skipNextDraw).toBe(true);
    expect(user.jinnangHand).toEqual([]);
    expect(e.turnPhase).toBe("Roll");

    // 自己领先 → 无的放矢,今不用
    const e2 = prepared();
    e2.players[0].cash = e2.players[1].cash + 500;
    const user2 = armJinnang(e2, ["兵粮寸断"]);
    botAct(e2);
    expect(e2.players[1].skipNextDraw).toBe(false);
    expect(user2.jinnangHand).toEqual(["兵粮寸断"]);
    expect(e2.turnPhase).toBe("Roll");
  });

  it("窃玉偷香:目标=珍宝最多者(并列取座位序小);执行夺一张", () => {
    const e = prepared(42, SEATS3);
    const user = e.players[0];
    e.players[1].treasures.push({ id: "t1", name: "和氏璧", level: 3 });
    e.players[2].treasures.push(
      { id: "t2", name: "随侯珠", level: 2 },
      { id: "t3", name: "良玉", level: 1 },
    );
    expect(jinnangIntent(e, "窃玉偷香").targets).toEqual([2, 1]); // 2 件 > 1 件
    e.players[1].treasures.push({ id: "t4", name: "夜光璧", level: 2 }); // 2=2 并列 → 座位序小在前
    expect(jinnangIntent(e, "窃玉偷香").targets).toEqual([1, 2]);
    armJinnang(e, ["窃玉偷香"]);
    botAct(e);
    expect(user.treasures.length).toBe(1); // 夺得一张
    expect(e.players[1].treasures.length).toBe(1); // 目标 2→1
    expect(e.players[2].treasures.length).toBe(2); // 非目标原样
    expect(e.turnPhase).toBe("Roll");
  });

  it("火烧连营按命中敌城数、等级和与格序选择火源，可从第 3 格起火", () => {
    const e = makeEngine(42, SEATS3);
    armPhase(e, { phase: "Playing", activeIndex: 0 });
    const city = (i: number) => e.board.at(i).propertyId;
    grantProperty(e, 1, city(2), 2);
    grantProperty(e, 1, city(5), 3);
    grantProperty(e, 1, city(6), 3);
    grantProperty(e, 2, city(9), 4);
    armJinnang(e, ["火烧连营"]);
    placePlayer(e, 0, 15);
    expect(jinnangIntent(e, "火烧连营")).toEqual({ use: false, targets: [] });

    placePlayer(e, 0, 5);
    expect(jinnangIntent(e, "火烧连营")).toEqual({ use: true, targets: [4, 5, 7, 8, 3, 6, 2] });
    // 移到 1 后，只有从前方第 3 格起火才能同时命中 5 和 6。
    placePlayer(e, 0, 1);
    botAct(e);
    expect(e.players[1].properties).toMatchObject([
      { propertyId: city(2), defense: 30 },
      { propertyId: city(5), defense: 17 },
      { propertyId: city(6), defense: 17 },
    ]);
    expect(e.activePlayer.jinnangHand).toEqual([]);
    expect(e.turnPhase).toBe("Roll");
  });

  it("军情密探:自己手牌 ≥2 才用(bot 拿信息无用)", () => {
    const e = prepared(42, SEATS3);
    armJinnang(e, ["军情密探"]);
    expect(jinnangIntent(e, "军情密探").use).toBe(false); // 手牌 1
    giveJinnang(e, e.activeIndex, ["军情密探", "随机应变"]);
    expect(jinnangIntent(e, "军情密探").use).toBe(true); // 手牌 2
    // 固定并列最高现金，避免各席选都后余银不同影响结果。
    e.players[1].cash = 1000;
    e.players[2].cash = 1000;
    expect(jinnangIntent(e, "军情密探").targets![0]).toBe(1); // 并列取座位序小
  });

  it("军情密探手牌达标时由电脑使用并进入弃牌堆", () => {
    const e = prepared(42, SEATS3);
    e.players[0].cash = 1000;
    e.players[1].cash = 900;
    armJinnang(e, ["军情密探", "横征暴敛"]);
    botAct(e);
    expect(e.jinnangDiscard).toContain("军情密探");
    expect(e.gameEvents).toContainEqual(expect.objectContaining({ kind: "peekApplied" }));
    expect(e.turnPhase).toBe("Roll");
  });

  it("策略决策不掷骰:各场景 nextFloat 零调用、牌库计数不变", () => {
    const scenario = (arm: (e: GameEngine) => void, tweak?: (e: GameEngine) => void) => {
      const x = prepared();
      tweak?.(x);
      arm(x);
      const deckBefore = x.jinnangDeckCount;
      const d = stubDice(x, 0.99);
      botAct(x);
      return { calls: d.calls(), deckDelta: x.jinnangDeckCount - deckBefore, phase: x.turnPhase };
    };
    // 横征暴敛(可用即用,执行无骰)
    expect(
      scenario(
        (x) => armJinnang(x, ["横征暴敛"]),
        (x) => {
          x.players[1].cash = 300;
        },
      ),
    ).toEqual({ calls: 0, deckDelta: 0, phase: "Roll" });
    // 兵粮寸断(对手领先,目标段两步推进)
    expect(
      scenario(
        (x) => armJinnang(x, ["兵粮寸断"]),
        (x) => {
          x.players[1].cash += 500;
        },
      ),
    ).toEqual({ calls: 0, deckDelta: 0, phase: "Roll" });
    // 唯反应牌(#281):不参评出牌阶段,恒今不用
    expect(scenario((x) => armJinnang(x, ["识破诡计"]))).toEqual({
      calls: 0,
      deckDelta: 0,
      phase: "Roll",
    });
    expect(scenario((x) => armJinnang(x, ["兵粮寸断"]))).toEqual({
      calls: 0,
      deckDelta: 0,
      phase: "Roll",
    });
  });
});
