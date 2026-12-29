import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { inspect, parseArgs, stripVTControlCharacters } from "node:util";
import { LobbyApi } from "@dafung/core/protocol/lobby-api";
import { publicServerBase } from "../apps/client/src/app/net/server-address.json";
import { buildServer } from "./build-server";
import { createCommandLog } from "./command-log";
import { RELEASE_TAG, releaseBunVersion } from "./server-release-archive";

const SSH_HOST = "dafung-vps";
const PORT = "9981";
const USAGE = `用法: bun run deploy [--dry-run]\nSSH 目标: ${SSH_HOST}（配置见部署手册）`;
const SSH = [
  "ssh",
  "-T",
  "-o",
  "BatchMode=yes",
  "-o",
  "PreferredAuthentications=publickey",
  "-o",
  "StrictHostKeyChecking=yes",
  "-o",
  "ConnectTimeout=10",
  "-o",
  "ServerAliveInterval=10",
  SSH_HOST,
];

const REMOTE_DEPLOY = `
set -eu
mode=$1 tag=$2 bun_version=$3 port=$4
if [ "$(id -u)" != 0 ]; then
  echo "VPS 部署需要 root" >&2
  exit 1
fi
bun=/opt/dafung/runtimes/$bun_version/bun
if [ ! -x "$bun" ]; then
  bun=$(command -v bun) || { echo "VPS 缺少 Bun $bun_version" >&2; exit 1; }
fi
actual=$("$bun" --version)
if [ "$actual" != "$bun_version" ]; then
  echo "VPS 需要 Bun $bun_version，当前为 $actual" >&2
  exit 1
fi
printf '目标 %s，计划监听 127.0.0.1:%s，Bun %s\\n' "$tag" "$port" "$actual"
if [ -L /opt/dafung/current ]; then
  printf '当前版本目录 %s\\n' "$(readlink -f /opt/dafung/current/release)"
fi
if [ "$mode" = check ]; then exit 0; fi
sha256=$5
archive=dafung-server-$tag.tar.gz
apk=$tag-aarch64.apk
stage=$(mktemp -d /tmp/dafung-deploy.XXXXXX)
trap 'rm -f -- "$stage/deploy-server.js" "$stage/$archive" "$stage/$apk"; rmdir -- "$stage"' EXIT
tar -xzf - --no-same-owner --no-same-permissions -C "$stage"
if [ "$mode" = release ]; then
  "$bun" "$stage/deploy-server.js" stage-apk --tag "$tag" --apk "$stage/$apk" --sha256 "$6"
  set -- --reuse-active
else
  set --
fi
"$bun" "$stage/deploy-server.js" install --tag "$tag" --archive "$stage/$archive" --sha256 "$sha256" --port "$port" "$@"
`;

type Execute = (args: string[], options?: { cwd?: string; input?: Buffer }) => Buffer;
type ReleaseFile = { path: string; sha256: string };
interface ServerDelivery {
  archive: ReleaseFile;
  apk: ReleaseFile;
  installer: ReleaseFile;
}

type DeployTarget =
  | { kind: "source"; dryRun: boolean }
  | ({ kind: "release"; tag: string } & ServerDelivery);

/** 正式发版与手动部署使用同一入口，依赖从各自的构建目录解析。 */
export function buildVpsInstaller(bun: string, root: string, output: string): void {
  const result = Bun.spawnSync(
    [bun, "build", "scripts/deploy-server.ts", "--target=bun", "--outfile", output],
    { cwd: root },
  );
  if (result.exitCode !== 0) throw new Error(`构建 VPS 安装器失败\n${result.stderr.toString()}`);
}

export interface PublicServerVerification {
  serverBase: string;
  version: string;
  downloadUrl: string;
  checkedAt: string;
}

class CommandFailure extends Error {
  constructor(
    message: string,
    readonly stdout: Buffer,
    readonly stderr: Buffer,
  ) {
    super(message);
  }
}

const run: Execute = (args, options) => {
  const child = Bun.spawnSync(args, { cwd: options?.cwd, stdin: options?.input ?? "ignore" });
  if (child.exitCode !== 0) {
    throw new CommandFailure(`${args[0]} 退出 ${child.exitCode}`, child.stdout, child.stderr);
  }
  return child.stdout;
};

function sshCommand(args: string[]): string[] {
  // OpenSSH 把远端命令交给 shell，逐个引用参数以保留脚本和参数边界。
  const command = ["sh", "-c", REMOTE_DEPLOY, "deploy-vps", ...args]
    .map((arg) => `'${arg.replaceAll("'", "'\\''")}'`)
    .join(" ");
  return [...SSH, command];
}

