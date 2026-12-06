import { describe, it, expect } from "bun:test";
import { GameEngine } from "@dafung/core/engine/authority";
import type { EngineConfig, SeatConfig } from "@dafung/core/engine/authority";
import { createDice } from "@dafung/core/engine/dice";
import guanzhongData from "../packages/core/maps/guanzhong.json";
import { loadMap } from "@dafung/core/engine/board-loader";
import {
  TREASURE_PRICE,
  TREASURES,
  createTreasureDeck,
  premiumPriceOf,
} from "@dafung/core/engine/treasures";
import { testEngine } from "@dafung/core/engine/testing";
import {
  armPhase,
  armVisitor,
  giveTreasure,
  grantProperty,
  pinDice,
  placePlayer,
  setCash,
  setDefense,
} from "@dafung/core/engine/planter";

const MAP = loadMap(guanzhongData);

function makeEngine(seed = 1, seats?: SeatConfig[]): GameEngine {
  const cfg: EngineConfig = {
    seats: seats ?? [
      { name: "A", isBot: false, guohao: "魏" },
      { name: "B", isBot: false, guohao: "蜀" },
    ],
    targetNetWorth: 30000,
    startingCash: 10000,
    startingTreasures: 0,
  };
  return new GameEngine(MAP.board, MAP.catalog, createDice(seed), cfg);
}

function finishSetup(e: GameEngine) {
  e.beginCapitalSelection();
  let guard = 0;
  while (e.phase === "Setup" && guard++ < 50) {
    const idx = e.currentSetupPlayerIndex;
    if (idx < 0) break;
    if (e.players[idx].isBot) {
      e.aiSetupStep();
      continue;
    }
    e.pickCapital(idx, e.offeredCapitals[0]!); // 三选一首项(候选外落子会被引擎拒绝)
  }
}

/** 放行出牌阶段(开局发牌后入相位;endTurn 后下家停在 AwaitingJinnang,已 Roll 时零操作)。 */
function passJinnang(e: GameEngine): GameEngine {
  while (e.turnPhase === "AwaitingJinnang") e.resolveJinnang(null);
  return e;
}

const TID = "test-treasure";
const TLEVEL = 1; // 指导价 100,交易不会触发破产

/** 置引擎于 AwaitingTreasureOwner:活跃玩家(访客)落到 owner 的 def 城;城主持有该城 + 一件 Lv1 珍宝。 */
function setupOwnerChoice(e: GameEngine, defId: string) {
  const mover = e.activePlayer;
  const owner = e.players.find((p) => p !== mover)!;
  const ownerIdx = e.players.indexOf(owner);
  const def = e.catalog.get(defId)!;
  owner.properties.push({
    burning: null,
    damageRanking: [],
    propertyId: defId,
    group: def.group,
    level: 1,
    maxLevel: def.maxLevel,
    defense: 40,
  });
  owner.treasures.push({ id: TID, name: "测试珍宝", level: TLEVEL, count: 1, desc: "" });
  e.treasureVisitor = { def, ownerIdx };
  testEngine(e).forceTurnPhase("AwaitingTreasureOwner");
  return { owner, mover: e.activePlayer, def, guide: TREASURE_PRICE[TLEVEL] };
}

