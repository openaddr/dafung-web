// 逐次核对事件批的顺序和字段。直接驱动转移时用 beginGameEventBatch 显式开批。
// 事件定义见 packages/core/src/engine/game-events.ts。
import { describe, it, expect } from "bun:test";
import { GameEngine, type SeatConfig } from "@dafung/core/engine/authority";
import { createDice } from "@dafung/core/engine/dice";
import { loadMap } from "@dafung/core/engine/board-loader";
import {
  armPhase,
  giveJinnang,
  giveTreasure,
  grantProperty,
  pinDice,
  placePlayer,
  setCash,
} from "@dafung/core/engine/planter";
import { answerRoundSkillDraft } from "./round-skill-answers";
import { finishSetupWithoutJinnang as finishSetup } from "./guanzhong-opening";
import { armJinnang } from "./jinnang-hand";
import { freeProperty, landActiveAt, placeForUnownedLanding } from "./city-route";
import { finishTurn } from "./turn-end";
import { guidePriceOf } from "@dafung/core/engine/treasures";
import { beginGameEventBatch, type GameEvent } from "@dafung/core/engine/game-events";
import guanzhongData from "../packages/core/maps/guanzhong.json";
import { MAP } from "../scripts/engine-helpers";

function makeEngine(
  seed: number,
  seats: SeatConfig[] = [
    { name: "A", isBot: false, guohao: "魏" },
    { name: "B", isBot: false, guohao: "蜀" },
  ],
  map = MAP,
) {
  return new GameEngine(map.board, map.catalog, createDice(seed), {
    seats,
    targetNetWorth: map.targetNetWorth,
    startingCash: 10000,
    startingTreasures: 0,
  });
}

/** 事件 kind 序列速读。 */
const kinds = (events: GameEvent[]) => events.map((ev) => ev.kind);

describe("事件流(#375):开局与批语义", () => {
  it("开局全史包含选都、开局、首回合与摸牌", () => {
    const e = makeEngine(7, [
      { name: "A", isBot: true, guohao: "魏" },
      { name: "B", isBot: true, guohao: "蜀" },
    ]);
    e.beginCapitalSelection();
    const events = e.players.flatMap(() => {
      expect(e.aiSetupStep()).toBe(true);
      return e.snapshot().events;
    });
    expect(kinds(events).slice(0, 6)).toEqual([
      "capitalSelected",
      "capitalSelected",
      "setupCompleted",
      "gameStarted",
      "turnStarted",
      "jinnangDrawn",
    ]);
    for (const ev of events) {
      if (ev.kind === "capitalSelected") {
        expect(ev.cost).toBeGreaterThan(0);
      }
      expect(ev.seat).not.toBeNull();
      expect(ev.round).toBeGreaterThan(0);
    }
    // 末批 = 最后一次编排步的产出(收尾四连发生在最后一位落子的同一步内)
    expect(kinds(e.snapshot().events).slice(0, 5)).toEqual([
      "capitalSelected",
      "setupCompleted",
      "gameStarted",
      "turnStarted",
      "jinnangDrawn",
    ]);
  });

  it("批语义:开批弃旧批;快照非破坏性(同批多次读取幂等);恢复随批走", () => {
    const e = makeEngine(7);
    finishSetup(e);
    beginGameEventBatch(e);
    expect(e.snapshot().events).toEqual([]); // 开批即空
    e.endTurn();
    const first = e.snapshot().events;
    expect(kinds(first).slice(0, 3)).toEqual(["turnEnded", "turnStarted", "jinnangDrawn"]);
    expect(e.snapshot().events).toEqual(first); // 非破坏性:同一转移的快照幂等
    // 随批走:恢复端继承当前批,直到它自己的下一编排步开批
    const mirror = makeEngine(1);
    mirror.restoreFromSnapshot(e.snapshot());
    expect(mirror.snapshot().events).toEqual(first);
    beginGameEventBatch(mirror);
    expect(mirror.snapshot().events).toEqual([]);
    // 序列化友好(红线 5):无函数/循环引用,JSON 往返保真
    const roundTrip = JSON.parse(JSON.stringify(first)) as GameEvent[];
    expect(roundTrip).toEqual(first);
  });

  it("submitCommand 入口开批:上一命令的批被弃,本批只含本次命令的产出", () => {
    const e = makeEngine(5);
    finishSetup(e);
    landActiveAt(e, freeProperty(e).tile.index);
    e.submitCommand({ type: "endDecision" }); // 编排入口:自动开批
    const first = e.snapshot().events;
    expect(kinds(first).slice(0, 2)).toEqual(["turnEnded", "turnStarted"]);
    landActiveAt(e, freeProperty(e).tile.index);
    e.submitCommand({ type: "endDecision" }); // 新命令 = 新批,上一批弃(本座末位:连带轮次收尾)
    expect(kinds(e.snapshot().events)).toEqual([
      "turnEnded",
      "roundEnded",
      "roundSkillDraftOpened",
    ]);
  });
});