async function deployTarget(target: DeployTarget, execute: Execute): Promise<string> {
  const stage = mkdtempSync(join(tmpdir(), "dafung-vps-deploy-"));
  let phase = target.kind === "source" ? "构建服务端包" : "核对本地发布包";
  try {
    const archive =
      target.kind === "source" ? await buildServer(stage) : resolve(target.archive.path);
    phase = "核对本地发布包";
    const filename = basename(archive);
    const manifest = JSON.parse(execute(["tar", "-xOzf", archive, "./release.json"]).toString());
    const tag = `v${manifest.version}`;
    if (!RELEASE_TAG.test(tag) || filename !== `dafung-server-${tag}.tar.gz`) {
      throw new Error(`本地服务端归档与发版号不一致:${filename}`);
    }
    const bunVersion = releaseBunVersion(manifest, tag);
    const sha256 = createHash("sha256").update(readFileSync(archive)).digest("hex");
    if (target.kind === "release" && (tag !== target.tag || sha256 !== target.archive.sha256)) {
      throw new Error(`服务端归档与发版回执不符:${archive}`);
    }
    const prepared = `${target.kind === "source" ? "本地已构建" : "已核对发布包"} ${filename}\nSHA-256 ${sha256}`;
    const remote = [tag, bunVersion, PORT];
    if (target.kind === "source" && target.dryRun) {
      phase = `SSH 预检 ${SSH_HOST}`;
      const checked = execute(sshCommand(["check", ...remote]))
        .toString()
        .trim();
      return `${prepared}\n预检通过\n${checked}`;
    }

    const installer = join(dirname(archive), "deploy-server.js");
    if (target.kind === "source") {
      phase = "构建 VPS 安装器";
      buildVpsInstaller(process.execPath, resolve(import.meta.dir, ".."), installer);
    } else if (
      installer !== target.installer.path ||
      createHash("sha256").update(readFileSync(installer)).digest("hex") !== target.installer.sha256
    ) {
      throw new Error(`VPS 安装器与发版回执不符:${installer}`);
    }
    phase = "准备上传文件";
    const files = ["-C", dirname(archive), "deploy-server.js", filename];
    const digests = [sha256];
    if (target.kind === "release") {
      const apk = resolve(target.apk.path);
      if (
        basename(apk) !== `${tag}-aarch64.apk` ||
        createHash("sha256").update(readFileSync(apk)).digest("hex") !== target.apk.sha256
      ) {
        throw new Error(`APK 与发版回执不符:${apk}`);
      }
      files.push("-C", dirname(apk), basename(apk));
      digests.push(target.apk.sha256);
    }
    const bundle = execute(["tar", "-czf", "-", ...files], { cwd: stage });
    phase = `上传并安装 ${SSH_HOST}`;
    const mode = target.kind === "release" ? "release" : "install";
    const deployed = execute(sshCommand([mode, ...remote, ...digests]), { input: bundle })
      .toString()
      .trim();
    return `${prepared}\n${deployed}`;
  } catch (error) {
    const log = createCommandLog();
    const message = error instanceof Error ? error.message : String(error);
    const command = error instanceof CommandFailure ? error : null;
    writeFileSync(log.stdout, command ? command.stdout : "");
    writeFileSync(log.stderr, command ? command.stderr : inspect(error, { depth: 6 }));
    const firstLine = (value: string) =>
      stripVTControlCharacters(value).trimStart().split(/\r?\n/, 1)[0]!.slice(0, 360);
    const detail = command && firstLine(command.stderr.toString());
    const status = firstLine(message);
    throw new Error(
      `[deploy] 失败 · ${phase} · ${detail ? `${detail}（${status}）` : status} · 完整日志 ${log.dir}`,
      { cause: error },
    );
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

export async function deployVps(args: string[], execute: Execute = run): Promise<string> {
  const { values } = parseArgs({
    args,
    options: { "dry-run": { type: "boolean" }, help: { type: "boolean" } },
  });
  if (values.help) return USAGE;
  return deployTarget({ kind: "source", dryRun: values["dry-run"] === true }, execute);
}

export function deployReleaseServer(
  tag: string,
  delivery: ServerDelivery,
  execute: Execute = run,
): Promise<string> {
  return deployTarget({ kind: "release", tag, ...delivery }, execute);
}

export async function verifyPublicRelease(
  version: string,
  apkSize: number,
  fetchPublic: (url: string, init: RequestInit) => Promise<Response> = fetch,
): Promise<PublicServerVerification> {
  const downloadUrl = new URL("/download", publicServerBase).href;
  const headers = { "cache-control": "no-cache" };
  const api = new LobbyApi(
    () => publicServerBase,
    (url, init) => fetchPublic(url, { ...init, redirect: "error", headers }),
    version,
  );
  try {
    await api.checkVersion(AbortSignal.timeout(5_000));
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`公共服务器 ${publicServerBase} 版本核验失败：${reason}`, { cause: error });
  }
  const response = await fetchPublic(downloadUrl, {
    method: "HEAD",
    redirect: "error",
    signal: AbortSignal.timeout(5_000),
    headers,
  });
  const filename = `v${version}-aarch64.apk`;
  if (
    response.status !== 200 ||
    response.headers.get("content-disposition") !== `attachment; filename="${filename}"` ||
    response.headers.get("content-type") !== "application/vnd.android.package-archive" ||
    response.headers.get("content-length") !== String(apkSize)
  ) {
    throw new Error(
      `公共下载 ${downloadUrl} 未提供 ${filename}（${apkSize} 字节，HTTP ${response.status}）`,
    );
  }
  return {
    serverBase: publicServerBase,
    version,
    downloadUrl,
    checkedAt: new Date().toISOString(),
  };
}

if (import.meta.main) {
  try {
    console.log(await deployVps(process.argv.slice(2)));
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
