// PR 检查回执绑定检查输入，成功且输入固定后才落盘。
import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { checkReadsFile, type Check } from "./pr-merge-checks";

const RECEIPTS = "tmp/pr-merge-receipts";
const FORMAT = 1;

function sha256(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

function trackedFiles(gitDir: string, target: string) {
  const tree = Bun.spawnSync(["git", "--git-dir", gitDir, "ls-tree", "-rz", "--full-tree", target]);
  if (tree.exitCode !== 0) throw new Error("读取检查输入失败：" + tree.stderr.toString());
  return tree.stdout
    .toString()
    .split("\0")
    .filter(Boolean)
    .map((entry) => {
      const tab = entry.indexOf("\t");
      const [mode, type, object] = entry.slice(0, tab).split(" ");
      if (tab < 0 || !mode || !type || !object) throw new Error("无法识别检查输入的 Git 树记录");
      return { file: entry.slice(tab + 1), mode, type, object };
    });
}

function fileStamp(file: string) {
  if (!existsSync(file)) return null;
  const stat = statSync(file);
  return [stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs];
}

type DependencyCache = Map<string, { stamp: string; digest: string }>;

function installedDependencies(cache: DependencyCache) {
  // 跨调用按内容复用。单次调用内只重读元数据变化的文件，避免每项检查都读取整个依赖树。
  const hash = createHash("sha256");
  const entries = new Bun.Glob("node_modules/**/*").scanSync({
    dot: true,
    onlyFiles: false,
    followSymlinks: false,
  });
  for (const file of [...entries].sort()) {
    if (/^node_modules\/\.vite(?:-temp)?(?:\/|$)/.test(file)) continue;
    const stat = lstatSync(file);
    hash.update(JSON.stringify([file, stat.mode]));
    // 工作区软链指向的源码由 Git 树覆盖。
    if (stat.isSymbolicLink()) {
      hash.update(sha256(readlinkSync(file)));
    } else if (stat.isFile()) {
      const stamp = JSON.stringify([stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs]);
      let entry = cache.get(file);
      if (!entry || entry.stamp !== stamp) {
        entry = { stamp, digest: sha256(readFileSync(file)) };
        cache.set(file, entry);
      }
      hash.update(entry.digest);
    }
  }
  return hash.digest("hex");
}

function localInputs(cache: DependencyCache): string {
  const dotenv = readdirSync(".")
    .filter((file) => /^\.env(?:\.|$)/.test(file))
    .sort()
    .map((file) => [file, sha256(readFileSync(file))]);
  return JSON.stringify([
    process.platform,
    process.arch,
    process.versions.bun,
    fileStamp(process.execPath),
    installedDependencies(cache),
    dotenv,
  ]);
}

export function runPrChecks(
  checks: Check[],
  base: string,
  target: string,
  gitDir: string,
  assertUnchanged: () => void,
): void {
  const files = trackedFiles(gitDir, target);
  const dependencies: DependencyCache = new Map();
  const local = localInputs(dependencies);
  const verifyInputs = () => {
    assertUnchanged();
    if (localInputs(dependencies) !== local)
      throw new Error("检查期间本地依赖或环境文件变化，重新运行");
  };
  for (const check of checks) {
    verifyInputs();
    const env = { ...process.env, ...check.env };
    // 每条命令的 Codex 调用号和 WSL 套接字路径都会变，检查仍继承原值。
    const envInputs = Object.entries(env)
      .filter(([name]) => name !== "CODEX_TOOL_CALL_ID")
      .sort()
      .map(([name, value]) => [name, name === "WSL_INTEROP" ? Boolean(value) : value]);
    const key = sha256(
      JSON.stringify([
        FORMAT,
        base,
        process.cwd(),
        local,
        check.name,
        check.command,
        envInputs,
        files.map(({ file, mode, type, object }) => [
          file,
          mode,
          type,
          checkReadsFile(check, file) ? object : null,
        ]),
      ]),
    );
    // 构建入口还要核对 dist 实际存在且内容匹配，由它自己的产物回执决定能否复用。
    const receipt = check.name === "build:bundle" ? undefined : join(RECEIPTS, key + ".json");
    if (receipt && existsSync(receipt)) {
      const previous = JSON.parse(readFileSync(receipt, "utf8")) as {
        key: string;
        completedAt: string;
      };
      if (previous.key !== key || !Number.isFinite(Date.parse(previous.completedAt))) {
        throw new Error("检查回执无效：" + receipt);
      }
      console.log("[pr-merge] 复用 " + check.name + " · 通过于 " + previous.completedAt);
      continue;
    }
    console.log("[pr-merge] 检查 " + check.name + "…");
    const result = Bun.spawnSync(
      [process.execPath, join(import.meta.dir, "command-log.ts"), "--", ...check.command],
      { stdout: "inherit", stderr: "inherit", env },
    );
    if (result.exitCode !== 0) {
      console.error("[pr-merge] " + check.name + " 失败，重跑原命令可继续检查。");
      process.exit(result.exitCode || 1);
    }
    verifyInputs();
    if (receipt) {
      mkdirSync(RECEIPTS, { recursive: true });
      const pending = receipt + "." + randomUUID() + ".tmp";
      writeFileSync(
        pending,
        JSON.stringify({ key, completedAt: new Date().toISOString() }) + "\n",
        {
          flag: "wx",
        },
      );
      renameSync(pending, receipt);
    }
  }
}
