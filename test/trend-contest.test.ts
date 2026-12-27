import { expect, it } from "bun:test";
import { extractBatchEvents } from "@app/fx/event-extract";
import type { GameEngine } from "@dafung/core/engine/authority";
import {
  armDebt,
  armFirstTrend,
  armNextTrend,
  armPhase,
  giveJinnang,
  grantProperty,
  placePlayer,
  pinDice,
  setCash,
  setDefense,
  setJinnangPiles,
} from "@dafung/core/engine/planter";
import { rankTrendContest } from "@dafung/core/engine/trend-contest";
import { makeEngine, makeThreeSeatGame } from "./guanzhong-opening";
import { answerRoundSkillDraft } from "./round-skill-answers";

function finishTurn(g: GameEngine) {
  armPhase(g, { turnPhase: "AwaitingDecision" });
  g.submitCommand({ type: "endDecision" });
  return g.gameEvents;
}

function announceOnslaught() {
  const g = makeThreeSeatGame();
  // 从预告轮选技结束后起步，需要保城的场景再明确授予空城计。
  armPhase(g, { phase: "Playing", activeIndex: 0, round: 7, turnNumber: 19 });
  armFirstTrend(g, "猛攻时刻");
  setJinnangPiles(g, Array(32).fill("投石"), []);
  return g;
}

function play(g: GameEngine, cardId: string, tile: number) {
  giveJinnang(g, g.activeIndex, [cardId]);
  armPhase(g, { turnPhase: "AwaitingJinnang" });
  g.submitCommand({ type: "useJinnang", cardId });
  g.submitCommand({ type: "useJinnang", cardId, targets: [tile] });
}

it("猛攻时刻从第 8 轮实扣计分，冲车扣盾 6 点、扣防 3 点，赛前点燃的城池再扣 1 点", () => {
  const g = announceOnslaught();
  grantProperty(g, 2, g.board.at(0).propertyId, 1);
  grantProperty(g, 1, g.board.at(4).propertyId, 1);
  placePlayer(g, 0, 4);
  play(g, "火烧连营", 0);
  finishTurn(g);
  play(g, "布防", 4);
  finishTurn(g);
  finishTurn(g);

  expect(g.round).toBe(8);
  expect(g.snapshot().trendContest?.scores).toEqual([0, 0, 0]);
  play(g, "冲车", 4);
  expect(g.gameEvents.filter((e) => e.kind === "propertyDamaged")).toMatchObject([
    { shieldLoss: 6, defenseLoss: 3 },
  ]);
  expect(g.snapshot().trendContest?.scores).toEqual([9, 0, 0]);
  expect(extractBatchEvents(g, g.gameEvents).find((e) => e.kind === "strikeResult")).toMatchObject({
    loss: { rewards: [{ seat: 0, amount: 15 }] },
  });
  finishTurn(g);
  expect(g.snapshot().trendContest?.scores).toEqual([10, 0, 0]);
});

it("猛攻时刻冲车攻陷后，易主播报与接城回执对应", () => {
  const g = announceOnslaught();
  const { propertyId } = g.board.at(0);
  grantProperty(g, 1, propertyId, 1);
  setDefense(g, 1, propertyId, 2);
  for (let i = 0; i < 3; i++) finishTurn(g);
  play(g, "冲车", 0);
  const result = extractBatchEvents(g, g.gameEvents).find((e) => e.kind === "strikeResult")!;
  expect(result.loss?.takeover?.toSeat).toBe(0);
  expect(g.gameEvents[result.eventIndex]).toMatchObject({ kind: "assetTransferred", propertyId });
});

it("续火只改变后续归属，末席额外回合的燃烧计入最终成绩，赛后实扣不再计分", () => {
  const g = announceOnslaught();
  grantProperty(g, 2, g.board.at(0).propertyId, 1);
  for (let i = 0; i < 3; i++) finishTurn(g);
  play(g, "火烧连营", 0);
  finishTurn(g);
  play(g, "火烧连营", 0);
  for (let i = 0; i < 4; i++) finishTurn(g);
  expect(g.snapshot().trendContest?.scores).toEqual([3, 4, 0]);

  giveJinnang(g, 2, ["挟天子以令诸侯"]);
  armPhase(g, { turnPhase: "AwaitingJinnang" });
  g.submitCommand({ type: "useJinnang", cardId: "挟天子以令诸侯" });
  finishTurn(g);
  expect([g.round, g.activeIndex]).toEqual([9, 2]);
  finishTurn(g);
  const result = g.snapshot().trendContest;
  expect(result).toMatchObject({
    phase: "finished",
    scores: [3, 5, 0],
    leadingSeats: [1],
    winnerSeat: 1,
  });
  expect(g.gameEvents.some((e) => e.kind === "duelResolved")).toBe(false);
  g.submitCommand({ type: "chooseContestPrize", index: 1 });
  finishTurn(g);
  finishTurn(g);
  expect(finishTurn(g).filter((e) => e.kind === "propertyDamaged")).toMatchObject([
    { round: 10, origin: "burning", sourceSeat: 1, defenseLoss: 1 },
  ]);
  expect(g.snapshot().trendContest).toEqual(result);
  armNextTrend(g, "富甲天下", 13);
  const restored = makeThreeSeatGame();
  restored.restoreFromSnapshot(g.snapshot());
  expect(restored.snapshot().trendContest).toEqual(result);
  expect(restored.snapshot().contestPrize).toMatchObject({ seat: 1 });
  answerRoundSkillDraft(restored);
  armPhase(restored, { activeIndex: 2 });
  finishTurn(restored);
  expect(restored.trend).toMatchObject({ name: "富甲天下", phase: "announced" });
  expect(restored.snapshot().trendContest).toBeNull();
  expect(restored.snapshot().contestPrize).toBeNull();
  armPhase(restored, { activeIndex: 2 });
  finishTurn(restored);
  expect(restored.trend?.phase).toBe("active");
  expect(restored.snapshot().trendContest).toMatchObject({
    name: "富甲天下",
    phase: "active",
    startRound: 13,
    scores: [0, 0, 0],
  });
});

