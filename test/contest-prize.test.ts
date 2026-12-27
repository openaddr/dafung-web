import { expect, it } from "bun:test";
import { GameEngine } from "@dafung/core/engine/authority";
import { createDice } from "@dafung/core/engine/dice";
import {
  armFirstTrend,
  armPhase,
  giveJinnang,
  setCash,
  setJinnangPiles,
  setTreasureDeck,
} from "@dafung/core/engine/planter";
import { createTreasureDeck } from "@dafung/core/engine/treasures";
import { MAP } from "../scripts/engine-helpers";

function makeContest(dice = createDice(7)) {
  return new GameEngine(MAP.board, MAP.catalog, dice, {
    seats: ["魏", "蜀", "吴"].map((guohao) => ({ name: guohao, guohao, isBot: false })),
    targetNetWorth: 15000,
    startingCash: 10000,
    startingTreasures: 0,
  });
}

/** 从预告轮推进到富甲天下最后一席收尾前，蜀为唯一正增长席。 */
function beforeSettlement(cash: number, dice = createDice(7)) {
  const g = makeContest(dice);
  armPhase(g, { phase: "Playing", activeIndex: 2, round: 7, turnNumber: 21 });
  armFirstTrend(g, "富甲天下");
  for (let turn = 0; turn < 6; turn++) {
    armPhase(g, { turnPhase: "AwaitingDecision" });
    g.submitCommand({ type: "endDecision" });
  }
  setCash(g, 1, cash);
  armPhase(g, { turnPhase: "AwaitingDecision" });
  return g;
}

it("六张锦囊与最高三件合计 900 两时只发一次银两，到账后原轮胜出，净增榜已锁定", () => {
  const g = beforeSettlement(14000);
  setJinnangPiles(g, ["投石", "冲车"], Array(4).fill("急行令"));
  const deck = createTreasureDeck();
  setTreasureDeck(
    g,
    [5, 2, 1].map((level) => deck.find((t) => t.level === level)!),
  );
  g.submitCommand({ type: "endDecision" });
  expect(g.contestPrizes).toBeNull();
  expect(g.contestPrize).toEqual({ kind: "cash", seat: 1, cash: 1000 });
  expect(g.trendContest).toMatchObject({ phase: "finished", scores: [0, 4000, 0] });
  expect(g.winner).toBe(g.players[1]);
  expect(g.round).toBe(9);
  expect(g.submitCommand({ type: "chooseContestPrize", index: 0 })).toMatch(/没有待领取/);
  expect(g.players[1].cash).toBe(15000);
});

it("兵粮寸断不拦领奖，确认后才将牌库两张和弃牌五张摸进手，估值不入账", () => {
  const g = beforeSettlement(14000);
  setJinnangPiles(g, ["投石", "冲车"], ["急行令", "急行令", "急行令", "急行令"]);
  giveJinnang(g, 2, ["兵粮寸断"]);
  armPhase(g, { turnPhase: "AwaitingJinnang" });
  g.submitCommand({ type: "useJinnang", cardId: "兵粮寸断" });
  g.submitCommand({ type: "useJinnang", cardId: "兵粮寸断", targets: [1] });
  armPhase(g, { turnPhase: "AwaitingDecision" });
  g.submitCommand({ type: "endDecision" });
  expect(g.contestPrizes?.[1]).toEqual({ kind: "jinnang", count: 7, unavailableReason: null });
  expect(g.jinnangDeckCount).toBe(2);
  expect(g.jinnangDiscard).toHaveLength(5);
  expect(g.players[1].jinnangHand).toHaveLength(0);
  expect(g.submitCommand({ type: "chooseContestPrize", index: 1 })).toBeUndefined();
  expect(g.contestPrize).toEqual({ kind: "jinnang", count: 7, seat: 1 });
  expect(g.players[1]).toMatchObject({ cash: 14000, skipNextDraw: true, jinnangHandCount: 7 });
  expect(g.players[1].jinnangHand.slice(0, 2)).toEqual(["冲车", "投石"]);
  expect(g.players[1].jinnangHand).toContain("兵粮寸断");
  expect(g.matchStatistics.seats[1].cards.drawn).toBe(0);
  expect(g.jinnangDeckCount).toBe(0);
  expect(g.jinnangDiscard).toHaveLength(0);
  expect(g.round).toBe(10);
  armPhase(g, { turnPhase: "AwaitingDecision" });
  g.submitCommand({ type: "endDecision" });
  expect(g.gameEvents).toContainEqual(
    expect.objectContaining({ kind: "turnDrawSkipped", seat: 1 }),
  );
});

