// 双端共用固定提交与源码校验。构建目录各自独占，原生缓存和 dist 不交叉。
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

export async function withMobileBuildLock<T>(
  root: string,
  commit: string,
  work: () => Promise<T>,
): Promise<T> {
  const lock = `${root}.lock`;
  mkdirSync(dirname(root), { recursive: true });
  // mkdir 的独占创建保证两会话不会同时改缓存;残锁须核实原进程后人工清理。
  mkdirSync(lock);
  try {
    writeFileSync(
      join(lock, "owner.json"),
      JSON.stringify({ commit, pid: process.pid, startedAt: new Date().toISOString() }),
    );
    return await work();
  } finally {
    rmSync(lock, { recursive: true });
  }
}

function checked(argv: string[], cwd: string, stdin?: Uint8Array): Buffer {
  const p = Bun.spawnSync(argv, { cwd, stdin, stdout: "pipe", stderr: "pipe" });
  if (p.exitCode !== 0)
    throw new Error(`${argv.join(" ")} 失败:\n${p.stdout.toString()}${p.stderr.toString()}`);
  return p.stdout;
}

const DEPENDENCY_DIRS = [
  "node_modules",
  "apps/client/node_modules",
  "apps/server/node_modules",
  "packages/core/node_modules",
  "scripts/mcp/node_modules",
];

interface SourceFile {
  path: string;
  oid: string;
  mode: number;
}
const SOURCE_MARKER = ".dafung-apk-source.json";
const CLIENT_DIR = "apps/client";
const TAURI_DIR = `${CLIENT_DIR}/src-tauri`;

function sourceFiles(commit: string, repo: string): SourceFile[] {
  if (!/^[a-f0-9]{40}$/.test(commit)) throw new Error("构建源码必须是完整 commit");
  return checked(["git", "ls-tree", "-rz", commit], repo)
    .toString()
    .split("\0")
    .filter(Boolean)
    .map((row) => {
      const tab = row.indexOf("\t");
      const [mode, kind, oid] = row.slice(0, tab).split(" ");
      const file = row.slice(tab + 1);
      if (
        kind !== "blob" ||
        !["100644", "100755"].includes(mode!) ||
        !oid ||
        file.split("/").some((part) => part === "..") ||
        file.startsWith("/")
      )
        throw new Error(`不支持的源码条目:${row}`);
      return { path: file, oid, mode: Number.parseInt(mode!.slice(-3), 8) };
    });
}

export function assertMobileSource(commit: string, root: string, repo = process.cwd()): void {
  const files = sourceFiles(commit, repo);
  const expected = new Set(files.map((entry) => entry.path));
  // 已有缓存可能仍保留迁移前的原生生成件。按同一清单精确识别这两处生成路径。
  const nativeDirs = [TAURI_DIR, "src-tauri"];
  const generated = [
    ...DEPENDENCY_DIRS,
    "dist",
    "apps/client/dist",
    "apps/client/harmony/dist",
    "apps/client/harmony/target",
    "apps/client/harmony/gen",
    "tmp",
    ...nativeDirs.flatMap((dir) => [
      `${dir}/target`,
      `${dir}/gen/android/.gradle`,
      `${dir}/gen/android/.kotlin`,
      `${dir}/gen/android/build`,
      `${dir}/gen/android/buildSrc/build`,
      `${dir}/gen/android/buildSrc/.gradle`,
      `${dir}/gen/android/buildSrc/.kotlin`,
      `${dir}/gen/android/app/build`,
      `${dir}/gen/android/app/src/main/jniLibs`,
      `${dir}/gen/schemas`,
    ]),
  ];
  // Tauri/Cargo 生成件保留以复用原生缓存;精确列出源码目录中的生成文件。
  const androidGenerated = [
    "local.properties",
    "tauri.settings.gradle",
    "app/proguard-tauri.pro",
    "app/tauri.build.gradle.kts",
    "app/tauri.properties",
    "app/src/main/assets/tauri.conf.json",
    ...[
      "Ipc.kt",
      "Logger.kt",
      "PermissionHelper.kt",
      "proguard-wry.pro",
      "Rust.kt",
      "RustWebChromeClient.kt",
      "RustWebView.kt",
      "RustWebViewClient.kt",
      "TauriActivity.kt",
      "WryActivity.kt",
    ].map((file) => `app/src/main/java/com/dafung/web/generated/${file}`),
  ];
  const generatedFiles = new Set(
    nativeDirs.flatMap((dir) => androidGenerated.map((file) => `${dir}/gen/android/${file}`)),
  );
  const unexpected: string[] = [];
  const visit = (relative: string) => {
    for (const entry of readdirSync(join(root, relative), { withFileTypes: true })) {
      const file = relative ? `${relative}/${entry.name}` : entry.name;
      if (generated.includes(file) || file === SOURCE_MARKER || generatedFiles.has(file)) continue;
      if (entry.isDirectory()) visit(file);
      else if (!entry.isFile() || !expected.has(file)) unexpected.push(file);
    }
  };
  visit("");
  if (unexpected.length) throw new Error(`构建缓存含非提交输入:\n${unexpected.join("\n")}`);
  for (const entry of files) {
    if ((statSync(join(root, entry.path)).mode & 0o777) !== entry.mode)
      throw new Error(`构建源码权限偏离 ${commit}:${entry.path}`);
    const bytes = readFileSync(join(root, entry.path));
    const oid = createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
    if (oid !== entry.oid) throw new Error(`构建源码偏离 ${commit}:${entry.path}`);
  }
}

