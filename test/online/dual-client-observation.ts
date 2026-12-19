// 双端对跑的控制意图与读数(ADR-0065):IPC 只传数据与测试意图,
// 对局传输仍经 OnlineController → ReconnectingSocket → 真实 WebSocket。
import type { useGameStore } from "@app/store/gameStore";
import type { useNetStore } from "@app/store/netStore";
import type { SeatSnapshot } from "@dafung/core/protocol/seat-record";
import type { LandDecisionCommand } from "@dafung/core/protocol/wire";
import type { GameEvent } from "@dafung/core/engine/game-events";

export type DualClientRetryMode = "automatic" | "held" | "exhausted";

export interface DualClientObservation {
  seat: number;
  hydrated: boolean;
  sessionReady: boolean;
  pending: boolean;
  snapshot: SeatSnapshot | null;
  game: Pick<ReturnType<typeof useGameStore.getState>, "viewSeat" | "screen" | "hint"> & {
    snapshot: SeatSnapshot | null;
  };
  net: Pick<
    ReturnType<typeof useNetStore.getState>,
    | "roomId"
    | "host"
    | "started"
    | "mapId"
    | "customTarget"
    | "seats"
    | "mySeat"
    | "connection"
    | "connectionFailure"
    | "reconnect"
    | "eventBatchSeq"
    | "lastEvents"
  >;
  wire: {
    urls: string[];
    readyStates: number[];
    receivedTypes: string[];
    events: GameEvent[];
    errors: string[];
    retryDelays: number[];
    retryPending: number;
  };
  credentials: { roomId: string; seatToken: string } | null;
}

export type DualClientOperation =
  | { kind: "observe" }
  | { kind: "createRoom"; seats: number; seed: number; guohao?: string }
  | { kind: "joinRoom"; roomId: string }
  | { kind: "pickMap"; mapId: string }
  | { kind: "startGame" }
  | { kind: "dismissRoom" }
  | { kind: "pickCapital"; tileIndex: number }
  | { kind: "declineJinnang" }
  | { kind: "closeSocket" }
  | { kind: "reconnect" }
  | { kind: "advanceReconnect" }
  | { kind: "setAutoPilot"; on: boolean }
  | { kind: "chooseLand"; command: LandDecisionCommand["type"] }
  | { kind: "passReaction" | "repeatReaction" }
  | { kind: "reset" };

export interface DualClientRequest {
  id: number;
  operation: DualClientOperation;
}

export type DualClientResponse =
  | { id: number; ok: true; observation: DualClientObservation }
  | { id: number; ok: false; error: string };
