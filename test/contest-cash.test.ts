import { expect, it } from "bun:test";
import type { GameEngine } from "@dafung/core/engine/authority";
import {
  armFirstTrend,
  armLanding,
  armPhase,
  armVisitor,
  giveJinnang,
  giveTreasure,
  pinDice,
  placePlayer,
  setCash,
  setDefense,
  setJinnangPiles,
} from "@dafung/core/engine/planter";
import { createTreasureDeck } from "@dafung/core/engine/treasures";
import { finishSetupWithoutJinnang, makeThreeSeatGame } from "./guanzhong-opening";
import { answerRoundSkillDraft } from "./round-skill-answers";

function finishTurn(g: GameEngine) {
  armPhase(g, { turnPhase: "AwaitingDecision" });
  g.submitCommand({ type: "endDecision" });
}

it("富甲天下不计预告轮补给，购城、两次交易和两轮守城后净减 270 两，全桌无人可领奖", () => {
  const g = makeThreeSeatGame();
  finishSetupWithoutJinnang(g);
  armPhase(g, { activeIndex: 2, round: 6, turnNumber: 18 });
  armFirstTrend(g, "富甲天下");
  setJinnangPiles(g, Array(24).fill("投石"), []);
  setCash(g, 0, 4000);
  finishTurn(g);
  expect(g.snapshot().trend).toMatchObject({ name: "富甲天下", phase: "announced" });
  answerRoundSkillDraft(g);
  placePlayer(g, 0, g.players[0].capitalIndex - 1);
  pinDice(g, "march", [1]);
  armPhase(g, { turnPhase: "Roll" });
  g.submitCommand({ type: "rollAndMove" });
  expect(g.players[0].cash).toBe(5000);
  expect(g.snapshot().trendContest).toBeNull();
  finishTurn(g);
  finishTurn(g);
  expect(g.snapshot().trendContest).toMatchObject({
    phase: "active",
    startRound: 8,
    endRound: 9,
    scores: [0, 0, 0],
  });

  const propertyId = "prop-wujun";
  armPhase(g, { turnPhase: "AwaitingDecision" });
  armLanding(g, { kind: "PropertyAvailable", propertyId });
  g.submitCommand({ type: "buyProperty" });
  expect(g.snapshot().trendContest?.scores).toEqual([-2300, 0, 0]);

  // 吴郡为 1 级郡城，两件 5 级珍宝各卖 900 两，每轮守城另领 115 两。
  const treasures = createTreasureDeck()
    .filter((t) => t.level === 5)
    .slice(0, 2);
  giveTreasure(g, 0, treasures);
  for (const { id } of treasures) {
    armVisitor(g, propertyId, 0);
    armPhase(g, { turnPhase: "AwaitingTreasureOwner" });
    g.submitCommand({ type: "resolveTreasureOwner", action: { type: "premium", treasureId: id } });
    finishTurn(g);
    if (g.round === 9) finishTurn(g);
  }
  expect(g.players[0].cash).toBe(4730);
  expect(g.snapshot().trendContest).toMatchObject({
    phase: "finished",
    scores: [-270, -1800, 0],
    leadingSeats: [],
    winnerSeat: null,
  });
  expect(g.round).toBe(10);
});

it("都城攻陷按实际扣银和分池计分，归座后回都补给仍按原开赛现金计算", () => {
  const g = makeThreeSeatGame();
  finishSetupWithoutJinnang(g);
  armPhase(g, { activeIndex: 2, round: 7, turnNumber: 21 });
  armFirstTrend(g, "富甲天下");
  const capital = g.players[1].capitalIndex;
  setCash(g, 1, 101);
  setDefense(g, 1, g.board.at(capital).propertyId, 1);
  giveJinnang(g, 0, ["投石"]);
  finishTurn(g);
  g.submitCommand({ type: "useJinnang", cardId: "投石" });
  g.submitCommand({ type: "useJinnang", cardId: "投石", targets: [capital] });
  const saved = g.snapshot();
  expect(saved.trendContest?.scores).toEqual([55, -50, 0]);

  const restored = makeThreeSeatGame();
  const openingCash = saved.players.map((p) => p.cash);
  const stale = { ...saved.trendContest!, openingCash };
  expect(() => restored.restoreFromSnapshot({ ...saved, trendContest: stale })).toThrow(/开赛现金/);
  restored.restoreFromSnapshot(saved);
  finishTurn(restored);
  placePlayer(restored, 1, capital - 1);
  pinDice(restored, "march", [1]);
  armPhase(restored, { turnPhase: "Roll" });
  restored.submitCommand({ type: "rollAndMove" });
  expect(restored.snapshot().trendContest?.scores).toEqual([55, 950, 0]);
});
