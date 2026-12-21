// 同源开发服。Bun 为源码提供热更新，play 直接读最近一次构建。
import { networkInterfaces } from "node:os";
import { resolve } from "node:path";
import { staticFile } from "./client-preview";
import { CLIENT_DIR } from "./dist-freshness";
import { readPackagedMaps } from "./packaged-maps";

const preview = process.argv.includes("--preview");
const port = preview ? Number(process.env.PORT ?? 3000) : 5173;
const enginePort = preview
  ? (process.env.PLAY_ENGINE_PORT ?? "3002")
  : (process.env.PORT ?? "3001");
const engine = new URL(process.env.DEV_ENGINE_URL ?? `http://127.0.0.1:${enginePort}`);
const dir = resolve(CLIENT_DIR, preview ? "dist" : "public");
const maps = resolve("packages/core/maps");

async function healthy(origin: string) {
  try {
    const health = await fetch(new URL("/health", origin), { signal: AbortSignal.timeout(1000) });
    await health.body?.cancel();
    return health.ok;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ECONNREFUSED") return false;
    throw error;
  }
}

if (preview) {
  await Bun.$`bun run build:client`;
  const url = `http://127.0.0.1:${port}`;
  if (await healthy(url)) {
    const index = await fetch(url);
    if (!index.ok || !index.headers.get("content-type")?.startsWith("text/html"))
      throw new Error(`${port} 已被联机服务占用，请另选 PORT`);
    console.log(`[play] ${url} 已启动，刷新即可加载新快照`);
    process.exit(0);
  }
}

const local = process.env.DEV_ENGINE_URL === undefined;
await using child = local
  ? Bun.spawn([process.execPath, "apps/server/src/server.ts"], {
      stdout: "inherit",
      stderr: "inherit",
      env: {
        ...process.env,
        HOST: "127.0.0.1",
        PORT: enginePort,
        ROOMS_DIR: process.env.ROOMS_DIR ?? (preview ? "./tmp/play-rooms" : "./tmp/dev-rooms"),
        LOGS_DIR: process.env.LOGS_DIR ?? (preview ? "./tmp/play-logs" : "./tmp/dev-logs"),
      },
    })
  : null;
const deadline = Date.now() + 15000;
while (!(await healthy(engine.origin))) {
  if (child?.exitCode != null || Date.now() > deadline)
    throw new Error(`引擎未就绪 ${engine.origin}`);
  await Bun.sleep(100);
}

const index = preview ? null : (await import("../apps/client/public/index.html")).default;
const server = Bun.serve<WebSocket>({
  port,
  hostname: "0.0.0.0",
  development: preview ? false : { hmr: true, console: false },
  routes: index ? { "/": index, "/index.html": index } : {},
  fetch(req, server) {
    const { pathname, search } = new URL(req.url);
    if (!preview && pathname.startsWith("/maps/")) {
      const file = pathname.slice("/maps/".length);
      if (!readPackagedMaps(maps).files.has(file))
        return new Response("Not found", { status: 404 });
      return staticFile(maps, "/" + file);
    }
    if (!/^\/(room|health|help|ws)(\/|$)/.test(pathname)) return staticFile(dir, pathname);
    const target = new URL(pathname + search, engine);
    if (pathname !== "/ws" || req.headers.get("upgrade")?.toLowerCase() !== "websocket") {
      const request = new Request(target, req);
      request.headers.delete("host");
      return fetch(request);
    }
    // 引擎确认入座后才接受本地连接，确保首个快照和首条命令都不会丢失。
    target.protocol = target.protocol === "https:" ? "wss:" : "ws:";
    const upstream = new WebSocket(target);
    return new Promise<Response | undefined>((done) => {
      upstream.onerror = () => done(new Response("引擎连接失败", { status: 502 }));
      upstream.onopen = () => {
        if (server.upgrade(req, { data: upstream })) return done(undefined);
        upstream.close();
        done(new Response("升级失败", { status: 400 }));
      };
    });
  },
  websocket: {
    open(ws) {
      ws.data.binaryType = "arraybuffer";
      ws.data.onmessage = (event) => ws.send(event.data);
      ws.data.onclose = () => ws.close();
      ws.data.onerror = () => ws.close(1011, "引擎连接失败");
    },
    message(ws, message) {
      ws.data.send(message);
    },
    close(ws) {
      ws.data.close();
    },
  },
});
console.log(`[dev] http://localhost:${server.port} → ${engine.origin}`);
if (preview) {
  for (const info of Object.values(networkInterfaces()).flat()) {
    if (info && !info.internal && info.family === "IPv4")
      console.log(`[play] 局域网 → http://${info.address}:${port} (安卓设备)`);
  }
}
const stop = () => {
  void server.stop(true);
  child?.kill();
};
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
if (child) {
  const code = await child.exited;
  await server.stop(true);
  if (!child.killed) throw new Error(`引擎提前退出 ${code}`);
}
