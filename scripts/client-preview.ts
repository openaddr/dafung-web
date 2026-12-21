import { existsSync, realpathSync, statSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import { CLIENT_DIR, distFreshness } from "./dist-freshness";

// 每次请求重新读文件，play 复用端口时也能加载刚重建的资源。禁止访问隐藏文件或越出目录。
export function staticFile(dir: string, pathname: string) {
  const file = decodeURIComponent(pathname === "/" ? "/index.html" : pathname);
  if (!file.includes("\\") && !file.includes("\0") && !file.includes("/.")) {
    const path = join(dir, file);
    if (
      statSync(path, { throwIfNoEntry: false })?.isFile() &&
      realpathSync(path).startsWith(dir + sep)
    ) {
      return new Response(Bun.file(path), { headers: { "Cache-Control": "no-cache" } });
    }
  }
  return new Response("Not found", { status: 404 });
}

export function previewClient(root: string, port: number, hostname = "127.0.0.1") {
  const client = resolve(root, CLIENT_DIR);
  const dist = realpathSync(join(existsSync(join(client, "package.json")) ? client : root, "dist"));
  if (!statSync(join(dist, "index.html")).isFile()) throw new Error(`缺少 ${dist}/index.html`);
  return Bun.serve({
    hostname,
    port,
    development: false,
    fetch: (req) => staticFile(dist, new URL(req.url).pathname),
  });
}

export function previewCurrent(port: number) {
  const fresh = distFreshness();
  if (!fresh.fresh) {
    console.log(`[probe] ${fresh.reason}，构建当前客户端`);
    const build = Bun.spawnSync([process.execPath, "run", "build"], {
      stdout: "inherit",
      stderr: "inherit",
    });
    if (!build.success) throw new Error(`构建失败 ${build.exitCode}`);
  }
  return previewClient(process.cwd(), port);
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      port: { type: "string", default: "4173" },
      host: { type: "string", default: "0.0.0.0" },
    },
  });
  const server = previewClient(process.cwd(), Number(values.port), values.host);
  console.log(`[preview] ${server.url}`);
}
