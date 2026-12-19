import { OnlineController } from "@app/controllers/online";
import type { WebSocketLike } from "@app/net/reconnecting-socket";
import type { NetRoomFields } from "@app/store/netStore";
import type { LoadedMap } from "@dafung/core/engine/board-loader";
import type { GameEngine } from "@dafung/core/engine/authority";
import type { MapSource } from "@dafung/core/engine/map-source";
import type { ServerMsg, SnapshotMsg } from "@dafung/core/protocol/wire";
import { connectionAuthorizationMsg } from "@dafung/core/protocol/lobby-api";
import { version } from "../../package.json";
import { seatSummary } from "../wiring/seat-summary";

/** 只控制底层连接和下行到达，入座、退避与校准由生产控制器处理。 */
export class FakeSocket implements WebSocketLike {
  readyState = 0;
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  sent: string[] = [];
  closes = 0;
  constructor(readonly url: string) {}
  send(data: string): void {
    this.sent.push(data);
  }
  close(): void {
    this.closes++;
    this.readyState = 3;
  }
  open(): void {
    this.readyState = 1;
    this.onopen!();
    this.onmessage!({ data: connectionAuthorizationMsg(crypto.randomUUID()) });
  }
  disconnect(): void {
    this.readyState = 3;
    this.onclose!();
  }
  receive(message: ServerMsg): void {
    this.onmessage!({ data: JSON.stringify(message) });
  }
}

export function roomFields(started: boolean, autoPilot = false, seatCount = 2): NetRoomFields {
  return {
    roomId: "SAME",
    host: 0,
    mapId: "guanzhong",
    customTarget: null,
    started,
    seats: Array.from({ length: seatCount }, (_, seat) => ({
      seat,
      kind: "human",
      taken: true,
      online: true,
      autoPilot,
      guohao: null,
    })),
  };
}

export function installSeatServer() {
  const originalFetch = globalThis.fetch;
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: { getItem: () => "http://recovery.test" },
  });
  const requests: string[] = [];
  function serveRoom(fields: NetRoomFields, seat = 1): void {
    globalThis.fetch = (async (input) => {
      requests.push(String(input));
      if (new URL(String(input)).pathname === "/health")
        return Response.json({ ok: true, version });
      return Response.json({ ok: true, seat, seatToken: "original-token", ...fields });
    }) as typeof fetch;
  }

  return {
    requests,
    serveRoom,
    restore() {
      globalThis.fetch = originalFetch;
      if (originalStorage) Object.defineProperty(globalThis, "localStorage", originalStorage);
      else Reflect.deleteProperty(globalThis, "localStorage");
    },
  };
}

/** 换图与开局折叠共用的三席房，第一席收帧，第三席为电脑。 */
export function openingLobby(mapId: string) {
  const room = roomFields(false, false, 3);
  room.seats[2] = { ...room.seats[2], kind: "bot", online: false };
  return { ...room, type: "lobby" as const, roomId: "TEST", seatCount: 3, mapId };
}

export function openingSnapshot(engine: GameEngine): SnapshotMsg {
  return { ...seatSummary(engine, 0), seats: openingLobby(engine.mapId).seats };
}

export async function openFirstSeat(map: LoadedMap, mapSource?: MapSource) {
  const server = installSeatServer();
  try {
    const room = openingLobby("guanzhong");
    server.serveRoom(room, 0);
    let socket!: FakeSocket;
    const controller = new OnlineController(
      map,
      room.mapId,
      {
        maxAttempts: 0,
        socketFactory(url) {
          socket = new FakeSocket(url);
          return socket;
        },
      },
      mapSource,
    );
    await controller.joinRoom(room.roomId);
    socket.open();
    return { controller, socket };
  } finally {
    server.restore();
  }
}
