import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createClock } from "@sinonjs/fake-timers";
import type { GameEngine } from "@dafung/core/engine/authority";
import { armPhase, giveJinnang } from "@dafung/core/engine/planter";
import { LobbyApi, readSeatEntry } from "@dafung/core/protocol/lobby-api";
import { version } from "../../package.json";
import { createMemorySocketPair } from "@dafung/core/room/memory-transport";
import { SeatConnections, type SeatEndpoint } from "@dafung/core/room/seat-connections";
import { seatEndpoint, type WsSeat } from "../../apps/server/src/seat-endpoint";
import { RoomRegistry, type RoomRegistryOptions } from "@dafung/core/room/room";
import { MemoryRoomPersistence } from "@dafung/core/room/room-persistence";
import { lobbyView } from "@dafung/core/room/seat-projection";
import { FileRoomPersistence } from "../../apps/server/src/room-persistence";
import { MAP } from "../../scripts/engine-helpers";
import type { HeadlessPlayer } from "../../scripts/headless-player";
import { OnlineClient } from "../../scripts/online-client";
import { createReceiptLoss } from "./receipt-loss";
import { finishRoomCapitals, startHumanRoom } from "./room-capitals";

export type TestRoom = Awaited<ReturnType<typeof openHeadlessTestRoom>>;
type TestSeats = { seatCount?: 3 | 8 };

/** 归座时会同步下发首帧，先让客户端接收，再绑定座位并等玩家读完摘要。 */
export async function connectMemoryPlayer(
  player: HeadlessPlayer,
  connections: SeatConnections,
  tokens: readonly string[],
  intercept?: (endpoint: SeatEndpoint) => void,
) {
  const { roomId, seat } = player;
  const { host, client } = createMemorySocketPair(seat);
  intercept?.(host);
  const wire = OnlineClient.attach(`ws://localhost/?room=${roomId}&seat=${seat}`, client);
  connections.connect(roomId, seat, tokens[seat], host);
  await player.connect(wire);
  return wire;
}

/** 单机房丢回执时断开所有连接，归座仍用原房间。 */
export async function openMemoryTestRoom<Scenario>(
  prepare: (engine: GameEngine) => Scenario,
  { seatCount = 3, ...options }: Pick<RoomRegistryOptions, "clock"> & TestSeats = {},
) {
  const registry = new RoomRegistry(new MemoryRoomPersistence(), undefined, undefined, options);
  const {
    engine,
    room,
    roomId: id,
    tokens,
  } = await startHumanRoom(registry, seatCount, { seed: 1 });
  const connections = new SeatConnections(registry);
  const disconnect = () => connections.shutdown(room);
  const { intercept, dropNextReceipt } = createReceiptLoss(disconnect);
  return {
    id,
    scenario: prepare(engine),
    connect: (player: HeadlessPlayer) =>
      connectMemoryPlayer(player, connections, tokens, intercept),
    disconnect,
    dropNextReceipt,
    close: () => connections.dismissRoom(id, tokens[room.hostSeat]),
  };
}

/** 三席沿用指定国号。八席与单机内存房共用国号抽取与选都顺序。 */
async function startOnlineRoom(registry: RoomRegistry, seatCount: 3 | 8) {
  if (seatCount === 8) return startHumanRoom(registry, seatCount, { seed: 1 });
  const { room, token } = registry.createRoom({
    seatCount,
    botIdx: new Set(),
    hostConfig: { seed: 1 },
    guohao: "蜀",
  });
  const id = room.roomId;
  const tokens = [token, registry.joinSeat(id, "吴").token, registry.joinSeat(id, "魏").token];
  registry.setMap(id, "guanzhong", token, new Set(["guanzhong"]));
  await registry.startGame(id, token, undefined, () => MAP);
  const engine = await finishRoomCapitals(registry, id);
  return { roomId: id, tokens, engine };
}

