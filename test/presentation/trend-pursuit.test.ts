import { expect, it } from "bun:test";
import { extractBatchEvents } from "@app/fx/event-extract";
import { seatSupplements, trendDraws } from "@app/fx/hand-draw";
import { PublicActions } from "@app/fx/public-actions";
import {
  armFirstTrend,
  armPhase,
  giveJinnang,
  grantProperty,
  setDefense,
  setJinnangPiles,
} from "@dafung/core/engine/planter";
import { makeThreeSeatGame } from "../guanzhong-opening";
import { seatEventBatch, seatSummary } from "../wiring/seat-summary";

it("连营攻陷两城只给出手席一次实得，城况与补牌都揭晓后交接，下一手撤下", () => {
  const game = makeThreeSeatGame();
  armPhase(game, { phase: "Playing", turnPhase: "AwaitingJinnang", round: 8, turnNumber: 22 });
  armFirstTrend(game, "文和乱武");
  for (const seat of [1, 2]) {
    const { propertyId } = game.board.at(seat - 1);
    grantProperty(game, seat, propertyId, 1);
    setDefense(game, seat, propertyId, 1);
  }
  giveJinnang(game, 0, ["火烧连营", "急行令"]);
  setJinnangPiles(game, [], []);
  const play = { type: "useJinnang", cardId: "火烧连营" } as const;
  expect(game.submitCommand(play)).toBeUndefined();
  expect(game.submitCommand({ ...play, targets: [0] })).toBeUndefined();
  const actions = new PublicActions();
  const { events } = seatEventBatch(game, 1);
  const strikes = extractBatchEvents(game, events, undefined, 1).filter(
    (cue) => cue.kind === "strikeResult",
  );
  actions.accept(game, events, strikes);
  const groups = actions.store.getState();
  const snapshot = seatSummary(game, 1);
  const { seq } = groups[0].actions[0].draw!;
  expect(seatSupplements(groups, seq, strikes).size).toBe(0);
  expect(seatSupplements(groups, seq - 1, []).size).toBe(0);
  expect(trendDraws(groups, snapshot, seq, { frame: null, pending: [] })).toMatchObject({
    target: 0,
    transfer: { from: null, count: 1 },
  });
  expect(seatSupplements(groups, seq, [])).toEqual(
    new Map([[0, { origin: "trend-pursuit", count: 1 }]]),
  );
  expect(game.submitCommand({ type: "useJinnang", cardId: "急行令" })).toBeUndefined();
  actions.accept(game, seatEventBatch(game, 1).events);
  expect(seatSupplements(actions.store.getState(), undefined, []).size).toBe(0);
});