it("提前判胜先取消未完的猛攻，决胜拼点不延长竞赛", () => {
  const g = announceOnslaught();
  grantProperty(g, 2, g.board.at(0).propertyId, 1);
  for (let i = 0; i < 3; i++) finishTurn(g);
  play(g, "投石", 0);
  giveJinnang(g, 1, ["略胜一筹"]);
  setCash(g, 0, 30000);
  setCash(g, 1, 30000);
  pinDice(g, "duel", [6, 1]);
  finishTurn(g);
  expect(g.turnPhase).toBe("AwaitingReaction");
  expect(g.snapshot().trendContest).toBeNull();
  const resumed = makeThreeSeatGame();
  resumed.restoreFromSnapshot(g.snapshot());
  resumed.submitCommand({ type: "respondReaction", seat: 1, use: false });
  expect(resumed.winReason).toBe("TargetNetWorth");
  expect(resumed.round).toBe(8);
  expect(resumed.snapshot().trend).toBeNull();
  g.restoreFromSnapshot(resumed.snapshot());
});

it("先决出竞赛领奖者，领奖后同轮达标并列再决胜，终榜只记决胜拼点", () => {
  const g = announceOnslaught();
  grantProperty(g, 2, g.board.at(0).propertyId, 1);
  for (let i = 0; i < 3; i++) finishTurn(g);
  play(g, "投石", 0);
  finishTurn(g);
  play(g, "投石", 0);
  for (let i = 0; i < 4; i++) finishTurn(g);
  setCash(g, 0, 29000);
  setCash(g, 1, 30000);
  pinDice(g, "duel", [6, 2, 3, 4]);

  const events = finishTurn(g);
  const signs = extractBatchEvents(g, events).filter((e) => e.kind === "duelSigns");
  expect(g.turnPhase).toBe("AwaitingContestPrize");
  expect(g.winner).toBeNull();
  g.submitCommand({ type: "chooseContestPrize", index: 0 });
  signs.push(...extractBatchEvents(g, g.gameEvents).filter((e) => e.kind === "duelSigns"));
  expect(signs.map(({ contest, winnerSeat }) => [contest, winnerSeat])).toEqual([
    ["猛攻时刻", 0],
    [null, 1],
  ]);
  expect(g.snapshot().trendContest).toMatchObject({ winnerSeat: 0 });
  expect(g.winner).toBe(g.players[1]);
  expect(g.snapshot().matchStatistics.finished!.duels).toEqual([
    {
      sides: [
        { seat: 0, roll: 3 },
        { seat: 1, roll: 4 },
      ],
      winnerSeat: 1,
    },
  ]);
});