/** 测试房可控制时钟、写盘故障和回执送达，入座、裁决与恢复走房间公共入口。 */
export async function openHeadlessTestRoom<Scenario = void>(
  guestHand: string[] = [],
  prepare?: (engine: GameEngine) => Scenario,
  {
    seatCount = 3,
    ...options
  }: Pick<RoomRegistryOptions, "decisionTimeoutMs" | "retentionWindowMs"> & TestSeats = {},
) {
  const directory = mkdtempSync(join(tmpdir(), "dafung-headless-"));
  let time = createClock(10_000);
  const now = () => time.now;
  let failSave = false;
  class TestRoomPersistence extends FileRoomPersistence {
    override save(record: Parameters<FileRoomPersistence["save"]>[0]): void {
      if (failSave) {
        failSave = false;
        throw new Error("磁盘已满");
      }
      super.save(record);
    }
  }
  const makeRegistry = () => {
    const scheduler = time;
    return new RoomRegistry(new TestRoomPersistence(directory), undefined, undefined, {
      ...options,
      reactionWindowMs: 1000,
      clock: {
        now: () => scheduler.now,
        setTimeout: scheduler.setTimeout,
        clearTimeout: (id) => scheduler.clearTimeout(id as ReturnType<typeof scheduler.setTimeout>),
      },
    });
  };
  let registry = makeRegistry();
  const { roomId: id, tokens, engine } = await startOnlineRoom(registry, seatCount);
  giveJinnang(engine, 0, ["兵粮寸断", "火烧连营", "兵粮寸断"]);
  giveJinnang(engine, 1, guestHand);
  giveJinnang(engine, 2, []);
  armPhase(engine, { phase: "Playing", turnPhase: "AwaitingJinnang", activeIndex: 0 });
  const scenario = prepare?.(engine);

  let connections = new SeatConnections(registry);
  const stopConnections = () => connections.shutdown(registry.get(id)!);
  const { intercept, dropNextReceipt } = createReceiptLoss(stopConnections);
  const server = Bun.serve<WsSeat>({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request, server) {
      const params = new URL(request.url).searchParams;
      const seat = Number(params.get("seat"));
      const entry = readSeatEntry(params);
      if (!entry) return new Response("Invalid seat entry", { status: 400 });
      const admit = connections.authorize(id, seat, params.get("token"), entry);
      if (params.get("room") !== id || !admit) return new Response("Unauthorized", { status: 401 });
      if (!server.upgrade(request, { data: { roomId: id, seat, admit, connection: null } }))
        return new Response("Upgrade failed", { status: 400 });
      return undefined;
    },
    websocket: {
      open(ws) {
        const endpoint = seatEndpoint(ws);
        intercept(endpoint);
        ws.data.connection = ws.data.admit(endpoint);
      },
      async message(ws, raw) {
        if (ws.data.connection) await ws.data.connection.receive(String(raw));
      },
      close(ws) {
        ws.data.connection?.disconnect();
      },
    },
  });

  const api = new LobbyApi(() => server.url.origin, fetch, version);
  const reconnectIds = new Map<number, string>();
  const wsUrl = (seat: number) => {
    const credentials = { roomId: id, seatToken: tokens[seat] };
    const resume = reconnectIds.get(seat);
    if (resume !== undefined) return api.wsUrl(credentials, seat, { resume });
    const claim = crypto.randomUUID();
    reconnectIds.set(seat, claim);
    return api.wsUrl(credentials, seat, { claim });
  };
  const socket = (seat: number) => OnlineClient.connect(wsUrl(seat), { now });
  return {
    id,
    scenario,
    now,
    wsUrl,
    joinReply: (seat: number) => ({
      ...lobbyView(registry.get(id)!, connections.onlineSeats(registry.get(id)!)),
      ok: true as const,
      seat,
      seatToken: tokens[seat],
    }),
    advance: (ms: number) => time.tickAsync(ms),
    socket,
    async connect(player: HeadlessPlayer) {
      const wire = await socket(player.seat);
      await player.connect(wire);
      return wire;
    },
    failNextSave() {
      failSave = true;
    },
    dropNextReceipt,
    restart() {
      stopConnections();
      time = createClock(time.now);
      registry = makeRegistry();
      connections = new SeatConnections(registry);
      const restored = registry.restoreAll(() => MAP, connections.restore, connections.broadcast);
      if (restored !== 1) throw new Error("测试房重启后未恢复原房间");
    },
    async close() {
      stopConnections();
      await server.stop(true);
      rmSync(directory, { recursive: true, force: true });
    },
  };
}
