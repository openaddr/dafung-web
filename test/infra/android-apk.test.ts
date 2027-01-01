// 守发布缓存的源码身份与独占性;不拉起原生构建,成本为本地 git 临时仓库。
import { afterEach, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  assertMobileSource,
  syncMobileSource,
  withMobileBuildLock,
} from "../../scripts/mobile-source";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true });
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "dafung-apk-"));
  roots.push(root);
  const repo = join(root, "repo");
  const cache = join(root, "cache");
  mkdirSync(repo);
  const git = (...args: string[]) => {
    const result = Bun.spawnSync(["git", ...args], { cwd: repo });
    if (result.exitCode !== 0) throw new Error(result.stderr.toString());
    return result.stdout.toString().trim();
  };
  git("init", "--quiet");
  const commit = () => {
    git("add", "-A");
    git(
      "-c",
      "user.name=APK test",
      "-c",
      "user.email=apk@example.com",
      "commit",
      "--quiet",
      "-m",
      "snapshot",
    );
    return git("rev-parse", "HEAD");
  };
  return { root, repo, cache, commit };
}

test("切换固定源码清掉退役文件,保留未变文件时间和构建缓存;内容漂移直接拒绝", () => {
  const f = fixture();
  writeFileSync(join(f.repo, "bun.lock"), "first");
  writeFileSync(join(f.repo, "kept.ts"), "export const kept = 1;\n");
  writeFileSync(join(f.repo, "retired.ts"), "old\n");
  const first = f.commit();
  syncMobileSource(first, f.cache, f.repo);
  utimesSync(join(f.cache, "kept.ts"), 1000, 1000);
  mkdirSync(join(f.cache, "apps/client/src-tauri/target"), { recursive: true });
  writeFileSync(join(f.cache, "apps/client/src-tauri/target/artifact"), "compiled");
  const deps = ["node_modules", "apps/client/node_modules"];
  for (const dir of deps) mkdirSync(join(f.cache, dir), { recursive: true });
  syncMobileSource(first, f.cache, f.repo);
  for (const dir of deps) expect(existsSync(join(f.cache, dir))).toBe(true);
  writeFileSync(join(f.repo, "bun.lock"), "next");
  rmSync(join(f.repo, "retired.ts"));
  writeFileSync(join(f.repo, "added.ts"), "new\n");
  const next = f.commit();
  syncMobileSource(next, f.cache, f.repo);
  for (const dir of deps) expect(existsSync(join(f.cache, dir))).toBe(false);
  expect(existsSync(join(f.cache, "retired.ts"))).toBe(false);
  expect(readFileSync(join(f.cache, "added.ts"), "utf8")).toBe("new\n");
  expect(statSync(join(f.cache, "kept.ts")).mtimeMs).toBe(1000000);
  expect(readFileSync(join(f.cache, "apps/client/src-tauri/target/artifact"), "utf8")).toBe(
    "compiled",
  );
  assertMobileSource(next, f.cache, f.repo);
  writeFileSync(join(f.cache, "kept.ts"), "wrong source\n");
  expect(() => assertMobileSource(next, f.cache, f.repo)).toThrow("构建源码偏离");
});

test("同一构建缓存独占锁,失败也释放,拒绝者不能删除持有者的锁", async () => {
  const f = fixture();
  await withMobileBuildLock(f.cache, "first", async () => {
    await expect(withMobileBuildLock(f.cache, "second", async () => {})).rejects.toThrow();
    expect(JSON.parse(readFileSync(`${f.cache}.lock/owner.json`, "utf8")).commit).toBe("first");
  });
  await expect(
    withMobileBuildLock(f.cache, "third", async () => {
      throw new Error("build failed");
    }),
  ).rejects.toThrow("build failed");
  expect(existsSync(`${f.cache}.lock`)).toBe(false);
});

test("移动端缓存允许客户端生成件，拒绝旧目录生成件和未提交的环境、public 文件", () => {
  const f = fixture();
  mkdirSync(join(f.repo, "public"));
  writeFileSync(join(f.repo, "public/known.txt"), "known");
  const commit = f.commit();
  syncMobileSource(commit, f.cache, f.repo);
  const generated = [
    "dist/index.html",
    "src-tauri/target/artifact",
    "src-tauri/gen/android/local.properties",
  ];
  const writeCache = (name: string) => {
    const file = join(f.cache, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, "generated");
    return file;
  };
  for (const name of generated) writeCache(`apps/client/${name}`);
  assertMobileSource(commit, f.cache, f.repo);
  for (const name of [".env.production", "public/untracked.txt", ...generated]) {
    const file = writeCache(name);
    expect(() => assertMobileSource(commit, f.cache, f.repo)).toThrow("非提交输入");
    rmSync(file);
  }
});

test("缓存源码可以从目录改为文件,再从文件改为目录", () => {
  const f = fixture();
  mkdirSync(join(f.repo, "shape"));
  writeFileSync(join(f.repo, "shape/child.txt"), "child");
  syncMobileSource(f.commit(), f.cache, f.repo);
  rmSync(join(f.repo, "shape"), { recursive: true });
  writeFileSync(join(f.repo, "shape"), "file");
  syncMobileSource(f.commit(), f.cache, f.repo);
  expect(readFileSync(join(f.cache, "shape"), "utf8")).toBe("file");
  rmSync(join(f.repo, "shape"));
  mkdirSync(join(f.repo, "shape"));
  writeFileSync(join(f.repo, "shape/new.txt"), "new child");
  syncMobileSource(f.commit(), f.cache, f.repo);
  expect(readFileSync(join(f.cache, "shape/new.txt"), "utf8")).toBe("new child");
});

test("固定源码中的 Gradle 启动脚本同步后可直接在 Linux 执行", () => {
  const f = fixture();
  const wrapper = join(f.repo, "gradlew");
  writeFileSync(wrapper, "#!/bin/sh\nprintf 'gradle-ready'\n");
  chmodSync(wrapper, 0o755);
  syncMobileSource(f.commit(), f.cache, f.repo);
  const result = Bun.spawnSync([join(f.cache, "gradlew")], { cwd: f.cache });
  expect(result.exitCode).toBe(0);
  expect(result.stdout.toString()).toBe("gradle-ready");
});
