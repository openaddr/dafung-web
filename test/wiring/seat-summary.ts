import type { GameEngine } from "@dafung/core/engine/authority";
import type { GameEvent } from "@dafung/core/engine/game-events";
import { reactionQueriesSeat } from "@dafung/core/engine/reaction-window";
import {
  reactionChoicesForSeat,
  reactionDecisionPointOf,
} from "@dafung/core/room/reaction-decisions";
import {
  encodeDownlink,
  type EventBatchMsg,
  type ReactionTiming,
  type SeatDecision,
  type SnapshotMsg,
} from "@dafung/core/protocol/wire";
import {
  projectSeatSummary,
  redactEvents,
  seatDecisionDetailsOf,
  seatProgressOf,
} from "@dafung/core/room/seat-projection";

type SeatGrant = SeatDecision & { reactionTiming?: ReactionTiming };

/** 接线场景默认从开窗时刻开始，也可指定恢复时剩余的毫秒数。 */
export function reactionFrame(engine: GameEngine, seat: number, remainingMs?: number): SeatGrant {
  const pending = engine.pendingReaction;
  if (pending === null || !reactionQueriesSeat(pending.view, seat)) return { decisionPoint: null };
  const { seq, view } = pending;
  const reactionTiming = {
    seq,
    remainingMs: remainingMs === undefined ? view.windowMs : remainingMs,
  };
  const decisionPoint = reactionDecisionPointOf(engine, seat);
  return decisionPoint === null
    ? { decisionPoint, reactionTiming }
    : { decisionPoint, reactionTiming, decisionOptions: reactionChoicesForSeat(engine, seat) };
}

/** 权威测试场景交付与真实座位摘要同形的 JSON。 */
export function seatSummary(
  authority: GameEngine,
  seat: number,
  decision: SeatGrant = { decisionPoint: null },
): SnapshotMsg {
  return {
    type: "snapshot",
    roomId: "TEST",
    seatCount: authority.players.length,
    started: true,
    host: 0,
    mapId: authority.mapId === "" ? null : authority.mapId,
    customTarget: null,
    seats: [],
    ...projectSeatSummary(authority, seat),
    ...decision,
  };
}

export function seatEventBatch(
  authority: GameEngine,
  seat: number,
  batch: readonly GameEvent[] = authority.gameEvents,
): EventBatchMsg {
  return JSON.parse(
    encodeDownlink({
      type: "events",
      events: redactEvents(batch, seat),
      progress: seatProgressOf(authority),
      decisionPoint: null,
      decisionDetails: seatDecisionDetailsOf(authority, seat),
    }),
  ) as EventBatchMsg;
}
