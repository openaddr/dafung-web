import type { GameEngine } from "@dafung/core/engine/authority";
import type { GameEvent } from "@dafung/core/engine/game-events";
import { SeatReplica } from "@dafung/core/protocol/seat-replica";
import { encodeDownlink, type SnapshotMsg } from "@dafung/core/protocol/wire";
import { seatEventBatch, seatSummary } from "../wiring/seat-summary";

/** 从种植后的权威前态获取座位摘要，并使用同一 JSON 边界恢复副本。 */
export function seatReplicaForTest(engine: GameEngine, seat: number): SeatReplica {
  const frame = encodeDownlink(seatSummary(engine, seat));
  return new SeatReplica(JSON.parse(frame) as SnapshotMsg);
}

/** 投影本席获准的事件，并按权威拍末进度更新。 */
export function applySeatEventsForTest(
  replica: SeatReplica,
  engine: GameEngine,
  seat: number,
  batch: readonly GameEvent[] = engine.gameEvents,
): void {
  replica.apply(seatEventBatch(engine, seat, batch));
}
