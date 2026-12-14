import { submitCapitalForSetup } from "./room-capitals";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createClock } from "@sinonjs/fake-timers";
import type { GameEngine } from "@dafung/core/engine/authority";
import { armPhase, giveJinnang } from "@dafung/core/engine/planter";
import type { SubmissionResultMsg } from "@dafung/core/protocol/wire";
import { LobbyApi, readSeatEntry } from "@dafung/core/protocol/lobby-api";
import { version } from "../../package.json";
import { SeatConnections } from "@dafung/core/room/seat-connections";
import { seatEndpoint, type WsSeat } from "../../apps/server/src/seat-endpoint";
import { RoomRegistry, type RoomRegistryOptions } from "@dafung/core/room/room";
import { lobbyView } from "@dafung/core/room/seat-projection";
import { FileRoomPersistence } from "../../apps/server/src/room-persistence";
import { MAP } from "../../scripts/engine-helpers";
import { OnlineClient } from "../../scripts/online-client";

/** 独立进程加载生产服务，使用临时端口和专用数据目录。 */
export async function startProductionRoomServer(options?: { botStepMs: number }) {
  const root = join(import.meta.dir, "..", "..");
  const work = mkdtempSync(join(tmpdir(), "dafung-production-room-"));
  const roomsDir = join(work, "rooms");
  const extensions = join(work, "extensions");
  mkdirSync(extensions);
  const listening = Promise.withResolvers<number>();
  const server = Bun.spawn(
    [
      process.execPath,
      "--eval",
      `import { engineServer } from "./apps/server/src/server";
       process.on("disconnect", () => process.exit(0));
       process.send(engineServer.port);`,
    ],
    {
      cwd: root,
      env: {
        ...process.env,
        HOST: "127.0.0.1",
        PORT: "0",
        ROOMS_DIR: roomsDir,
        LOGS_DIR: join(work, "logs"),
        EXTENSIONS_DIR: extensions,
        MAPS_DIR: join(root, "packages", "core", "maps"),
        DECISION_TIMEOUT_MS: "0",
        RETENTION_WINDOW_MS: "0",
        ...(options === undefined ? {} : { E2E_BOT_STEP_MS: String(options.botStepMs) }),
      },
      stdout: "ignore",
      stderr: "pipe",
      ipc: (port: number) => listening.resolve(port),
    },
  );
  const stderr = new Response(server.stderr).text();
  const close = async () => {
    if (server.exitCode === null) server.kill();
    await Promise.all([server.exited, stderr]);
    rmSync(work, { recursive: true, force: true });
  };
  const timeout = Promise.withResolvers<never>();
  const timer = setTimeout(() => timeout.reject(new Error("测试服务未在 5 秒内就绪")), 5_000);
  try {
    const port = await Promise.race([
      listening.promise,
      server.exited.then(async (code) => {
        throw new Error(`测试服务提前退出(${code})\n${await stderr}`);
      }),
      timeout.promise,
    ]);
    return { base: `http://127.0.0.1:${port}`, roomsDir, close };
  } catch (error) {
    await close();
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/** 测试房可控制时钟、写盘故障和回执送达，入座、裁决与恢复走房间公共入口。 */
export async function openHeadlessTestRoom<Scenario = void>(
  guestHand: string[] = [],
  prepare?: (engine: GameEngine) => Scenario,
  options?: Pick<RoomRegistryOptions, "decisionTimeoutMs" | "retentionWindowMs">,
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
  const { room, token } = registry.createRoom({
    seatCount: 3,
    botIdx: new Set(),
    hostConfig: { seed: 1 },
    guohao: "蜀",
  });
  const id = room.roomId;
  const tokens = [token, registry.joinSeat(id, "吴").token, registry.joinSeat(id, "魏").token];
  registry.setMap(id, "guanzhong", token, new Set(["guanzhong"]));
  await registry.startGame(id, token, undefined, () => MAP);
  const engine = room.engine!;
  while (engine.phase === "Setup")
    await submitCapitalForSetup(
      registry,
      id,
      engine.currentSetupPlayerIndex,
      engine.offeredCapitals[0],
    );
  giveJinnang(engine, 0, ["兵粮寸断", "火烧连营", "兵粮寸断"]);
  giveJinnang(engine, 1, guestHand);
  giveJinnang(engine, 2, []);
  armPhase(engine, { phase: "Playing", turnPhase: "AwaitingJinnang", activeIndex: 0 });
  const scenario = prepare?.(engine);

  let holdReceipt: ((result: SubmissionResultMsg) => void) | null = null;
  let connections = new SeatConnections(registry);
  const stopConnections = () => connections.shutdown(registry.get(id)!);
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
        const send = endpoint.send;
        endpoint.send = (frame, kind, accepted) => {
          if (holdReceipt === null || kind !== "submissionResult") {
            send(frame, kind, accepted);
            return;
          }
          const held = holdReceipt;
          holdReceipt = null;
          stopConnections();
          held(JSON.parse(frame) as SubmissionResultMsg);
        };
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
    socket: (seat: number) => OnlineClient.connect(wsUrl(seat), { now }),
    failNextSave() {
      failSave = true;
    },
    /** 房间已经写盘，原连接在回执抵达前断开。 */
    dropNextReceipt: () =>
      new Promise<SubmissionResultMsg>((resolve) => {
        holdReceipt = resolve;
      }),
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