describe("事件流(#375):掷骰行军与购地", () => {
  it("rollAndMove 产出行军到达与最终落格决策(落无主城进决策,回合未收尾)", () => {
    const e = makeEngine(11);
    finishSetup(e);
    const mover = e.activePlayer;
    const seat = e.players.indexOf(mover);
    const { die } = placeForUnownedLanding(e);
    beginGameEventBatch(e);
    e.rollAndMove();
    const events = e.snapshot().events;
    expect(kinds(events)).toEqual(["diceRolled", "marchArrived", "landingResolved"]);
    expect(events[0]).toMatchObject({ kind: "diceRolled", seat, die });
    expect(events[1]).toMatchObject({ kind: "marchArrived", seat, tileIndex: mover.position });
    expect(e.turnPhase).toBe("AwaitingDecision"); // 购地决策挂起,回合未收尾
  });

  it("buyProperty 产出 [propertyBought, turnEnded, turnStarted],金额与对象齐全", () => {
    const e = makeEngine(11);
    finishSetup(e);
    const buyer = e.activePlayer;
    const { tile, def } = freeProperty(e);
    setCash(e, e.activeIndex, def.purchasePrice + 100);
    landActiveAt(e, tile.index);
    expect(e.turnPhase).toBe("AwaitingDecision");
    beginGameEventBatch(e);
    e.buyProperty();
    const events = e.snapshot().events;
    expect(kinds(events).slice(0, 3)).toEqual(["propertyBought", "turnEnded", "turnStarted"]);
    expect(events[0]).toMatchObject({
      kind: "propertyBought",
      seat: e.players.indexOf(buyer),
      propertyId: def.id,
      price: def.purchasePrice,
    });
  });
});

