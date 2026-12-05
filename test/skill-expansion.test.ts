// 技能扩展包现役技能、效果注册与引擎结算。
import { describe, it, expect } from "bun:test";
import { GameEngine } from "@dafung/core/engine/authority";
import type { EngineConfig, SeatConfig } from "@dafung/core/engine/authority";
import { createDice, type Dice } from "@dafung/core/engine/dice";
import { isTriggerSkill, skillById } from "@dafung/core/engine/skills";
import { EFFECTS } from "@dafung/core/engine/effects";
import { MOMENTS } from "@dafung/core/engine/timing";
import {
  armPhase,
  armVisitor,
  giveTreasure,
  grantProperty,
  placePlayer,
  setCash,
} from "@dafung/core/engine/planter";
import { TREASURES } from "@dafung/core/engine/treasures";
import { readWarReport } from "@dafung/core/protocol/seat-queries";
import { projectGameLog } from "@dafung/core/room/seat-projection";
import guanzhongData from "../packages/core/maps/guanzhong.json";
import { answerRoundSkillDraft } from "./round-skill-answers";
import { loadMap } from "@dafung/core/engine/board-loader";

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
const NEW_IDS = [
  "delongwangshu",
  "yusui",
  "shengougolei",
  "taoguangyanghui",
  "chubianbujing",
  "suifeng",
] as const;

// ── 行军走廊(关中环位,同 test/reaction-window.test.ts 口径)──
const AT = (pid: string) => MAP.board.tiles.find((t) => t.propertyId === pid)!.index;
const START = AT("prop-jieting"); // 街亭 P14:走廊起点
const LAND = AT("prop-liangzhou"); // 凉州 P16:骰 2 落点

/** 骰子替身(readonly 只挡编译,测试注入走断言,同 reaction-window scriptDice 口径)。 */
function scriptDice(e: GameEngine, die: number) {
  const dice: Dice = {
    roll: () => ({ die }),
    rollDie: () => die,
    nextFloat: () => 0.99,
    getRngState: () => 0,
    setRngState: () => {},
  };
  (e as unknown as { dice: Dice }).dice = dice;
}

/** 走廊布场:全员让出三格房产、双方都城挪出路径、mover 摆到街亭、置骰。 */
function marchCorridor(e: GameEngine, moverSeat: number, die: number) {
  const pathProps = ["prop-jieting", "prop-xianyang", "prop-liangzhou"];
  for (const p of e.players) {
    p.properties = p.properties.filter((h) => !pathProps.includes(h.propertyId));
  }
  e.players[moverSeat].capitalIndex = AT("prop-changan");
  for (let i = 0; i < e.players.length; i++) {
    if (i !== moverSeat) e.players[i].capitalIndex = AT("prop-liaodong");
  }
  e.players[moverSeat].position = START;
  e.turnPhase = "Roll";
  scriptDice(e, die);
}

/** 给 seat 一座非都城房产(城主布场;等级不参与本包任一判定)。 */
function grantCity(e: GameEngine, seat: number, propertyId: string) {
  e.players[seat].properties.push({
    burning: null,
    damageRanking: [],
    propertyId,
    group: "a",
    level: 3,
    maxLevel: 4,
    defense: 20,
  });
}