export function syncMobileSource(commit: string, root: string, repo = process.cwd()): void {
  if (existsSync(join(root, ".git")) || existsSync(join(root, ".jj")))
    throw new Error("构建缓存目录必须独占,不能是 git/jj 工作区");
  mkdirSync(root, { recursive: true });
  const marker = join(root, SOURCE_MARKER);
  const entries = sourceFiles(commit, repo);
  if (existsSync(marker)) {
    const old = JSON.parse(readFileSync(marker, "utf8")) as { commit: string };
    const next = new Set(entries.map((entry) => entry.path));
    for (const entry of sourceFiles(old.commit, repo)) {
      if (!next.has(entry.path)) {
        const file = join(root, entry.path);
        rmSync(file);
        let parent = dirname(file);
        while (parent !== root && readdirSync(parent).length === 0) {
          rmdirSync(parent);
          parent = dirname(parent);
        }
      }
    }
  } else if (readdirSync(root).length) throw new Error("首次构建必须使用空的独占缓存目录");
  // 只覆盖内容有变的文件,保留未变源文件 mtime,让 Cargo/Gradle 真正复用缓存。
  const blobs = checked(
    ["git", "cat-file", "--batch"],
    repo,
    Buffer.from(entries.map((entry) => entry.oid).join("\n") + "\n"),
  );
  let offset = 0;
  for (const entry of entries) {
    const end = blobs.indexOf(10, offset);
    const [oid, kind, sizeText] = blobs.subarray(offset, end).toString().split(" ");
    const size = Number(sizeText);
    if (oid !== entry.oid || kind !== "blob" || !Number.isInteger(size))
      throw new Error(`git blob 响应异常:${entry.path}`);
    const bytes = blobs.subarray(end + 1, end + 1 + size);
    const file = join(root, entry.path);
    if (!existsSync(file) || !readFileSync(file).equals(bytes)) {
      // Bun 按工作区安装会留下旧依赖。切换锁文件时只重建 JS 依赖，保留原生编译缓存。
      if (entry.path === "bun.lock") {
        for (const dir of DEPENDENCY_DIRS)
          rmSync(join(root, dir), { recursive: true, force: true });
      }
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, bytes);
    }
    if ((statSync(file).mode & 0o777) !== entry.mode) chmodSync(file, entry.mode);
    offset = end + size + 2;
  }
  assertMobileSource(commit, root, repo);
  writeFileSync(marker, JSON.stringify({ commit }));
}

export function prepareMobileSource(commit: string, root: string, bun: string): void {
  syncMobileSource(commit, root);
  const install = Bun.spawnSync(
    [
      bun,
      "install",
      "--frozen-lockfile",
      "--filter",
      "@dafung/client",
      "--filter",
      "@dafung/server",
    ],
    { cwd: root, stdout: "inherit", stderr: "inherit" },
  );
  if (!install.success) throw new Error(`移动端构建依赖安装失败 ${root}`);
}