describe("事件流(#375):金钱变更", () => {
  it.each([
    { level: 4, resupply: 1_003, amount: 1_605 },
    { level: 3, resupply: 22.5, amount: 32 },
  ])(
    "掷骰正落 $level 级都城按地图基数 $resupply 折算补给到整两，再交棒给下一个诸侯",
    ({ level, resupply, amount }) => {
      const e = makeEngine(5, undefined, loadMap({ ...guanzhongData, resupply }));
      finishSetup(e);
      const mover = e.activePlayer;
      const seat = e.activeIndex;
      grantProperty(e, seat, e.board.at(mover.capitalIndex).propertyId, level);
      placePlayer(e, seat, e.board.at(mover.capitalIndex - 1).index);
      pinDice(e, "march", [1]);
      const cash = mover.cash;
      e.submitCommand({ type: "rollAndMove" });
      const events = e.snapshot().events;
      expect(
        events.filter(({ kind }) => kind === "cashChanged" || kind === "turnStarted"),
      ).toMatchObject([
        { kind: "cashChanged", seat, reason: "supply", delta: amount },
        { kind: "turnStarted", seat: 1 - seat },
      ]);
      expect(mover.cash).toBe(cash + amount);
      expect(kinds(events)).not.toContain("landingResolved");
      expect(e.activeIndex).toBe(1 - seat);
    },
  );

  it("掷骰正落 1 级都城时，大额基础补给仍以有限银两到账并可序列化", () => {
    const e = makeEngine(5, undefined, loadMap({ ...guanzhongData, resupply: 1e307 }));
    finishSetup(e);
    const { activeIndex: seat, activePlayer: mover } = e;
    placePlayer(e, seat, e.board.at(mover.capitalIndex - 1).index);
    pinDice(e, "march", [1]);

    e.submitCommand({ type: "rollAndMove" });

    const snapshot = e.snapshot();
    const events = JSON.parse(JSON.stringify(snapshot.events)) as GameEvent[];
    expect(
      events.find((event) => event.kind === "cashChanged" && event.reason === "supply"),
    ).toMatchObject({ seat, delta: 1e307 });
    expect(snapshot.players[seat].cash).toBe(1e307);
  });

  it("局中现金加上都城补给超出有限范围时，到账前报告", () => {
    const map = loadMap({ ...guanzhongData, resupply: 1.1e308, targetNetWorth: Number.MAX_VALUE });
    const e = makeEngine(5, undefined, map);
    finishSetup(e);
    const { activeIndex: seat, activePlayer: mover } = e;
    const cash = 2e307;
    setCash(e, seat, cash);
    grantProperty(e, seat, e.board.at(mover.capitalIndex).propertyId, 4);
    placePlayer(e, seat, e.board.at(mover.capitalIndex - 1).index);
    pinDice(e, "march", [1]);

    expect(() => e.submitCommand({ type: "rollAndMove" })).toThrow(/都城补给.*余额.*有限数/);

    const { players, events } = e.snapshot();
    expect(players[seat].cash).toBe(cash);
    expect(events.some((event) => event.kind === "cashChanged" && event.reason === "supply")).toBe(
      false,
    );
  });
});

describe("事件流(#375):锦囊出牌与反应窗", () => {
  it("识破横征暴敛时，事件公开实际打出的识破、作废的锦囊和两位诸侯", () => {
    const e = makeEngine(3);
    finishSetup(e);
    const userSeat = e.activeIndex;
    const otherSeat = userSeat === 0 ? 1 : 0;
    armJinnang(e, ["横征暴敛"]);
    giveJinnang(e, otherSeat, ["识破诡计"]);
    beginGameEventBatch(e);
    e.resolveJinnang("横征暴敛"); // AOE:开识破窗等应答
    expect(e.turnPhase).toBe("AwaitingReaction");
    e.respondReaction(otherSeat, true, "识破诡计");
    const events = e.snapshot().events;
    // #571 反识破链:识破打出也公开宣布——链环 jinnangAnnounced(识破诡计)插在
    // 应答与判定之间;无人可反不开第二窗,链即终,jinnangVoided 判定落账
    expect(kinds(events)).toEqual([
      "jinnangAnnounced",
      "reactionOpened",
      "reactionAnswered",
      "jinnangAnnounced",
      "jinnangVoided",
      "jinnangPhaseResumed",
    ]);
    expect(events[0]).toMatchObject({
      kind: "jinnangAnnounced",
      seat: userSeat,
      cardId: "横征暴敛",
    });
    expect(events[1]).toMatchObject({
      kind: "reactionOpened",
      view: {
        kind: "jinnang",
        cardId: "横征暴敛",
        queriedBySeat: [otherSeat],
        targets: { kind: "seat", ids: [otherSeat] },
      },
    });
    expect(events[2]).toMatchObject({
      kind: "reactionAnswered",
      seat: otherSeat,
      use: true,
      cardId: "识破诡计",
      spentCards: [{ seat: otherSeat, cardId: "识破诡计" }],
    });
    expect(events[3]).toMatchObject({
      kind: "jinnangAnnounced",
      seat: otherSeat,
      cardId: "识破诡计",
      targetSeats: [userSeat],
    });
    expect(events[4]).toMatchObject({
      kind: "jinnangVoided",
      seat: otherSeat,
      cardId: "横征暴敛",
      result: { kind: "whole", userSeat, verdict: "voided" },
    });
    expect(e.turnPhase).toBe("Roll");
  });
});