it("锦囊差一张不可选，珍宝指导价 600、300、100 恰好可领，得陇望蜀逐件触发后同轮胜出", () => {
  const g = beforeSettlement(14940);
  g.gainSkill(1, "delongwangshu");
  setJinnangPiles(g, ["投石", "冲车"], Array(4).fill("急行令"));
  const deck = createTreasureDeck();
  setTreasureDeck(
    g,
    [5, 3, 1].map((level) => deck.find((t) => t.level === level)!),
  );
  const treasures = g.snapshot().treasureDeck;
  g.submitCommand({ type: "endDecision" });
  const pending = g.snapshot();
  expect(pending.contestPrizes?.[2]).toEqual({
    kind: "treasure",
    treasures,
    unavailableReason: null,
  });
  expect(pending.treasureDeck).toEqual(treasures);
  expect(g.submitCommand({ type: "chooseContestPrize", index: 1 })).toMatch(/不足/);
  expect(g.contestPrizes).toEqual(pending.contestPrizes);
  expect(g.players[1].jinnangHand).toHaveLength(0);
  expect(g.submitCommand({ type: "chooseContestPrize", index: 2 })).toBeUndefined();
  expect(g.contestPrize).toEqual({ kind: "treasure", seat: 1, treasures });
  expect(g.treasureDeck).toHaveLength(0);
  expect(g.snapshot().players[1].treasures).toEqual(treasures);
  expect(g.gameEvents.filter((e) => e.kind === "skillFired")).toHaveLength(3);
  expect(g.trendContest?.scores).toEqual([0, 4940, 0]);
  expect(g.winner).toBe(g.players[1]);
  expect(g.players[1].cash).toBe(15000);
  expect(g.round).toBe(9);
  const restored = makeContest();
  const awarded = JSON.parse(JSON.stringify(g.snapshot()));
  restored.restoreFromSnapshot(awarded);
  expect(restored.contestPrize).toEqual(g.contestPrize);
  awarded.contestPrize.treasures[0].desc = { cardIds: ["占位"] };
  expect(() => restored.restoreFromSnapshot(awarded)).toThrow(/竞赛领奖/);
});

it("仅含玉玺的三组达标，同名不同件各自按等宽区间抽取，改领银两不移走候选", () => {
  const deck = createTreasureDeck();
  const seal = deck.find((t) => t.level === 7)!;
  const [a, b] = deck.filter((t) => t.name === "浊酒");
  const c = deck.find((t) => t.name === "草帽")!;
  for (const [draw, first, second] of [
    [0, a, b],
    [1 / 3, a, c],
    [2 / 3, b, c],
    [1 - Number.EPSILON, b, c],
  ] as const) {
    const g = beforeSettlement(14000, { ...createDice(7), nextFloat: () => draw });
    setTreasureDeck(g, [seal, a, b, c]);
    g.submitCommand({ type: "endDecision" });
    expect(g.contestPrizes?.[2].treasures.map(({ id }) => id)).toEqual([
      seal.id,
      first.id,
      second.id,
    ]);
    g.submitCommand({ type: "chooseContestPrize", index: 0 });
    expect(g.treasureDeck).toEqual([seal, a, b, c]);
    expect(g.winner).toBe(g.players[1]);
    expect(g.winner!.cash).toBe(15000);
    expect(g.round).toBe(9);
  }
});

it("恢复待领奖时核对候选及两类牌堆余量，不准重复实例、虚报可领或改写三项", () => {
  const g = beforeSettlement(14000);
  setTreasureDeck(g, createTreasureDeck());
  setJinnangPiles(g, Array(7).fill("投石"), []);
  g.submitCommand({ type: "endDecision" });
  const pending = g.snapshot();
  const [cash, cards, prize] = pending.contestPrizes!;
  const [a, b, c] = prize.treasures;
  const restored = makeContest();
  for (const patch of [
    { contestPrizes: [cash, cards, { ...prize, treasures: [{ ...a, cardIds: ["占位"] }, b, c] }] },
    { contestPrizes: [cash, cards, { ...prize, treasures: [a, b, a] }] },
    { contestPrizes: [{ ...cash, cash: 1 }, cards, prize] },
    { contestPrizes: [cash, { ...cards, count: 6 }, prize] },
    { contestPrizes: [cash, cards, { ...prize, treasures: [], unavailableReason: "不可选" }] },
    { treasureDeck: pending.treasureDeck.filter((t) => t.id !== a.id) },
    { jinnangDeck: [], jinnangDeckCount: 0 },
  ]) {
    const saved = JSON.parse(JSON.stringify({ ...pending, ...patch }));
    expect(() => restored.restoreFromSnapshot(saved)).toThrow(/竞赛领奖/);
  }
  restored.restoreFromSnapshot(JSON.parse(JSON.stringify(pending)));
  expect(restored.snapshot().rngState).toBe(pending.rngState);
  expect(restored.contestPrizes).toEqual(pending.contestPrizes);
  restored.submitCommand({ type: "chooseContestPrize", index: 2 });
  expect(restored.snapshot().players[1].treasures).toEqual([...prize.treasures]);
  expect(restored.contestPrizes).toBeNull();
});

it("珍宝不足时，恢复仍拒绝在不可领候选中夹带锦囊牌面", () => {
  const g = beforeSettlement(14000);
  setTreasureDeck(g, []);
  setJinnangPiles(g, Array(7).fill("投石"), []);
  g.submitCommand({ type: "endDecision" });
  const pending = JSON.parse(JSON.stringify(g.snapshot()));
  const restored = makeContest();
  restored.restoreFromSnapshot(pending);
  pending.contestPrizes[2].cardIds = ["占位"];
  expect(() => restored.restoreFromSnapshot(pending)).toThrow(/竞赛领奖/);
});
