import type { MovePath } from "@dafung/core/engine/board";
import type { GameEvent, GameEventBody } from "@dafung/core/engine/game-events";

export function sampleEvent(seat: number | null, body: GameEventBody): GameEvent {
  return { ...body, seat, round: 1, turn: 1 };
}

export function samplePath(landIndex: number): MovePath {
  return {
    from: 0,
    traversed: [],
    landIndex,
    passedCapital: false,
    capitalIndex: -1,
    waypoints: [],
  };
}

/** 公开事件样本由测试显式列举。隐私断言和全事件装配各自独立校验。 */
export function publicEventBodies(gainedSkillId: string): GameEventBody[] {
  return [
    { kind: "setupCompleted" },
    { kind: "turnEnded" },
    { kind: "turnStarted" },
    { kind: "roundEnded" },
    { kind: "trendRestUnpaid", seats: [0, 1] },
    {
      kind: "trendChanged",
      trend: { name: "东风已至", phase: "announced", startRound: 8, endRound: 9 },
    },
    {
      kind: "trendContestChanged",
      contest: { name: "猛攻时刻", phase: "active", startRound: 8, endRound: 9, scores: [9, 0] },
    },
    { kind: "contestPrizeGranted", prize: { kind: "cash", seat: 0, cash: 1000 } },
    { kind: "roundSkillDraftOpened" },
    { kind: "roundStarted", activeIndex: 0 },
    { kind: "gameOver", reason: "aborted", statistics: null },
    { kind: "diceRolled", die: 3, totalSteps: 3 },
    { kind: "marchArrived", tileIndex: 7, path: samplePath(7) },
    {
      kind: "landingResolved",
      turnPhase: "AwaitingDecision",
      pendingLand: { kind: "PropertyAvailable", propertyId: "prop-changan" },
      treasureVisitor: null,
      outcome: {
        kind: "PropertyAvailable",
        propertyId: "prop-changan",
        ownerSeat: null,
        amount: null,
        resupply: null,
      },
    },
    { kind: "capitalHalt", tileIndex: 5, path: samplePath(5) },
    {
      kind: "capitalSelected",
      offeredCapitals: [2, 4, 7],
      tileIndex: 2,
      propertyId: "chengdu",
      cost: 1000,
      holding: {
        propertyId: "chengdu",
        group: "a",
        level: 1,
        defense: 40,
        burning: null,
        damageRanking: [],
      },
    },
    {
      kind: "propertyBought",
      propertyId: "changan",
      price: 4000,
      holding: {
        propertyId: "changan",
        level: 1,
        group: "a",
        defense: 40,
        burning: null,
        damageRanking: [],
      },
    },
    {
      kind: "propertyUpgraded",
      previous: { level: 1, defense: 40, burning: null },
      propertyId: "luoyang",
      newLevel: 2,
      holding: {
        propertyId: "luoyang",
        level: 2,
        group: "a",
        defense: 30,
        burning: null,
        damageRanking: [],
      },
    },
    { kind: "propertyRejected", propertyId: "xuchang", reason: "insufficient-cash" },
    {
      kind: "propertyDamaged",
      sourceSeat: 1,
      previousBurning: null,
      propertyId: "xuchang",
      previousLevel: 1,
      previousDefense: 40,
      level: 1,
      defense: 40,
      defenseLoss: 0,
      shieldLoss: 3,
      shield: [{ points: 3, expiresRound: 4 }],
      impact: null,
      origin: "jinnang",
      burning: null,
      damageRanking: [{ seat: 1, damage: 3 }],
    },
    { kind: "fireWallImpact", castSeq: 1, propertyId: "xuchang", impact: "conquest" },
    { kind: "cashChanged", delta: -200, reason: "stock", counterpartSeat: 1 },
    {
      kind: "treasureGained",
      treasureId: "golden-seal-1",
      treasure: { id: "golden-seal-1", name: "传国玉玺", level: 1 },
    },
    { kind: "treasureSold", treasureId: "golden-seal-1", amount: 800 },
    {
      kind: "treasureReturnedToDeck",
      mode: "fair",
      treasure: { id: "golden-seal-1", name: "传国玉玺", level: 1 },
    },
    {
      kind: "treasureTraded",
      mode: "premium",
      buyerSeat: 0,
      sellerSeat: 1,
      treasureId: "golden-seal-1",
      price: 900,
      sellerCashAfter: 1200,
      fromReserve: false,
    },
    {
      kind: "treasureStolen",
      victimSeat: 1,
      treasureId: "golden-seal-1",
      treasureName: "传国玉玺",
    },
    { kind: "assetLiquidated", asset: { kind: "treasure", id: "golden-seal-1" }, amount: 800 },
    {
      kind: "bankruptcySettled",
      amountPaid: 900,
      cashAfter: 300,
      creditor: { seat: 1, cashAfter: 1200 },
    },
    {
      kind: "bankruptcySwept",
      creditor: {
        seat: 1,
        cashAfter: 1200,
        treasures: [{ id: "golden-seal-1", name: "传国玉玺", level: 1 }],
      },
    },
    {
      kind: "assetTransferred",
      propertyId: "changan",
      toSeat: 2,
      holding: {
        propertyId: "changan",
        level: 1,
        group: "a",
        defense: 40,
        burning: null,
        damageRanking: [],
      },
    },
    { kind: "skillGained", skillId: gainedSkillId, replacedSkillId: null },
    {
      kind: "playerBankrupt",
      creditorSeat: 1,
      sweptCash: 40,
      treasureCount: 1,
      discardedCardIds: ["投石"],
    },
    { kind: "skillFired", skillId: "wusheng", moment: "TurnStart" },
    {
      kind: "skillActivated",
      skillId: "huogong",
      skillKind: "fireBlast",
      targetPropertyId: "changan",
      targetTileIndex: 0,
    },
    { kind: "jinnangDrawn", origin: "turn", count: 2 },
    { kind: "jinnangAnnounced", cardId: "横征暴敛", targetSeats: [1, 2] },
    {
      kind: "duelResolved",
      contest: null,
      sides: [
        { seat: 0, roll: 6 },
        { seat: 1, roll: 2 },
      ],
      winnerSeat: 0,
    },
    {
      kind: "jinnangVoided",
      cardId: "横征暴敛",
      result: { kind: "whole", userSeat: 1, verdict: "voided" },
    },
    { kind: "jinnangRestored", cardId: "横征暴敛" },
    { kind: "jinnangInflicted", cardId: "兵粮寸断", targetSeat: 1 },
    { kind: "dismantleResolved", targetSeat: 1, discardedCardId: "冲车" },
    { kind: "turnDrawSkipped" },
    { kind: "jinnangReshuffled", count: 3 },
    { kind: "jinnangExhausted" },
  ];
}
