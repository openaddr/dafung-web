// 技能扩展包现役技能、效果注册与引擎结算。
import { describe, it, expect } from "bun:test";
import { GameEngine } from "@dafung/core/engine/authority";
import type { EngineConfig, SeatConfig } from "@dafung/core/engine/authority";
import { createDice } from "@dafung/core/engine/dice";
import { isTriggerSkill, skillById } from "@dafung/core/engine/skills";
import { EFFECTS } from "@dafung/core/engine/effects";
import { MOMENTS } from "@dafung/core/engine/timing";
import {
  armPhase,
  armVisitor,
  giveTreasure,
  grantProperty,
  pinDice,
  placePlayer,
  setCash,
} from "@dafung/core/engine/planter";
import { TREASURES } from "@dafung/core/engine/treasures";
import { readWarReport } from "@dafung/core/protocol/seat-queries";
import { projectGameLog } from "@dafung/core/room/seat-projection";
import guanzhongData from "../packages/core/maps/guanzhong.json";
import { answerRoundSkillDraft } from "./round-skill-answers";
import { loadMap } from "@dafung/core/engine/board-loader";

import { unownedRoute } from "./city-route";

const MAP = loadMap(guanzhongData);

const SEATS2: SeatConfig[] = [
  { name: "A", isBot: false, guohao: "魏" },
  { name: "B", isBot: false, guohao: "蜀" },
];
const SEATS3: SeatConfig[] = [
  { name: "A", isBot: false, guohao: "魏" },
  { name: "B", isBot: false, guohao: "蜀" },
  { name: "C", isBot: false, guohao: "吴" },
];

function makeEngine(seed = 42, seats: SeatConfig[] = SEATS2): GameEngine {
  const cfg: EngineConfig = {
    seats,
    targetNetWorth: 30000,
    startingCash: 10000,
    startingTreasures: 0,
  };
  return new GameEngine(MAP.board, MAP.catalog, createDice(seed), cfg);
}

/** 驱动选都到完成(人类选第一个空城)= finishSetup 真实路径;全员手牌清空(锦囊相位
 *  inert, reaction 窗不被暗牌误开)。 */
function finishSetup(e: GameEngine) {
  e.beginCapitalSelection();
  let guard = 0;
  while (e.phase === "Setup" && guard++ < 50) {
    const idx = e.currentSetupPlayerIndex;
    if (idx < 0) break;
    if (e.players[idx].isBot) e.aiSetupStep();
    else {
      const capIdx = e.firstAvailableCapitalIndex();
      if (capIdx < 0) break;
      e.pickCapital(idx, capIdx);
    }
  }
  e.players.forEach((p) => {
    p.jinnangHand = [];
    p.jinnangHandCount = 0;
  });
  if (e.turnPhase === "AwaitingJinnang") e.resolveJinnang(null);
}

function prepared(seed?: number, seats?: SeatConfig[]) {
  const e = makeEngine(seed, seats);
  finishSetup(e);
  return e;
}

/** 扩展包现役技能。 */
const NEW_IDS = ["delongwangshu", "shengougolei", "chubianbujing", "suifeng"] as const;

const AT = (pid: string) => MAP.board.tiles.find((t) => t.propertyId === pid)!.index;

function marchCorridor(e: GameEngine, owner: number, die: number) {
  const [start, passed, end] = unownedRoute(e, 3);
  grantProperty(e, owner, passed.propertyId, 3);
  placePlayer(e, e.activeIndex, start.index);
  armPhase(e, { turnPhase: "Roll" });
  pinDice(e, "march", [die]);
  return end.index;
}

describe("技能扩展内容包:数据形制(#1145)", () => {
  it("现役技能形制(#1145 表逐行:id×时机×效果×初值×scope,终稿形制)", () => {
    const rows = NEW_IDS.map((id) => {
      const s = skillById(id);
      if (!isTriggerSkill(s)) throw new Error(`${id} 应为被动技(数据 bug)`);
      return [s.id, s.when, s.effect, s.params, s.scope ?? "self"];
    });
    expect(rows).toEqual([
      ["delongwangshu", "TreasureGained", "gainCash", { amount: 20 }, "self"],
      ["shengougolei", "MarchPassedCity", "cashOnOwnCityPassed", { amount: 20 }, "any"],
      ["chubianbujing", "JinnangAnnounced", "cashIfTargetedByJinnang", { amount: 10 }, "others"],
      ["suifeng", "TurnStart", "gainCash", { amount: 2 }, "any"],
    ]);
  });

  it("时机/效果对号:扩展技 when 皆在 MOMENTS 注册表、effect 皆在 EFFECTS 注册表(零新时机)", () => {
    for (const id of NEW_IDS) {
      const s = skillById(id);
      if (!isTriggerSkill(s)) throw new Error(`${id} 应为被动技(数据 bug)`);
      expect(MOMENTS).toContain(s.when);
      expect(typeof EFFECTS[s.effect]).toBe("function");
    }
  });

  it("两个扩展效果入注册表;得陇望蜀和岁俸纯参数复用 gainCash 零新 fn", () => {
    for (const fn of ["cashOnOwnCityPassed", "cashIfTargetedByJinnang"]) {
      expect(typeof EFFECTS[fn]).toBe("function");
    }
    for (const id of ["delongwangshu", "suifeng"]) {
      const s = skillById(id);
      if (!isTriggerSkill(s)) throw new Error(`${id} 应为被动技(数据 bug)`);
      expect(s.effect).toBe("gainCash");
    }
  });
});