describe("事件流(#375):回合推进与轮次", () => {
  it("普通回合收尾产出 [turnEnded, turnStarted]", () => {
    const e = makeEngine(5);
    finishSetup(e);
    finishTurn(e);
    expect(kinds(e.snapshot().events).slice(0, 3)).toEqual([
      "turnEnded",
      "turnStarted",
      "jinnangDrawn",
    ]);
  });

  it("轮末后开选技，全部确认的命令批首次派发轮首和回合开始", () => {
    const e = makeEngine(5);
    finishSetup(e);
    finishTurn(e);
    const before = e.round;
    expect(kinds(finishTurn(e))).toEqual(["turnEnded", "roundEnded", "roundSkillDraftOpened"]);
    const events = answerRoundSkillDraft(e);
    const turns = events.filter(({ kind }) =>
      ["roundStarted", "turnStarted", "jinnangDrawn"].includes(kind),
    );
    expect(kinds(turns)).toEqual(["roundStarted", "turnStarted", "jinnangDrawn"]);
    expect(e.round).toBe(before + 1);
  });
});

describe("事件流(#375):破产、珍宝交割", () => {
  it("名下无城、无债主时直接扫账，随后宣告破产并结束对局", () => {
    const e = makeEngine(5);
    armPhase(e, { phase: "Playing", activeIndex: 0 });
    const mover = e.activePlayer;
    setCash(e, e.activeIndex, 50);
    beginGameEventBatch(e);
    const r = e.payOrLiquidate(mover, null, 200);
    expect(r).toBe("liquidating");
    e.declareBankruptcy();
    const events = e.snapshot().events;
    expect(kinds(events)).toEqual(["bankruptcySwept", "playerBankrupt", "turnEnded", "gameOver"]);
    expect(events[0]).toMatchObject({
      kind: "bankruptcySwept",
      seat: e.players.indexOf(mover),
      creditor: null,
    });
    expect(events[1]).toMatchObject({ kind: "playerBankrupt", seat: e.players.indexOf(mover) });
    expect(mover.isBankrupt).toBe(true);
  });

  it("公道买卖交割产出 [propertyUpgraded, treasureGained, treasureSold, treasureTraded, turnEnded, turnStarted]", () => {
    const e = makeEngine(5);
    finishSetup(e);
    const visitor = e.activePlayer; // 访客 = 当前活跃座位
    const ownerSeat = 1 - e.activeIndex;
    const { tile } = freeProperty(e);
    grantProperty(e, ownerSeat, tile.propertyId, 1);
    giveTreasure(e, ownerSeat, [{ id: "锦囊袋", name: "锦囊袋", level: 1 }]);
    landActiveAt(e, tile.index);
    expect(e.turnPhase).toBe("AwaitingTreasureOwner");
    beginGameEventBatch(e);
    setCash(e, e.activeIndex, guidePriceOf(1) + 100); // 付得起且低于目标身价(不触发终局)
    e.resolveTreasureOwner({ type: "fair", treasureId: "锦囊袋" });
    const events = e.snapshot().events;
    expect(kinds(events).slice(0, 6)).toEqual([
      "propertyUpgraded",
      "treasureGained",
      "treasureSold",
      "treasureTraded",
      "turnEnded",
      "turnStarted",
    ]);
    expect(events[0]).toMatchObject({
      kind: "propertyUpgraded",
      propertyId: tile.propertyId,
      newLevel: 2,
    });
    expect(events[3]).toMatchObject({
      kind: "treasureTraded",
      buyerSeat: e.players.indexOf(visitor),
      sellerSeat: ownerSeat,
      treasureId: "锦囊袋",
      price: guidePriceOf(1),
    });
  });
});
