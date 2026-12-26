import type { GameEngine } from "@dafung/core/engine/authority";
import type { GameEvent } from "@dafung/core/engine/game-events";
import {
  applySeatEventBatch,
  hydrateSeatReplica,
  type SeatReplica,
} from "@dafung/core/protocol/seat-replica";
import {
  encodeDownlink,
  eventsMsg,
  type EventBatchMsg,
  type SnapshotMsg,
} from "@dafung/core/protocol/wire";
import {
  projectSeatSummary,
  redactEvents,
  seatProgressOf,
} from "@dafung/core/room/seat-projection";

/** 从种植后的权威前态获取座位摘要，并使用同一 JSON 边界恢复副本。 */
export function seatReplicaForTest(engine: GameEngine, seat: number): SeatReplica {
  const summary: SnapshotMsg = {
    ...projectSeatSummary(engine, seat),
    type: "snapshot",
    roomId: "fixture",
    seatCount: engine.players.length,
    host: 0,
    started: true,
    mapId: engine.mapId,
    customTarget: null,
    seats: engine.players.map(({ guohao, isBot }, index) => ({
      seat: index,
      kind: isBot ? "bot" : "human",
      taken: true,
      online: true,
      autoPilot: false,
      guohao,
    })),
    decisionPoint: null,
  };
  return hydrateSeatReplica(JSON.parse(encodeDownlink(summary)) as SnapshotMsg);
}

/** 投影本席获准的事件，并按权威拍末进度更新。 */
export function applySeatEventsForTest(
  replica: SeatReplica,
  engine: GameEngine,
  seat: number,
  batch: readonly GameEvent[] = engine.gameEvents,
): void {
  const progress = seatProgressOf(engine);
  const { choices, roundSkillDraft, nextSkillDraftRound } = projectSeatSummary(
    engine,
    seat,
    progress,
  );
  const decisionDetails = { choices, roundSkillDraft, nextSkillDraftRound };
  const frame = eventsMsg(
    redactEvents(batch, seat),
    progress,
    undefined,
    null,
    undefined,
    undefined,
    decisionDetails,
  );
  applySeatEventBatch(replica, JSON.parse(frame) as EventBatchMsg);
}
