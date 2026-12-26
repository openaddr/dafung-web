import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dir, "..", "..");

interface ServerOptions {
  /** 默认随机端口。两组慢例仍可通过各自的环境变量指定端口，空串表示未指定。 */
  port?: string;
  botStepMs?: number;
  logTtlDays?: number;
  reactionMs?: number;
  startedAt?: number;
}

interface ServerData {
  roomsDir: string;
  logsDir: string;
  extensionsDir: string;
}

if (import.meta.main) {
  if (!process.send) throw new Error("测试服务须通过 IPC 启动");
  process.on("disconnect", () => process.exit(0));
  // 仅响应窗恢复测试传入时间原点。每次重启重新建立相对时钟，定时器仍由生产实现驱动。
  if (process.argv[2] !== undefined) {
    const startedAt = Number(process.argv[2]);
    let now = startedAt;
    Date.now = () => now;
    performance.now = () => now - startedAt;
    process.on("message", (time) => {
      if (typeof time !== "number") throw new Error("测试时钟需要毫秒时间戳");
      now = time;
      process.send!(now);
    });
  }
  const { engineServer } = await import("../../apps/server/src/server");
  process.send(engineServer.port);
}

async function listen(data: ServerData, options: ServerOptions) {
  // 首条回报是实际监听端口，后续每次拨钟等待子进程确认。
  let next = Promise.withResolvers<number>();
  const argv = [process.execPath, "--no-env-file", import.meta.path];
  if (options.startedAt !== undefined) argv.push(String(options.startedAt));
  const child = Bun.spawn(argv, {
    cwd: root,
    env: {
      HOST: "127.0.0.1",
      PORT: options.port || "0",
      ROOMS_DIR: data.roomsDir,
      LOGS_DIR: data.logsDir,
      EXTENSIONS_DIR: data.extensionsDir,
      MAPS_DIR: join(root, "packages", "core", "maps"),
      DECISION_TIMEOUT_MS: "0",
      RETENTION_WINDOW_MS: "0",
      ...(options.botStepMs === undefined ? {} : { E2E_BOT_STEP_MS: String(options.botStepMs) }),
      ...(options.logTtlDays === undefined ? {} : { LOG_TTL_DAYS: String(options.logTtlDays) }),
      ...(options.reactionMs === undefined ? {} : { E2E_REACTION_MS: String(options.reactionMs) }),
    },
    stdout: "ignore",
    stderr: "pipe",
    ipc(message: number) {
      next.resolve(message);
    },
  });
  const exited = Promise.all([child.exited, new Response(child.stderr).text()]);
  const earlyExit = exited.then(
    ([code, stderr]) => new Error(`测试服务提前退出(${code})\n${stderr}`),
  );
  let stopping = false;
  async function stop() {
    if (!stopping) {
      stopping = true;
      if (child.exitCode !== null || child.signalCode !== null) throw await earlyExit;
      child.kill();
    }
    return exited;
  }
  async function receive(description: string) {
    const timeout = Promise.withResolvers<void>();
    const timer = setTimeout(timeout.resolve, 4_000);
    try {
      const result = await Promise.race([next.promise, earlyExit, timeout.promise]);
      if (result instanceof Error) throw result;
      if (result !== undefined) return result;
      const [, stderr] = await stop();
      throw new Error(`等待测试服务${description}超时\n${stderr}`);
    } finally {
      clearTimeout(timer);
    }
  }
  function setTime(now: number) {
    if (options.startedAt === undefined) throw new Error("启动时未指定测试时钟");
    next = Promise.withResolvers<number>();
    child.send(now);
    return receive("拨钟确认");
  }
  const port = await receive("监听端口");
  return { port, child, stop, setTime };
}

/** 独立进程加载生产服务，使用临时端口和专用数据目录。 */
export function startProductionRoomServer(options: ServerOptions = {}) {
  return startSeededRoomServer(async () => undefined, options);
}

/** 首次启动前写入恢复场景，重启复用原目录与实际端口，让故障代理继续连接同一地址。 */
export async function startSeededRoomServer<T>(
  seed: (data: ServerData) => Promise<T>,
  options: ServerOptions = {},
) {
  const work = mkdtempSync(join(tmpdir(), "dafung-production-room-"));
  const cleanup = () => rmSync(work, { recursive: true });
  try {
    const data = {
      roomsDir: join(work, "rooms"),
      logsDir: join(work, "logs"),
      extensionsDir: join(work, "extensions"),
    };
    mkdirSync(data.extensionsDir);
    mkdirSync(data.logsDir);
    mkdirSync(data.roomsDir);
    const fixture = await seed(data);
    let server = await listen(data, options);
    const { port } = server;
    return {
      base: `http://127.0.0.1:${port}`,
      wsOrigin: `ws://127.0.0.1:${port}`,
      roomsDir: data.roomsDir,
      fixture,
      get exitCode() {
        return server.child.exitCode;
      },
      setTime(now: number) {
        return server.setTime(now);
      },
      async restart(startedAt = options.startedAt) {
        await server.stop();
        server = await listen(data, { ...options, startedAt, port: String(port) });
      },
      async close() {
        try {
          await server.stop();
        } finally {
          cleanup();
        }
      },
    };
  } catch (error) {
    cleanup();
    throw error;
  }
}