describe("技能扩展内容包:引擎行为(命中/不命中/数值/受益人)", () => {
  it("得陇望蜀:得宝 +20 两;他人得宝不触发(scope self)", () => {
    const e = prepared();
    const meSeat = e.players.indexOf(e.activePlayer);
    const otherSeat = (meSeat + 1) % e.players.length;
    e.gainSkill(meSeat, "delongwangshu");
    const cash0 = e.players[meSeat].cash;
    const [myTreasure, otherTreasure] = TREASURES;
    giveTreasure(e, meSeat, [myTreasure]);
    e.dispatchMoment("TreasureGained", { subject: meSeat, treasureId: myTreasure.id });
    expect(e.players[meSeat].cash).toBe(cash0 + 20);
    giveTreasure(e, otherSeat, [otherTreasure]);
    e.dispatchMoment("TreasureGained", {
      subject: otherSeat,
      treasureId: otherTreasure.id,
    });
    expect(e.players[meSeat].cash).toBe(cash0 + 20);
  });

  it("清偿交割在公开战报逐席记录技能入账，渔利的触发款与实得金额各自可读", () => {
    const e = prepared(11, SEATS3);
    const tradeCity = "prop-xianyang";
    const offered = TREASURES.find((treasure) => treasure.id === "edict")!;
    const liquidation = TREASURES.find((treasure) => treasure.id === "duanxian")!;
    e.gainSkill(0, "delongwangshu");
    e.gainSkill(2, "yuli");
    setCash(e, 0, 500);
    setCash(e, 1, 9000);
    setCash(e, 2, 9000);
    giveTreasure(e, 0, [liquidation]);
    giveTreasure(e, 1, [offered]);
    grantProperty(e, 1, tradeCity, 1);
    placePlayer(e, 0, AT(tradeCity));
    armVisitor(e, tradeCity, 1);
    armPhase(e, { activeIndex: 0, turnPhase: "AwaitingTreasureOwner" });
    const logOffset = e.log.length;

    e.submitCommand({
      type: "resolveTreasureOwner",
      action: { type: "premium", treasureId: offered.id },
    });
    expect(e.turnPhase).toBe("AwaitingBankruptcySettle");
    e.submitCommand({
      type: "confirmBankruptcySettle",
      assets: [{ kind: "treasure", id: liquidation.id }],
    });

    expect(e.players.map((player) => player.cash)).toEqual([120, 10000, 9020]);
    expect(e.gameEvents).toContainEqual(
      expect.objectContaining({ kind: "treasureTraded", price: 1000, fromReserve: true }),
    );
    expect(
      e.gameEvents.filter((event) => event.kind === "cashChanged" && event.reason === "skill"),
    ).toMatchObject([
      { seat: 0, delta: 20 },
      { seat: 2, delta: 20 },
    ]);
    const publicLog = projectGameLog(e.log, logOffset);
    const trigger = publicLog.find((line) => line.detail.startsWith("skillFire owner=p2 "));
    expect(trigger?.detail).toContain("moment=CashLost subject=p0 die=- amount=1000 ");
    expect(trigger?.amount).toBeUndefined();
    const cashRows = publicLog.filter((line) => line.detail.startsWith("skillCash "));
    expect(cashRows).toMatchObject([
      {
        player: "魏",
        detail:
          "skillCash owner=p0 seat=0 skill=delongwangshu moment=TreasureGained delta=20 cashAfter=120",
        amount: 20,
      },
      {
        player: "吴",
        detail: "skillCash owner=p2 seat=2 skill=yuli moment=CashLost delta=20 cashAfter=9020",
        amount: 20,
      },
    ]);
    const cashBySeat = e.players.map(({ guohao }) =>
      publicLog.reduce(
        (total, line) => (line.player === guohao ? total + (line.amount ?? 0) : total),
        0,
      ),
    );
    expect(cashBySeat).toEqual([-380, 1000, 20]);
    expect(readWarReport(publicLog).map((entry) => entry.brief)).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/得陇望蜀.*获得 20 两/),
        expect.stringMatching(/渔利.*获得 20 两/),
      ]),
    );
  });

  it("深沟高垒:他人途经你城不停留 +20 两(受益人=城主);落点即你城不算;途经他人城不触发", () => {
    // 掷两步经过技能持有者的城，再停在无主城。
    const e = prepared();
    const moverSeat = e.players.indexOf(e.activePlayer);
    const holderSeat = (moverSeat + 1) % e.players.length;
    e.gainSkill(holderSeat, "shengougolei");
    const destination = marchCorridor(e, holderSeat, 2);
    const cash0 = e.players[holderSeat].cash;
    e.rollAndMove();
    expect(e.players[moverSeat].position).toBe(destination); // 不停留
    expect(e.players[holderSeat].cash).toBe(cash0 + 20);
    // 不命中一:落点即城主城(骰 1)——落点格引擎不派 MarchPassedCity
    const e2 = prepared();
    const mover2 = e2.players.indexOf(e2.activePlayer);
    const holder2 = (mover2 + 1) % e2.players.length;
    e2.gainSkill(holder2, "shengougolei");
    marchCorridor(e2, holder2, 1);
    const cash2 = e2.players[holder2].cash;
    e2.rollAndMove();
    expect(e2.players[holder2].cash).toBe(cash2);
    // 不命中二:途经的是第三方之城
    const e3 = prepared(42, SEATS3);
    const mover3 = e3.players.indexOf(e3.activePlayer);
    const holder3 = (mover3 + 1) % 3;
    const third3 = (mover3 + 2) % 3;
    e3.gainSkill(holder3, "shengougolei");
    marchCorridor(e3, third3, 2);
    const cash3 = e3.players[holder3].cash;
    e3.rollAndMove();
    expect(e3.players[holder3].cash).toBe(cash3);
  });

  it("兵粮寸断触发被指定者的处变不惊", () => {
    const e = prepared();
    const casterSeat = e.players.indexOf(e.activePlayer);
    const victimSeat = (casterSeat + 1) % e.players.length;
    e.gainSkill(victimSeat, "chubianbujing");
    const caster = e.players[casterSeat];
    caster.jinnangHand = ["兵粮寸断"];
    caster.jinnangHandCount = 1;
    e.turnPhase = "AwaitingJinnang";
    const cash0 = e.players[victimSeat].cash;
    e.resolveJinnang("兵粮寸断"); // 入目标段
    e.resolveJinnang("兵粮寸断", [victimSeat]); // 宣布 + 结算
    expect(e.players[victimSeat].skipNextDraw).toBe(true);
    expect(e.players[victimSeat].cash).toBe(cash0 + 10);
    // 不命中:同计指向第三人(无人持技)
    const e3 = prepared(42, SEATS3);
    const caster3 = e3.players.indexOf(e3.activePlayer);
    const holder3 = (caster3 + 1) % 3;
    const third3 = (caster3 + 2) % 3;
    e3.gainSkill(holder3, "chubianbujing");
    const casterP = e3.players[caster3];
    casterP.jinnangHand = ["兵粮寸断"];
    casterP.jinnangHandCount = 1;
    e3.turnPhase = "AwaitingJinnang";
    const cash3 = e3.players[holder3].cash;
    e3.resolveJinnang("兵粮寸断");
    e3.resolveJinnang("兵粮寸断", [third3]);
    expect(e3.players[holder3].cash).toBe(cash3); // 未被指向(scope others+targetSeats 双条件)
  });

  it("岁俸在全场每个实际回合开始时获得 2 两", () => {
    const e = prepared();
    const activeSeat = e.players.indexOf(e.activePlayer);
    const holderSeat = (activeSeat + 1) % e.players.length;
    e.gainSkill(holderSeat, "suifeng");
    const cash0 = e.players[holderSeat].cash;
    e.endTurn(); // 活跃(他人)回合收尾 → 下一位 TurnStart
    expect(e.players[holderSeat].cash).toBe(cash0 + 2);
    const cash1 = e.players[holderSeat].cash;
    e.endTurn(); // 本轮末席让过，新轮全员选技后才触发下次 TurnStart
    answerRoundSkillDraft(e);
    expect(e.players[holderSeat].cash).toBe(cash1 + 2);
  });
});