describe("技能扩展内容包:数据形制(#1145)", () => {
  it("现役技能形制(#1145 表逐行:id×时机×效果×初值×scope,终稿形制)", () => {
    const rows = NEW_IDS.map((id) => {
      const s = skillById(id);
      if (!isTriggerSkill(s)) throw new Error(`${id} 应为被动技(数据 bug)`);
      return [s.id, s.when, s.effect, s.params, s.scope ?? "self"];
    });
    expect(rows).toEqual([
      ["delongwangshu", "TreasureGained", "gainCash", { amount: 100 }, "self"],
      ["yusui", "TreasureLost", "gainCash", { amount: 80 }, "self"],
      ["shengougolei", "MarchPassedCity", "cashOnOwnCityPassed", { amount: 20 }, "any"],
      ["taoguangyanghui", "TurnSkipImposed", "gainCash", { amount: 100 }, "self"],
      ["chubianbujing", "JinnangAnnounced", "cashIfTargetedByJinnang", { amount: 10 }, "others"],
      ["suifeng", "TurnStart", "gainCash", { amount: 1 }, "any"],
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

  it("两个扩展效果入注册表;得陇/玉碎/韬光/岁俸四技纯参数复用 gainCash 零新 fn", () => {
    for (const fn of ["cashOnOwnCityPassed", "cashIfTargetedByJinnang"]) {
      expect(typeof EFFECTS[fn]).toBe("function");
    }
    for (const id of ["delongwangshu", "yusui", "taoguangyanghui", "suifeng"]) {
      const s = skillById(id);
      if (!isTriggerSkill(s)) throw new Error(`${id} 应为被动技(数据 bug)`);
      expect(s.effect).toBe("gainCash");
    }
  });
});

describe("技能扩展内容包:引擎行为(命中/不命中/数值/受益人)", () => {
  it("得陇望蜀:得宝 +100 两;他人得宝不触发(scope self)", () => {
    const e = prepared();
    const meSeat = e.players.indexOf(e.activePlayer);
    const otherSeat = (meSeat + 1) % e.players.length;
    e.gainSkill(meSeat, "delongwangshu");
    const cash0 = e.players[meSeat].cash;
    const [myTreasure, otherTreasure] = TREASURES;
    giveTreasure(e, meSeat, [myTreasure]);
    e.dispatchMoment("TreasureGained", { subject: meSeat, treasureId: myTreasure.id });
    expect(e.players[meSeat].cash).toBe(cash0 + 100);
    giveTreasure(e, otherSeat, [otherTreasure]);
    e.dispatchMoment("TreasureGained", {
      subject: otherSeat,
      treasureId: otherTreasure.id,
    });
    expect(e.players[meSeat].cash).toBe(cash0 + 100);
  });

  it("清偿交割在公开战报逐席记录技能入账，渔利的触发款与实得金额各自可读", () => {
    const e = prepared(11, SEATS3);
    const tradeCity = "prop-xianyang";
    const offered = TREASURES.find((treasure) => treasure.id === "edict")!;
    const liquidation = TREASURES.find((treasure) => treasure.id === "duanxian")!;
    e.gainSkill(0, "delongwangshu");
    e.gainSkill(2, "yuli");
    setCash(e, 0, 1000);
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

    expect(e.players.map((player) => player.cash)).toEqual([300, 11400, 9050]);
    expect(e.gameEvents).toContainEqual(
      expect.objectContaining({ kind: "treasureTraded", price: 2400, fromReserve: true }),
    );
    expect(
      e.gameEvents.filter((event) => event.kind === "cashChanged" && event.reason === "skill"),
    ).toMatchObject([
      { seat: 0, delta: 100 },
      { seat: 2, delta: 50 },
    ]);
    const publicLog = projectGameLog(e.log, logOffset);
    const trigger = publicLog.find((line) => line.detail.startsWith("skillFire owner=p2 "));
    expect(trigger?.detail).toContain("moment=CashLost subject=p0 die=- amount=2400 ");
    expect(trigger?.amount).toBeUndefined();
    const cashRows = publicLog.filter((line) => line.detail.startsWith("skillCash "));
    expect(cashRows).toMatchObject([
      {
        player: "魏",
        detail:
          "skillCash owner=p0 seat=0 skill=delongwangshu moment=TreasureGained delta=100 cashAfter=300",
        amount: 100,
      },
      {
        player: "吴",
        detail: "skillCash owner=p2 seat=2 skill=yuli moment=CashLost delta=50 cashAfter=9050",
        amount: 50,
      },
    ]);
    const cashBySeat = e.players.map(({ guohao }) =>
      publicLog.reduce(
        (total, line) => (line.player === guohao ? total + (line.amount ?? 0) : total),
        0,
      ),
    );
    expect(cashBySeat).toEqual([-700, 2400, 50]);
    expect(readWarReport(publicLog).map((entry) => entry.brief)).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/得陇望蜀.*获得 100 两/),
        expect.stringMatching(/渔利.*获得 50 两/),
      ]),
    );
  });

  it("玉碎:失宝 +80 两;他人失宝不触发(scope self)", () => {
    const e = prepared();
    const meSeat = e.players.indexOf(e.activePlayer);
    e.gainSkill(meSeat, "yusui");
    const cash0 = e.players[meSeat].cash;
    e.dispatchMoment("TreasureLost", { subject: meSeat, treasureId: "t1" });
    expect(e.players[meSeat].cash).toBe(cash0 + 80);
    e.dispatchMoment("TreasureLost", {
      subject: (meSeat + 1) % e.players.length,
      treasureId: "t1",
    });
    expect(e.players[meSeat].cash).toBe(cash0 + 80);
  });

  it("深沟高垒:他人途经你城不停留 +20 两(受益人=城主);落点即你城不算;途经他人城不触发", () => {
    // 命中:骰 2 街亭 → 途经咸阳 → 落凉州(MarchPassedCity 真实派发点)
    const e = prepared();
    const moverSeat = e.players.indexOf(e.activePlayer);
    const holderSeat = (moverSeat + 1) % e.players.length;
    e.gainSkill(holderSeat, "shengougolei");
    marchCorridor(e, moverSeat, 2);
    grantCity(e, holderSeat, "prop-xianyang");
    const cash0 = e.players[holderSeat].cash;
    e.rollAndMove();
    expect(e.players[moverSeat].position).toBe(LAND); // 不停留
    expect(e.players[holderSeat].cash).toBe(cash0 + 20);
    // 不命中一:落点即城主城(骰 1)——落点格引擎不派 MarchPassedCity
    const e2 = prepared();
    const mover2 = e2.players.indexOf(e2.activePlayer);
    const holder2 = (mover2 + 1) % e2.players.length;
    e2.gainSkill(holder2, "shengougolei");
    marchCorridor(e2, mover2, 1);
    grantCity(e2, holder2, "prop-xianyang");
    const cash2 = e2.players[holder2].cash;
    e2.rollAndMove();
    expect(e2.players[holder2].cash).toBe(cash2);
    // 不命中二:途经的是第三方之城
    const e3 = prepared(42, SEATS3);
    const mover3 = e3.players.indexOf(e3.activePlayer);
    const holder3 = (mover3 + 1) % 3;
    const third3 = (mover3 + 2) % 3;
    e3.gainSkill(holder3, "shengougolei");
    marchCorridor(e3, mover3, 2);
    grantCity(e3, third3, "prop-xianyang");
    const cash3 = e3.players[holder3].cash;
    e3.rollAndMove();
    expect(e3.players[holder3].cash).toBe(cash3);
  });

  it("兵粮寸断触发被指定者的处变不惊，跳过摸牌不触发韬光养晦", () => {
    const e = prepared();
    const casterSeat = e.players.indexOf(e.activePlayer);
    const victimSeat = (casterSeat + 1) % e.players.length;
    e.gainSkill(victimSeat, "chubianbujing");
    e.gainSkill(victimSeat, "taoguangyanghui"); // 第二槽:两技同人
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
    e3.gainSkill(holder3, "taoguangyanghui");
    const casterP = e3.players[caster3];
    casterP.jinnangHand = ["兵粮寸断"];
    casterP.jinnangHandCount = 1;
    e3.turnPhase = "AwaitingJinnang";
    const cash3 = e3.players[holder3].cash;
    e3.resolveJinnang("兵粮寸断");
    e3.resolveJinnang("兵粮寸断", [third3]);
    expect(e3.players[holder3].cash).toBe(cash3); // 未被指向(scope others+targetSeats 双条件)
  });

  it("岁俸:每个回合开始 +1 两(scope any,含他人回合);真实 endTurn 派发点逐回合逐两", () => {
    const e = prepared();
    const activeSeat = e.players.indexOf(e.activePlayer);
    const holderSeat = (activeSeat + 1) % e.players.length;
    e.gainSkill(holderSeat, "suifeng");
    const cash0 = e.players[holderSeat].cash;
    e.endTurn(); // 活跃(他人)回合收尾 → 下一位 TurnStart
    expect(e.players[holderSeat].cash).toBe(cash0 + 1); // 他人回合开始也 +1
    const cash1 = e.players[holderSeat].cash;
    e.endTurn(); // 本轮末席让过，新轮全员选技后才触发下次 TurnStart
    answerRoundSkillDraft(e);
    expect(e.players[holderSeat].cash).toBe(cash1 + 1);
  });
});