it("破产者保留历史排名，结算时只取在场且有正分的并列榜首", () => {
  const seats = ["魏", "蜀", "吴", "群"].map((guohao) => ({ name: guohao, guohao, isBot: false }));
  const g = makeEngine(7, seats);
  armPhase(g, { phase: "Playing", activeIndex: 3, round: 7, turnNumber: 28 });
  armFirstTrend(g, "猛攻时刻");
  setJinnangPiles(g, Array(24).fill("投石"), []);
  grantProperty(g, 1, g.board.at(0).propertyId, 1);
  grantProperty(g, 2, g.board.at(1).propertyId, 1);
  finishTurn(g);
  for (const tile of [0, 1, 0]) {
    play(g, "冲车", tile);
    finishTurn(g);
  }
  play(g, "投石", 0);
  finishTurn(g);
  play(g, "冲车", 0);
  armDebt(g, 20000, null);
  g.submitCommand({ type: "declareBankruptcy" });
  play(g, "投石", 1);
  finishTurn(g);
  play(g, "投石", 0);
  const { trendContest, players } = g.snapshot();
  const standings = rankTrendContest(trendContest!, players);
  expect(standings).toEqual([
    { rank: 1, seat: 0, score: 18, isBankrupt: true, eligible: false },
    { rank: 2, seat: 1, score: 12, isBankrupt: false, eligible: true },
    { rank: 2, seat: 2, score: 12, isBankrupt: false, eligible: true },
    { rank: 4, seat: 3, score: 3, isBankrupt: false, eligible: true },
  ]);
  pinDice(g, "duel", [5, 6]);
  finishTurn(g);
  finishTurn(g);
  expect(g.gameEvents.filter((e) => e.kind === "duelResolved")).toMatchObject([
    {
      contest: "猛攻时刻",
      sides: [
        { seat: 1, roll: 5 },
        { seat: 2, roll: 6 },
      ],
      winnerSeat: 2,
    },
  ]);
  expect(g.snapshot().trendContest).toMatchObject({
    scores: [18, 12, 12, 3],
    leadingSeats: [1, 2],
    winnerSeat: 2,
  });
  g.submitCommand({ type: "chooseContestPrize", index: 0 });
  expect(g.winner).toBeNull();
  expect(g.round).toBe(10);
  finishTurn(g);
  expect(g.activeIndex).toBe(2);
  armDebt(g, 20000, null);
  g.submitCommand({ type: "declareBankruptcy" });
  const restored = makeEngine(7, seats);
  restored.restoreFromSnapshot(g.snapshot());
  expect(restored.players[2].isBankrupt).toBe(true);
  expect(restored.contestPrize).toEqual({ kind: "cash", seat: 2, cash: 1000 });
  expect(rankTrendContest(restored.trendContest!, restored.players)).toEqual(standings);
});

it("恢复时拒绝遗漏座位的成绩和零分榜首", () => {
  const g = announceOnslaught();
  for (let i = 0; i < 3; i++) finishTurn(g);
  const saved = g.snapshot();
  for (const trendContest of [null, { ...saved.trendContest!, scores: [0, 0] }])
    expect(() => makeThreeSeatGame().restoreFromSnapshot({ ...saved, trendContest })).toThrow(
      /快照 trendContest/,
    );
  for (let i = 0; i < 6; i++) finishTurn(g);
  const finished = g.snapshot();
  if (finished.trendContest?.phase !== "finished") throw new Error("第 9 轮后应已锁榜");
  const invalid = {
    ...finished.trendContest,
    leadingSeats: [0],
    winnerSeat: 0,
  };
  expect(() =>
    makeThreeSeatGame().restoreFromSnapshot({ ...finished, trendContest: invalid }),
  ).toThrow(/快照 trendContest/);
});

it("竞赛有获奖者时不能跳过领奖，恢复时拒绝缺失候选、待办或到账回执", () => {
  const g = announceOnslaught();
  grantProperty(g, 2, g.board.at(0).propertyId, 1);
  for (let i = 0; i < 3; i++) finishTurn(g);
  play(g, "投石", 0);
  for (let i = 0; i < 5; i++) finishTurn(g);
  finishTurn(g);
  const pending = g.snapshot();
  const restored = makeThreeSeatGame();
  expect(() => restored.restoreFromSnapshot({ ...pending, contestPrizes: null })).toThrow(
    /竞赛领奖/,
  );
  expect(() => restored.restoreFromSnapshot({ ...pending, turnPhase: "EndTurn" })).toThrow(
    /竞赛领奖/,
  );
  restored.restoreFromSnapshot(pending);
  restored.submitCommand({ type: "chooseContestPrize", index: 1 });
  const awarded = restored.snapshot();
  expect(() => g.restoreFromSnapshot({ ...awarded, contestPrize: null })).toThrow(/竞赛领奖/);
});

it("被识破的冲车无实扣，全桌零分时在轮末现金判胜前锁榜，不产生领奖人", () => {
  const g = announceOnslaught();
  grantProperty(g, 1, g.board.at(0).propertyId, 1);
  setDefense(g, 1, g.board.at(0).propertyId, 3);
  g.gainSkill(1, "kongchengji");
  for (let i = 0; i < 3; i++) finishTurn(g);
  giveJinnang(g, 1, ["识破诡计"]);
  play(g, "冲车", 0);
  g.submitCommand({
    type: "respondReaction",
    seat: 1,
    use: true,
    cardId: "识破诡计",
    handIndex: 0,
  });
  expect(g.gameEvents.some((event) => event.kind === "jinnangVoided")).toBe(true);
  expect(g.players[1].heldSkills).toEqual([{ skillId: "kongchengji", lastFiredRound: null }]);
  expect(g.players[1].properties).toMatchObject([{ defense: 3, damageRanking: [] }]);
  for (let i = 0; i < 5; i++) finishTurn(g);
  setCash(g, 1, 29999);
  const events = finishTurn(g);
  expect(
    events.filter((e) => e.kind === "trendContestChanged" || e.kind === "gameOver"),
  ).toMatchObject([
    {
      kind: "trendContestChanged",
      contest: { phase: "finished", scores: [0, 0, 0], leadingSeats: [], winnerSeat: null },
    },
    { kind: "gameOver", reason: "TargetNetWorth" },
  ]);
  expect(events.some((e) => e.kind === "duelResolved")).toBe(false);
  expect(g.snapshot().trendContest?.phase).toBe("finished");
});
