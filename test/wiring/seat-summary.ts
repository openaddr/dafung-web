import type { GameEngine } from "@dafung/core/engine/authority";
import {
  eventsMsg,
  type EventBatchMsg,
  type ReactionTiming,
  type SeatDecision,
  type SnapshotMsg,
} from "@dafung/core/protocol/wire";
import {
  projectSeatSummary,
  redactEvents,
  seatProgressOf,
} from "@dafung/core/room/seat-projection";

/** 权威测试场景交付与真实座位摘要同形的 JSON。 */
export function seatSummary(
  authority: GameEngine,
  seat: number,
  decision: SeatDecision = { decisionPoint: null },
  reactionTiming?: ReactionTiming,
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
    reactionTiming,
  };
}

export function seatEventBatch(authority: GameEngine, seat: number): EventBatchMsg {
  return JSON.parse(
    eventsMsg(redactEvents(authority.gameEvents, seat), seatProgressOf(authority)),
  ) as EventBatchMsg;
}
