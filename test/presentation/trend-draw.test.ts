import { expect, it } from "bun:test";
import { seatSupplements, trendDraws } from "@app/fx/hand-draw";
import { PublicActions } from "@app/fx/public-actions";
import {
  armFirstTrend,
  armPhase,
  giveJinnang,
  grantProperty,
  setJinnangPiles,
} from "@dafung/core/engine/planter";
import { makeEngine, makeThreeSeatGame } from "../guanzhong-opening";
import { seatEventBatch, seatSummary } from "../wiring/seat-summary";

it("休养资格只在亮出攻牌时撤下，被识破后仍按实际出手记录", () => {
  const game = makeEngine();
  armPhase(game, { phase: "Playing", turnPhase: "AwaitingJinnang", round: 8, turnNumber: 15 });
  armFirstTrend(game, "休养生息");
  grantProperty(game, 1, game.board.at(1).propertyId, 1);
  giveJinnang(game, 0, ["投石"]);
  giveJinnang(game, 1, ["识破诡计"]);
  const play = { type: "useJinnang", cardId: "投石" } as const;
  expect(game.submitCommand(play)).toBeUndefined();
  expect(game.submitCommand({ ...play, targets: [1] })).toBeUndefined();
  const actions = new PublicActions();
  actions.accept(game, seatEventBatch(game, 1).events);
  const hit = actions.store.getState()[0].actions[0].id;
  const eligible = (seq?: number) =>
    trendDraws(actions.store.getState(), seatSummary(game, 1), seq, { frame: null, pending: [] });
  expect(eligible(hit - 1)).toEqual({ origin: "trend-rest", seats: [0, 1] });
  expect(eligible(hit)).toEqual({ origin: "trend-rest", seats: [1] });
  expect(
    game.submitCommand({ type: "respondReaction", seat: 1, use: true, cardId: "识破诡计" }),
  ).toBeUndefined();
  actions.accept(game, seatEventBatch(game, 1).events);
  expect(eligible()).toEqual({ origin: "trend-rest", seats: [1] });
});

it("休养按收牌席逐笔揭晓，末笔与下轮首席摸牌分开，出牌后撤下", () => {
  const game = makeThreeSeatGame();
  armPhase(game, {
    phase: "Playing",
    turnPhase: "AwaitingDecision",
    activeIndex: 2,
    round: 8,
    turnNumber: 24,
  });
  armFirstTrend(game, "休养生息");
  setJinnangPiles(game, Array(7).fill("急行令"), []);
  expect(game.submitCommand({ type: "endDecision" })).toBeUndefined();
  const actions = new PublicActions();
  actions.accept(game, seatEventBatch(game, 1).events);
  const groups = actions.store.getState();
  const last = groups.find((group) => group.kind === "roundEnd")!.actions[0].id;
  const result = (seq?: number) => seatSupplements(actions.store.getState(), seq, []);
  expect(result(last - 1).has(2)).toBe(false);
  const supply = { origin: "trend-rest", count: 2 } as const;
  expect(result(last)).toEqual(
    new Map([
      [0, supply],
      [1, supply],
      [2, supply],
    ]),
  );
  expect(result()).toEqual(result(last));
  expect(groups[0].actions[0].draw).toMatchObject({ origin: "turn", seat: 0, count: 1 });
  expect(game.submitCommand({ type: "useJinnang", cardId: "急行令" })).toBeUndefined();
  actions.accept(game, seatEventBatch(game, 1).events);
  expect(result().size).toBe(0);
});