describe("珍宝系统", () => {
  it("牌堆:数量 = 各珍宝 count 之和,每张 id 唯一", () => {
    const deck = createTreasureDeck();
    expect(deck.length).toBe(TREASURES.reduce((s, t) => s + (t.count ?? 1), 0)); // 1+1+3+3+1+5=14
    expect(new Set(deck.map((t) => t.id)).size).toBe(deck.length);
  });

  it("公道买卖:访客付指导价得宝,城主收银(玩家间流转,无银行注入)", () => {
    const e = makeEngine(1);
    finishSetup(e);
    const { owner, mover, guide } = setupOwnerChoice(e, "prop-luoyang");
    const moverCash0 = mover.cash;
    const ownerCash0 = owner.cash;
    e.resolveTreasureOwner({ type: "fair", treasureId: TID });
    expect(mover.treasures.length).toBe(1); // 访客得宝
    expect(owner.treasures.length).toBe(0); // 城主送出
    expect(mover.cash).toBe(moverCash0 - guide); // 访客付指导价
    expect(owner.cash).toBe(ownerCash0 + guide); // 城主收银(玩家间)
  });

  it("坐地起价(纯乘城·街亭 tradeMult):售价 = 指导价×tradeMult[level],且高于指导价", () => {
    const e = makeEngine(1);
    finishSetup(e);
    const def = e.catalog.get("prop-jieting")!;
    expect(def.tradeMult).toEqual([2, 3, 4, 7]); // 奇城逐级(Lv1–4; #827 再平衡 Lv3 5→4),首项为 1 级
    const { owner, mover, guide } = setupOwnerChoice(e, "prop-jieting");
    const moverCash0 = mover.cash;
    const ownerCash0 = owner.cash;
    const price = guide * 2; // Lv1 tradeMult=2(奇城)
    e.resolveTreasureOwner({ type: "premium", treasureId: TID });
    expect(mover.treasures.length).toBe(1);
    expect(owner.treasures.length).toBe(0);
    expect(mover.cash).toBe(moverCash0 - price);
    expect(owner.cash).toBe(ownerCash0 + price);
    expect(price).toBeGreaterThan(guide); // 高于指导价
  });

  it("坐地起价(纯加城·襄阳 tradeAdd):售价 = 指导价×1 + tradeAdd[level],且高于指导价", () => {
    const e = makeEngine(1);
    finishSetup(e);
    const def = e.catalog.get("prop-xiangyang")!;
    expect(def.tradeAdd).toEqual([200, 400, 800, 1600]); // 郡城加值逐级(Lv1–4),首项为 1 级
    expect(def.tradeMult).toEqual([1, 1, 1, 1]); // 纯加城倍率恒 1
    const { mover, guide } = setupOwnerChoice(e, "prop-xiangyang");
    const moverCash0 = mover.cash;
    const price = guide + 200; // Lv1 = 指导价×tradeMult[0](1) + tradeAdd[0](200),先乘再加
    e.resolveTreasureOwner({ type: "premium", treasureId: TID });
    expect(mover.treasures.length).toBe(1);
    expect(mover.cash).toBe(moverCash0 - price);
    expect(price).toBeGreaterThan(guide);
  });

  it("坐地起价随城等级提升:Lv4 价格 > Lv1 价格", () => {
    const e = makeEngine(1);
    finishSetup(e);
    const def = e.catalog.get("prop-jieting")!;
    const guide = TREASURE_PRICE[TLEVEL];
    // Lv1 vs Lv4:奇城 tradeMult=[2,3,4,7](等级 1..4)
    const priceL1 = premiumPriceOf(guide, def, 1);
    const priceL4 = premiumPriceOf(guide, def, 4);
    expect(priceL1).toBe(guide * 2);
    expect(priceL4).toBe(guide * 7);
    expect(priceL4).toBeGreaterThan(priceL1);
  });

  it("跳过:不交易,无珍宝/资金变化,结束回合", () => {
    const e = makeEngine(1);
    finishSetup(e);
    const { owner, mover } = setupOwnerChoice(e, "prop-luoyang");
    const ownerCash0 = owner.cash;
    const ownerTreas0 = owner.treasures.length;
    e.resolveTreasureOwner({ type: "skip" });
    expect(owner.treasures.length).toBe(ownerTreas0);
    expect(owner.cash).toBe(ownerCash0);
    expect(mover.treasures.length).toBe(0);
    expect(passJinnang(e).turnPhase).toBe("Roll"); // 已 endTurn(出牌阶段放行)→ 下一玩家 Roll
  });

  it("访客现金不足:珍宝进托管区,不可被访客变卖抵抗破产(套利封堵)", () => {
    const e = makeEngine(1);
    finishSetup(e);
    const { owner, mover, guide } = setupOwnerChoice(e, "prop-luoyang");
    const ownerCash0 = owner.cash;
    mover.cash = guide - 1; // 现金不够付指导价
    mover.treasures.push({ id: "other-treasure", name: "旧藏", level: 2, count: 1, desc: "" }); // 有资产可清算
    e.resolveTreasureOwner({ type: "fair", treasureId: TID });
    expect(mover.treasures.map((t) => t.id)).toEqual(["other-treasure"]); // 未得宝:珍宝在托管区
    expect(e.escrowTreasure).not.toBeNull(); // 托管区有此珍宝
    expect(e.pendingDebt).not.toBeNull(); // 进入破产清算
    expect(e.turnPhase).toBe("AwaitingBankruptcySettle");
    e.confirmBankruptcySettle([{ kind: "treasure", id: TID }]); // 托管珍宝不在访客手中 → 拒绝,仅告警
    expect(mover.cash).toBe(guide - 1); // 未借托管珍宝套现
    expect(owner.cash).toBe(ownerCash0); // 城主尚未收款
    expect(owner.treasures.length).toBe(0); // 也不在城主手中(在托管区)
  });

  it("清算自救成功:付清欠款后托管珍宝交货给买家", () => {
    const e = makeEngine(1);
    finishSetup(e);
    const { owner, mover, guide } = setupOwnerChoice(e, "prop-luoyang");
    const ownerCash0 = owner.cash;
    mover.cash = guide - 1;
    // 给访客一件可变卖的其他珍宝(Lv2,指导价足以自救)
    mover.treasures.push({ id: "other-treasure", name: "旧藏", level: 2, count: 1, desc: "" });
    e.resolveTreasureOwner({ type: "fair", treasureId: TID });
    expect(e.turnPhase).toBe("AwaitingBankruptcySettle");
    e.confirmBankruptcySettle([{ kind: "treasure", id: "other-treasure" }]);
    expect(mover.treasures.map((t) => t.id)).toEqual([TID]); // 付清后托管珍宝交割
    expect(e.escrowTreasure).toBeNull();
    expect(mover.cash).toBe(guide - 1 + 200 - guide); // 变卖旧藏(Lv2=200)后恰好清偿,余 199
    expect(owner.cash).toBe(ownerCash0 + guide); // 城主足额收款
    expect(passJinnang(e).turnPhase).toBe("Roll"); // 已 endTurn
  });

  it("买家认破产，交割中的珍宝进入牌堆", () => {
    const e = makeEngine(1);
    finishSetup(e);
    const { owner, mover, guide } = setupOwnerChoice(e, "prop-luoyang");
    mover.cash = guide - 1;
    mover.treasures = []; // 无可变卖资产也先进入清算确认
    e.resolveTreasureOwner({ type: "fair", treasureId: TID });
    expect(e.turnPhase).toBe("AwaitingBankruptcySettle");
    expect(mover.isBankrupt).toBe(false);
    e.declareBankruptcy();
    expect(mover.isBankrupt).toBe(true);
    expect(e.escrowTreasure).toBeNull();
    expect(owner.treasures).toEqual([]);
    expect(e.treasureDeck.at(-1)?.id).toBe(TID);
    expect(mover.treasures.length).toBe(0);
  });

  it("坐地起价现金不足:同样进托管区,不得先得宝(premium 路径)", () => {
    const e = makeEngine(1);
    finishSetup(e);
    const { owner, mover, guide } = setupOwnerChoice(e, "prop-jieting");
    const ownerCash0 = owner.cash;
    const price = guide * 2; // Lv1 奇城 tradeMult=2
    mover.cash = price - 1;
    mover.treasures.push({ id: "other-treasure", name: "旧藏", level: 2, count: 1, desc: "" }); // 有资产可清算
    e.resolveTreasureOwner({ type: "premium", treasureId: TID });
    expect(mover.treasures.length).toBe(1); // 只有旧藏,托管珍宝未入袋
    expect(mover.treasures[0].id).toBe("other-treasure");
    expect(e.escrowTreasure).not.toBeNull();
    expect(e.escrowTreasure!.price).toBe(price);
    expect(e.turnPhase).toBe("AwaitingBankruptcySettle");
    expect(owner.cash).toBe(ownerCash0);
  });
});

