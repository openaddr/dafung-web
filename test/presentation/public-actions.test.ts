import { expect, it } from "bun:test";
import { PublicActions, readPublicActions } from "@app/fx/public-actions";
import { giveJinnang } from "@dafung/core/engine/planter";
import { finishSetup, makeEngine } from "../guanzhong-opening";
import { seatReplicaForTest } from "../online/seat-replica-fixture";
import { finishTurn, finishTurnAndDraft } from "../turn-end";
import { seatEventBatch, seatSummary } from "../wiring/seat-summary";

it("同一回合续发公开记录，校准沿用已结束回合，当前行动与归座一致", () => {
  const game = finishSetup(makeEngine());
  finishTurn(game);
  giveJinnang(game, game.activeIndex, ["急行令"]);
  const replica = seatReplicaForTest(game, 0);
  const actions = new PublicActions();
  actions.calibrate(replica.snapshot, game.board);
  const previous = () => actions.store.getState().find((g) => g.kind === "turn" && g.turn === 1);
  const completed = previous();
  expect(completed).toBeDefined();

  expect(game.submitCommand({ type: "useJinnang", cardId: "急行令" })).toBeUndefined();
  actions.accept(game, seatEventBatch(game, 0).events);
  replica.calibrate(seatSummary(game, 0));
  actions.calibrate(replica.snapshot, game.board);
  expect(actions.store.getState()).toEqual(readPublicActions(replica.snapshot, game.board, 1));
  expect(previous()).toBe(completed);
});

it("近期回合前移，沿用窗口内的旧回合并保留轮首归属", () => {
  const game = finishSetup(makeEngine());
  for (let i = 0; i < 4; i++) finishTurnAndDraft(game);
  const replica = seatReplicaForTest(game, 0);
  const actions = new PublicActions();
  actions.calibrate(replica.snapshot, game.board);
  const second = actions.store.getState().find((g) => g.turn === 2);
  finishTurnAndDraft(game);
  replica.calibrate(seatSummary(game, 0));
  actions.calibrate(replica.snapshot, game.board);
  const groups = actions.store.getState();
  expect(groups).toEqual(readPublicActions(replica.snapshot, game.board, 2));
  expect(groups.at(-1)).toBe(second);
});
