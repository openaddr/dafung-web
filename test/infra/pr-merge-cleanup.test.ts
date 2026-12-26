import { afterEach, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { checksFor } from "../../scripts/pr-merge-checks";

test("清理脚本单改或与测试同改时追加一次清理慢例，其他合入与发版脚本不追加", () => {
  const script = "scripts/pr-merge-cleanup.ts";
  const cleanup = "test/infra/pr-merge-cleanup.test.ts";
  const merge = ["test/infra/pr-merge.test.ts", "test/infra/pr-release.test.ts"];
  const slowFiles = (...paths: string[]) =>
    checksFor("base", "target", paths, () => "", true)
      .flatMap(({ command }) => command)
      .filter((arg) => arg.startsWith("test/"))
      .sort();
  expect(slowFiles(script)).toEqual([cleanup, ...merge]);
  expect(slowFiles(script, cleanup)).toEqual([cleanup, ...merge]);
  expect(slowFiles("scripts/pr-merge.ts", "scripts/release.ts")).toEqual(merge);
});

function testDock(name: string, run: () => void) {
  test.skipIf(!process.env.DAFUNG_SLOW)(name, run, 30_000);
}

const tmp = resolve(import.meta.dir, "../../tmp");
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true });
});

function jj(cwd: string, ...args: string[]) {
  return execFileSync("jj", args, { cwd, encoding: "utf8", stdio: "pipe" }).trim();
}

function rev(cwd: string, revision = "@") {
  return jj(cwd, "log", "-r", revision, "--no-graph", "-T", "commit_id");
}

function fixture() {
  mkdirSync(tmp, { recursive: true });
  const dir = mkdtempSync(join(tmp, "dock-"));
  dirs.push(dir);
  const main = join(dir, "main root ");
  const work = join(dir, "work");
  mkdirSync(main);
  jj(main, "git", "init", "--colocate");
  writeFileSync(join(main, "file"), "交付内容");
  jj(main, "describe", "-m", "旧提交");
  const old = rev(main);
  jj(main, "describe", "-m", "新提交");
  const master = rev(main);
  jj(main, "bookmark", "set", "master");
  jj(main, "git", "remote", "add", "origin", main);
  jj(main, "new", old);
  jj(main, "workspace", "add", "--revision", old, work);
  // 子进程只读取本地仓作为 origin，禁止向外推送。
  writeFileSync(
    join(dir, "jj"),
    `#!/bin/sh
case "$*" in
  "git push "*) exit 0;;
  "new "*) if [ "$DOCK_FAIL" = "changed" ]; then
    case "$PWD" in
      */work) echo "在途修改" > file;;
      *) "${Bun.which("jj")}" describe -m "在途任务";;
    esac
  fi;;
  "workspace root "*) if [ "$DOCK_FAIL" = "path" ]; then exit 0; fi;;
  "log -r @ "*) if [ "$DOCK_FAIL" = "status" ]; then echo "invalid"; exit 0; fi;;
  "$DOCK_FAIL "*) echo "探测故障 $DOCK_FAIL" >&2; exit 1;;
esac
exec "${Bun.which("jj")}" "$@"
`,
    { mode: 0o755 },
  );
  function cleanup({ cwd = work, target = master, fail = "" } = {}) {
    jj(cwd, "bookmark", "set", "topic", "-r", target);
    const script = resolve(import.meta.dir, "../../scripts/pr-merge-cleanup.ts");
    const run = `import { cleanupMerged } from ${JSON.stringify(script)};
      cleanupMerged("exact:topic", "${rev(cwd, target)}", false);`;
    const result = Bun.spawnSync([process.execPath, "-e", run], {
      cwd,
      env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, DOCK_FAIL: fail },
    });
    expect(result.exitCode, result.stderr.toString()).toBe(fail ? 1 : 0);
    return result.stderr.toString();
  }
  return { main, work, master, cleanup };
}

testDock("主树和交付区空但有描述时保留在途工作", () => {
  const { main, work, cleanup } = fixture();
  for (const cwd of [main, work]) jj(cwd, "new", "root()", "-m", "在途任务");
  const before = [rev(main), rev(work)];
  const warning = cleanup();
  expect([rev(main), rev(work)], warning).toEqual(before);
});

testDock("停靠命令执行前新增的描述和文件修改都留在原工作区", () => {
  const { main, work, cleanup } = fixture();
  const parents = [rev(main, "@-"), rev(work, "@-")];
  expect(cleanup({ fail: "changed" })).toContain("主树停靠失败");
  expect(cleanup({ fail: "changed" })).toContain("交付区停靠失败");
  expect([rev(main, "@-"), rev(work, "@-")]).toEqual(parents);
  expect(jj(main, "log", "-r", "@", "--no-graph", "-T", "description")).toBe("在途任务");
  expect(jj(work, "diff", "--name-only")).toBe("file");
});

testDock("含空格的工作区从同一变更的旧提交前移，已停靠时重试不重建", () => {
  const { main, work, master, cleanup } = fixture();
  const warning = cleanup();
  expect([rev(main, "@-"), rev(work, "@-")], warning).toEqual([master, master]);
  const docked = [rev(main), rev(work)];
  cleanup();
  expect([rev(main), rev(work)]).toEqual(docked);
});

testDock("路径、占用或父提交探测失败时保留原位并报告原因", () => {
  const { main, work, cleanup } = fixture();
  const before = [rev(main), rev(work)];
  for (const [fail, detail] of [
    ["log -r @-", "探测故障"],
    ["path", "主树路径"],
    ["status", "invalid"],
  ]) {
    const warning = cleanup({ fail });
    expect([rev(main), rev(work)]).toEqual(before);
    expect(warning).toContain(detail);
  }
});

testDock("同树特例只适用于交付区的本次书签提交，在主树运行也不能挪动主树", () => {
  const { main, work, master, cleanup } = fixture();
  for (const cwd of [main, work]) {
    jj(cwd, "new", "root()", "-m", "相同内容的独立变更");
    jj(cwd, "restore", "--from", master);
  }
  const before = [rev(main), rev(work)];
  cleanup({ cwd: main, target: "@" });
  cleanup();
  expect([rev(main), rev(work)]).toEqual(before);
  cleanup({ target: "@" });
  expect(rev(work, "@-")).toBe(master);
});