// 守住托管清算的跨进程续办:公开交涉命令真挂债,JSON 恢复后真变卖/确认。
describe("托管清算 JSON 恢复(#1441)", () => {
  for (const scenario of [
    {
      name: "自救交割",
      cash: 550,
      finalCash: 50,
      sellerGain: 600,
      bankrupt: false,
      buyerTreasures: ["escrow-candidate"],
      sellerTreasures: [],
    },
    {
      name: "认破产归堆",
      cash: 1,
      finalCash: 0,
      sellerGain: 1,
      bankrupt: true,
      buyerTreasures: [],
      sellerTreasures: ["liquidation-fund"],
    },
  ]) {
    it(`恢复后${scenario.name}:债主回链、资金与托管珍宝各归其位`, () => {
      const e = makeEngine(1);
      finishSetup(e);
      const buyerSeat = e.activeIndex;
      const sellerSeat = 1 - buyerSeat;
      const propertyId = e.board.tiles.find(
        (tile) => tile.propertyId != null && e.findOwner(tile.propertyId) == null,
      )!.propertyId!;
      grantProperty(e, sellerSeat, propertyId, 1);
      const offered = { id: "escrow-candidate", name: "待交割珍宝", level: 5, desc: "" };
      giveTreasure(e, sellerSeat, [offered]);
      giveTreasure(e, buyerSeat, [{ id: "liquidation-fund", name: "旧藏", level: 1, desc: "" }]);
      setCash(e, buyerSeat, scenario.cash);
      armVisitor(e, propertyId, sellerSeat);
      armPhase(e, { turnPhase: "AwaitingTreasureOwner" });
      e.resolveTreasureOwner({ type: "fair", treasureId: offered.id });
      expect(e.turnPhase).toBe("AwaitingBankruptcySettle");

      const snapshot = JSON.parse(JSON.stringify(e.snapshot()));
      const restored = makeEngine(2);
      restored.restoreFromSnapshot(snapshot);
      expect(restored.pendingDebt!.creditor).toBe(restored.players[sellerSeat]);
      expect(restored.escrowTreasure!.treasure).toMatchObject(offered);
      const sellerCash = restored.players[sellerSeat].cash;
      if (scenario.bankrupt) restored.declareBankruptcy();
      else restored.confirmBankruptcySettle([{ kind: "treasure", id: "liquidation-fund" }]);

      expect(restored.players[buyerSeat].cash).toBe(scenario.finalCash);
      expect(restored.players[sellerSeat].cash - sellerCash).toBe(scenario.sellerGain);
      expect(restored.players[buyerSeat].isBankrupt).toBe(scenario.bankrupt);
      expect(restored.players[buyerSeat].treasures.map((t) => t.id)).toEqual(
        scenario.buyerTreasures,
      );
      expect(restored.players[sellerSeat].treasures.map((t) => t.id)).toEqual(
        scenario.sellerTreasures,
      );
      expect(restored.pendingDebt).toBeNull();
      expect(restored.escrowTreasure).toBeNull();
      expect(restored.treasureVisitor).toBeNull();
      if (scenario.bankrupt) {
        const afterBankruptcy = makeEngine(3);
        afterBankruptcy.restoreFromSnapshot(JSON.parse(JSON.stringify(restored.snapshot())));
        expect(afterBankruptcy.treasureDeck.at(-1)).toMatchObject(offered);
      }
      // 恢复端续办不得改到存档来源的玩家对象。
      expect(e.players[buyerSeat].cash).toBe(scenario.cash);
      expect(e.players[buyerSeat].treasures.map((t) => t.id)).toEqual(["liquidation-fund"]);
    });
  }
});

it("访客到达零防御都城时跳过珍宝交涉", () => {
  const e = makeEngine(5);
  finishSetup(e);
  const owner = 0;
  const visitor = 1;
  const capital = e.board.at(e.players[owner].capitalIndex);
  giveTreasure(e, owner, [{ id: TID, name: "测试珍宝", level: TLEVEL, count: 1, desc: "" }]);
  setDefense(e, owner, capital.propertyId, 0);
  armPhase(e, { turnPhase: "Roll", activeIndex: visitor });
  placePlayer(e, visitor, e.board.at(capital.index - 1).index);
  pinDice(e, "march", [1]);

  e.submitCommand({ type: "rollAndMove" });

  expect(e.gameEvents).toContainEqual(
    expect.objectContaining({ kind: "turnEnded", seat: visitor }),
  );
  expect(e.treasureVisitor).toBeNull();
  expect(e.players[visitor].position).toBe(capital.index);
  expect(e.players[owner].properties).toMatchObject([
    { propertyId: capital.propertyId, defense: 0 },
  ]);
});

it("珍宝牌堆为空时公开探宝结果", () => {
  const e = makeEngine();
  armPhase(e, { phase: "Playing", turnPhase: "AwaitingJinnang" });

  e.drawTreasureAt(e.activePlayer, "探宝测试");

  expect(e.gameEvents).toContainEqual(
    expect.objectContaining({ kind: "treasureExplored", outcome: { kind: "empty" } }),
  );
  expect(e.activePlayer.treasures).toEqual([]);
});
