// 真实 CLI + 临时 jj 仓验证单次检查与收口;远端操作在系统边界替换。
// CLI 用例启动多个 jj/Bun 进程，仅本能力改动时定向执行。默认池只验证专项选择。
import { afterEach, expect, test } from "bun:test";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { checksFor } from "../../scripts/pr-merge-checks";

const ROOT = resolve(import.meta.dir, "../..");
const roots: string[] = [];
const testMerge = test.skipIf(!process.env.DAFUNG_SLOW);
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true });
});

function command(root: string, args: string[], env: Record<string, string> = {}) {
  const child = Bun.spawnSync(args, { cwd: root, env: { ...process.env, ...env } });
  return { code: child.exitCode, output: child.stdout.toString() + child.stderr.toString() };
}

function jj(root: string, ...args: string[]): string {
  const result = command(root, ["jj", ...args]);
  expect(result.code, result.output).toBe(0);
  return result.output.trim();
}

function addMain(root: string, base: string) {
  const main = join(root, "tmp/main");
  jj(root, "workspace", "rename", "delivery");
  // 主树只需验证停靠位，避免子目录中的另一份测试被 Bun 重复发现。
  jj(
    root,
    "workspace",
    "add",
    "--name",
    "default",
    "--revision",
    base,
    "--sparse-patterns",
    "empty",
    main,
  );
  return main;
}

function fixture(
  extraFiles: Record<string, string> = {},
  workspace: "delivery" | "default" = "delivery",
) {
  mkdirSync(join(ROOT, "tmp"), { recursive: true });
  const root = mkdtempSync(join(ROOT, "tmp/pr-merge-"));
  roots.push(root);
  for (const dir of ["scripts", "docs", "tmp", "test/infra"])
    mkdirSync(join(root, dir), { recursive: true });
  writeFileSync(join(root, ".gitignore"), "tmp/\nnode_modules/\n");
  writeFileSync(join(root, "docs/note.md"), "原说明\n");
  writeFileSync(
    join(root, "test/infra/canary.test.ts"),
    'import { test } from "bun:test"; import { appendFileSync } from "node:fs";\n// DAFUNG_SLOW\ntest("原慢例", () => appendFileSync("tmp/checks.log", "canary\\n"));\n',
  );
  writeFileSync(
    join(root, "scripts/check-freshness.ts"),
    `if (process.env.ADVANCE_ON_FRESHNESS) {
  const build = Bun.spawnSync([process.execPath, "scripts/fixture-check.ts", "build:bundle"], { env: { ...process.env, ADVANCE_BASE: process.env.ADVANCE_ON_FRESHNESS }, stdout: "pipe", stderr: "pipe" });
  if (build.exitCode !== 0) throw new Error(build.stderr.toString());
  const fetch = Bun.spawnSync(["jj", "git", "fetch"], { stdout: "pipe", stderr: "pipe" });
  if (fetch.exitCode !== 0) throw new Error(fetch.stderr.toString());
}
console.log("fixture freshness passed");`,
  );
  writeFileSync(
    join(root, "scripts/fixture-check.ts"),
    `import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
const check = process.argv[2];
appendFileSync("tmp/checks.log", check + "\\n");
if (check === "lint" && process.env.MUTATE_CHECK) writeFileSync("docs/note.md", "检查期间改动\\n");
if (check === process.env.FAIL_CHECK) process.exit(23);
if (check === process.env.FAIL_ONCE && !existsSync("tmp/failed-once")) {
  writeFileSync("tmp/failed-once", check);
  process.exit(23);
}
if (check === "build:bundle" && process.env.EXPECT_NOTE && readFileSync("docs/note.md", "utf8").trim() !== process.env.EXPECT_NOTE) process.exit(12);
if (check === "build:bundle" && process.env.ADVANCE_BASE) {
  const base = process.env.ADVANCE_BASE;
  const commit = spawnSync("git", ["--git-dir", "tmp/origin.git", "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit-tree", base + "^{tree}", "-p", base, "-m", "并行基线"], { encoding: "utf8" });
  if (commit.status !== 0) throw new Error(commit.stderr);
  const moved = spawnSync("git", ["--git-dir", "tmp/origin.git", "update-ref", "refs/heads/master", commit.stdout.trim()], { encoding: "utf8" });
  if (moved.status !== 0) throw new Error(moved.stderr);
}`,
  );
  for (const file of [
    "bun-release.ts",
    "test-source-scan.ts",
    "command-log.ts",
    "pr-merge.ts",
    "pr-merge-checks.ts",
    "pr-merge-receipts.ts",
    "pr-merge-cleanup.ts",
    "change-classification.ts",
  ])
    cpSync(join(ROOT, "scripts", file), join(root, "scripts", file));
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({
      type: "module",
      scripts: Object.fromEntries(
        [
          "lint",
          "check:fmt",
          "check:links",
          "check:rule-docs",
          "check:retired",
          "check:map-docs",
          "check:fake-bold",
          "typecheck",
          "test",
          "build:bundle",
          "typecheck:scripts",
          "check:core",
          "check:goldens",
          "check:sim-bench",
          "check:board",
          "check:agents-budget",
        ].map((id) => [id, `bun scripts/fixture-check.ts ${id}`]),
      ),
    }),
  );
  for (const [path, contents] of Object.entries(extraFiles)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), contents);
  }
  // preload 替换出站命令与显式注入的收账失败;其余本地 jj 操作真实运行。
  writeFileSync(
    join(root, "tmp/remote-boundary.ts"),
    `import { appendFileSync, writeFileSync } from "node:fs";
const spawn = Bun.spawnSync;
const pr = { number: 42, url: "https://github.com/openaddr/dafung-web/pull/42", baseRefName: "master", headRefOid: process.env.FIXTURE_RECOVERY };
let fetchCount = 0;
let swapped = false;
Bun.spawnSync = (args, options) => {
  if (process.env.FIXTURE_EDIT_AFTER_DIFF && args[0] === "jj" && args[1] === "diff" && args[args.indexOf("--from") + 1] === "@") {
    const result = spawn(args, options);
    writeFileSync("docs/note.md", "核对后改动\\n");
    return result;
  }
  if (process.env.FIXTURE_SWAP_TARGET && !swapped && args[0] === "jj" && args[1] === "diff" && args[args.indexOf("--from") + 1] === "@") {
    const result = spawn(args, options);
    const moved = spawn(["jj", "bookmark", "move", "codex/fixture", "--to", "other-target", "--allow-backwards"], { stdout: "pipe", stderr: "pipe" });
    if (moved.exitCode !== 0) throw new Error(moved.stderr.toString());
    swapped = true;
    return result;
  }
  const isFetch = args[0] === "jj" && args[1] === "git" && args[2] === "fetch";
  if (isFetch) fetchCount++;
  const failFetch = isFetch && process.env.FIXTURE_FAIL_FETCH && fetchCount >= (process.env.FIXTURE_RECOVERY ? 1 : 3);
  const failMove = args[0] === "jj" && args[1] === "bookmark" && args[2] === "move" && args[3] === "master" && process.env.FIXTURE_FAIL_MOVE;
  const remote = failMove || failFetch || args[0] === "gh" || (args[0] === "jj" && args[1] === "git" && args[2] === "push");
  if (!remote) return spawn(args, options);
  appendFileSync("tmp/remote.log", JSON.stringify(args) + "\\n");
  if (failFetch) return { stdout: Buffer.alloc(0), stderr: Buffer.from("fixture fetch failed"), exitCode: 1 };
  if (failMove) return { stdout: Buffer.alloc(0), stderr: Buffer.from("fixture move failed"), exitCode: 1 };
  if (args[0] === "jj" && process.env.FIXTURE_REAL_PUSH) return spawn(args, options);
  let output = "";
  if (args[0] === "gh") {
    if (args.includes("list") && args.includes("open")) output = process.env.FIXTURE_OPEN_PR ? JSON.stringify([{url:"https://github.com/openaddr/dafung-web/pull/43"}]) : "[]";
    else if (args.includes("list")) output = process.env.FIXTURE_EMPTY_GH ? "" : process.env.FIXTURE_RECOVERY ? JSON.stringify([{...pr, mergedAt:new Date().toISOString()}]) : "[]";
    else if (args.includes("create")) output = pr.url;
    else if (args.includes("view") && args.includes("baseRefName,baseRefOid")) {
      const base = spawn(["jj", "log", "-r", "master@origin", "--no-graph", "-T", "commit_id"], { stdout: "pipe", stderr: "pipe" });
      if (base.exitCode !== 0) throw new Error(base.stderr.toString());
      output = JSON.stringify({baseRefName: process.env.FIXTURE_BAD_PR_NAME ? "other" : "master", baseRefOid: process.env.FIXTURE_BAD_PR_BASE ? "f".repeat(40) : base.stdout.toString().trim()});
    }
    else if (process.env.FIXTURE_COMPLETE && args.includes("merge")) {
      const target = spawn(["jj", "log", "-r", "codex/fixture", "--no-graph", "-T", "commit_id"], { stdout: "pipe", stderr: "pipe" });
      if (target.exitCode !== 0 || args[args.indexOf("--match-head-commit") + 1] !== target.stdout.toString().trim()) throw new Error("合并未绑定已检查的目标提交");
      pr.headRefOid = process.env.FIXTURE_BAD_HEAD ? "f".repeat(40) : target.stdout.toString().trim();
      if (process.env.FIXTURE_MOVED_HEAD) {
        const moved = spawn(["jj", "bookmark", "move", "codex/fixture", "--to", "master", "--allow-backwards"]);
        if (moved.exitCode !== 0) throw new Error(moved.stderr.toString());
      }
      if (process.env.FIXTURE_MERGE_ERROR) return { stdout: Buffer.alloc(0), stderr: Buffer.from("HTTP 502: Bad Gateway"), exitCode: 1 };
      output = "";
    }
    else if (args.includes("view") && (process.env.FIXTURE_COMPLETE || process.env.FIXTURE_RECOVERY)) {
      const fields = args[args.indexOf("--json") + 1].split(",");
      const receipt = process.env.FIXTURE_STILL_OPEN
        ? { ...pr, state: "OPEN", mergedAt: null, mergeCommit: null }
        : { ...pr, state: "MERGED", mergedAt: "2026-11-06T10:12:34Z", mergeCommit: { oid: "a".repeat(40) } };
      output = JSON.stringify(receipt, [...fields, "oid"]);
    }
    else throw new Error("本测试不允许实际合并: " + JSON.stringify(args));
  }
  return { stdout: Buffer.from(output), stderr: Buffer.alloc(0), exitCode: 0 };
};`,
  );
  jj(root, "git", "init");
  jj(root, "config", "set", "--repo", "user.name", "Fixture");
  jj(root, "config", "set", "--repo", "user.email", "fixture@example.invalid");
  jj(root, "metaedit", "--update-author");
  jj(root, "describe", "-m", "基线");
  const base = jj(root, "log", "-r", "@", "--no-graph", "-T", "commit_id");
  jj(root, "bookmark", "set", "master");
  const remote = join(root, "tmp/origin.git");
  const initialized = command(root, ["git", "init", "--bare", remote]);
  expect(initialized.code, initialized.output).toBe(0);
  jj(root, "git", "remote", "add", "origin", remote);
  jj(root, "git", "push", "--bookmark", "master");
  jj(root, "new", "-m", "第一提交");
  writeFileSync(join(root, "docs/note.md"), "新说明\n");
  const middle = jj(root, "log", "-r", "@", "--no-graph", "-T", "commit_id");
  jj(root, "new", "-m", "第二提交");
  writeFileSync(
    join(root, "test/infra/canary.test.ts"),
    readFileSync(join(root, "test/infra/canary.test.ts"), "utf8") + 'test("新增慢例", () => {});\n',
  );
  jj(root, "bookmark", "set", "codex/fixture");
  jj(root, "new");
  const main = workspace === "default" ? root : addMain(root, base);
  return { root, base, middle, remote, main };
}

function merge(
  root: string,
  env: Record<string, string> = {},
  extraPaths: string[] = [],
  mode = "--create-only",
) {
  return command(
    root,
    [
      process.execPath,
      "--preload",
      join(root, "tmp/remote-boundary.ts"),
      join(root, "scripts/pr-merge.ts"),
      "codex/fixture",
      mode,
      "--expect",
      "docs/note.md",
      "--expect",
      "test/infra/canary.test.ts",
      ...extraPaths.flatMap((path) => ["--expect", path]),
    ],
    env,
  );
}

testMerge(
  "收口只执行一次基础检查和受影响的慢例,通过后才推送",
  () => {
    const { root } = fixture();
    const result = merge(root);
    expect(result.code, result.output).toBe(0);
    expect(readFileSync(join(root, "tmp/checks.log"), "utf8").trim().split("\n")).toEqual([
      "lint",
      "check:fmt",
      "check:links",
      "check:rule-docs",
      "typecheck",
      "check:retired",
      "canary",
      "test",
      "build:bundle",
    ]);
    expect(readFileSync(join(root, "tmp/remote.log"), "utf8")).toContain('"push"');
  },
  30_000,
);

testMerge(
  "每个被修改的慢例都必须实际执行",
  () => {
    const { root } = fixture();
    jj(root, "edit", "codex/fixture");
    writeFileSync(
      join(root, "test/infra/skipped.test.ts"),
      'import { test } from "bun:test"; // DAFUNG_SLOW\ntest.skip("漏执行", () => {});\n',
    );
    jj(root, "new");
    const result = merge(root, {}, ["test/infra/skipped.test.ts"]);
    expect(result.code, result.output).not.toBe(0);
    expect(readFileSync(join(root, "tmp/remote.log"), "utf8")).not.toContain('"push"');
  },
  30_000,
);

testMerge(
  "检查失败或检查期间改码时禁止推送",
  () => {
    const cases: { env: Record<string, string>; checks: string[] }[] = [
      { env: { FAIL_CHECK: "lint" }, checks: ["lint"] },
      { env: { MUTATE_CHECK: "1" }, checks: ["lint"] },
      {
        env: { FAIL_CHECK: "test" },
        checks: [
          "lint",
          "check:fmt",
          "check:links",
          "check:rule-docs",
          "typecheck",
          "check:retired",
          "canary",
          "test",
        ],
      },
    ];
    for (const { env, checks } of cases) {
      const { root } = fixture();
      const before = jj(root, "log", "-r", "codex/fixture", "--no-graph", "-T", "commit_id");
      const result = merge(root, env);
      expect(result.code, result.output).not.toBe(0);
      expect(jj(root, "log", "-r", "codex/fixture", "--no-graph", "-T", "commit_id")).toBe(before);
      expect(readFileSync(join(root, "tmp/checks.log"), "utf8").trim().split("\n")).toEqual(checks);
      expect(readFileSync(join(root, "tmp/remote.log"), "utf8")).not.toContain('"push"');
    }
  },
  30_000,
);

testMerge(
  "预检回执可续用，模拟区间变化使受影响的回执失效",
  () => {
    const ranges = "test/goldens/bench-ranges.json";
    const { root } = fixture({ [ranges]: "{}\n" });
    const setRange = (upper: number) => {
      jj(root, "edit", "codex/fixture");
      writeFileSync(join(root, ranges), JSON.stringify({ example: [0, upper] }) + "\n");
      jj(root, "new");
    };
    setRange(1);

    const env = {
      FAIL_ONCE: "test",
      WSL_INTEROP: "/run/WSL/123_interop",
      CODEX_TOOL_CALL_ID: "merge",
    };
    const preflight = merge(
      root,
      { ...env, WSL_INTEROP: "/run/WSL/456_interop", CODEX_TOOL_CALL_ID: "preflight" },
      [ranges],
      "--preflight",
    );
    expect(preflight.code, preflight.output).toBe(0);
    expect(readFileSync(join(root, "tmp/checks.log"), "utf8")).toContain("check:sim-bench\n");
    expect(() => readFileSync(join(root, "tmp/remote.log"), "utf8")).toThrow();
    const failure = merge(root, env, [ranges]);
    expect(failure.code, failure.output).toBe(23);
    expect(failure.output).toContain("复用 check:sim-bench");

    const resume = merge(root, env, [ranges]);
    expect(resume.code, resume.output).toBe(0);
    expect(resume.output).toContain("复用 check:fmt");

    setRange(2);
    const dataOnly = merge(root, env, [ranges]);
    expect(dataOnly.code, dataOnly.output).toBe(0);
    expect(dataOnly.output).toContain("复用 test · 通过于");
    const checks = readFileSync(join(root, "tmp/checks.log"), "utf8").trim().split("\n");
    expect(checks.filter((check) => check === "check:sim-bench")).toHaveLength(2);
    expect(checks.filter((check) => check === "check:fmt")).toHaveLength(2);
    expect(checks.filter((check) => check === "canary")).toHaveLength(2);
    expect(checks.filter((check) => check === "typecheck")).toHaveLength(1);
    expect(checks.filter((check) => check === "test")).toHaveLength(2);
    expect(checks.filter((check) => check === "build:bundle")).toHaveLength(2);
  },
  45_000,
);

testMerge(
  "工作区核对后被修改时不为原目标签发回执",
  () => {
    const { root } = fixture();
    const result = merge(root, { FIXTURE_EDIT_AFTER_DIFF: "1" }, [], "--preflight");
    expect(result.code, result.output).not.toBe(0);
    expect(result.output).toContain("检查期间代码、书签或基线发生变化");
    expect(() => readFileSync(join(root, "tmp/checks.log"))).toThrow();
  },
  15_000,
);

testMerge(
  "已安装的依赖文件原地变化时重跑类型检查",
  () => {
    const dependency = "node_modules/fixture/lib/index.d.ts";
    const { root } = fixture({ [dependency]: "export type T = string;\n" }, "default");
    const file = join(root, dependency);
    const timestamp = new Date("2026-12-01T00:00:00Z");
    utimesSync(file, timestamp, timestamp);
    const first = merge(root, {}, [], "--preflight");
    expect(first.code, first.output).toBe(0);
    writeFileSync(file, "export type T = number;\n");
    utimesSync(file, timestamp, timestamp);
    const retry = merge(root, {}, [], "--preflight");
    expect(retry.code, retry.output).toBe(0);
    expect(
      readFileSync(join(root, "tmp/checks.log"), "utf8")
        .split("\n")
        .filter((name) => name === "typecheck"),
    ).toHaveLength(2);
  },
  20_000,
);

testMerge(
  "检查期间远端基线推进时禁止推送",
  () => {
    const { root, base } = fixture();
    const result = merge(root, { ADVANCE_BASE: base });
    expect(result.code, result.output).not.toBe(0);
    expect(result.output).toContain("基线发生变化");
    expect(readFileSync(join(root, "tmp/remote.log"), "utf8")).not.toContain('"push"');
  },
  30_000,
);

testMerge(
  "推送后发现基线推进时不创建 PR",
  () => {
    const { root, base } = fixture();
    const result = merge(root, { ADVANCE_ON_FRESHNESS: base });
    expect(result.code, result.output).not.toBe(0);
    const remote = readFileSync(join(root, "tmp/remote.log"), "utf8");
    expect(remote).toContain('"push"');
    expect(remote).not.toContain('"create"');
  },
  30_000,
);

testMerge(
  "创建 PR 后发现基线或目标分支不符时不合并",
  () => {
    const cases: Record<string, string>[] = [
      { FIXTURE_BAD_PR_BASE: "1" },
      { FIXTURE_BAD_PR_NAME: "1" },
    ];
    for (const env of cases) {
      const { root } = fixture();
      const result = merge(root, env);
      expect(result.code, result.output).not.toBe(0);
      const remote = readFileSync(join(root, "tmp/remote.log"), "utf8");
      expect(remote).toContain('"create"');
      expect(remote).not.toContain('"merge"');
    }
  },
  45_000,
);

testMerge(
  "核对工作区期间书签移动时禁止推送",
  () => {
    const { root } = fixture();
    const other = join(root, "tmp/other-target-workspace");
    jj(
      root,
      "workspace",
      "add",
      "--name",
      "other-target-workspace",
      "--revision",
      "codex/fixture",
      other,
    );
    writeFileSync(join(other, "docs/note.md"), "其他工作区的变更\n");
    jj(other, "bookmark", "set", "other-target");
    const result = merge(root, { FIXTURE_SWAP_TARGET: "1" });
    expect(result.code, result.output).not.toBe(0);
    expect(readFileSync(join(root, "tmp/remote.log"), "utf8")).not.toContain('"push"');
  },
  30_000,
);

testMerge(
  "禁止从其他工作区加载收口脚本",
  () => {
    const { root } = fixture();
    const result = command(root, [
      process.execPath,
      "--preload",
      join(root, "tmp/remote-boundary.ts"),
      join(ROOT, "scripts/pr-merge.ts"),
      "codex/fixture",
      "--create-only",
      "--expect",
      "docs/note.md",
      "--expect",
      "test/infra/canary.test.ts",
    ]);
    expect(result.code, result.output).not.toBe(0);
    expect(result.output).toContain("当前工作区");
  },
  30_000,
);

test("座位连接、座位下行和真实联机传输分别触发协议预检", () => {
  for (const file of [
    "packages/core/src/room/seat-connections.ts",
    "packages/core/src/room/seat-downlink.ts",
    "packages/core/src/room/player-submissions.ts",
    "packages/core/src/protocol/lobby-api.ts",
    "packages/core/src/protocol/room-creation.ts",
    "test/online/production-server.ts",
  ]) {
    const checks = checksFor("base", "target", [file], () => "", true);
    expect(
      checks.map((check) => check.name),
      file,
    ).toContain("test:protocol");
  }
});

testMerge(
  "生产协议变化会选慢例,相关测试同时修改也不重复执行",
  () => {
    const makeTest = (name: string) =>
      `import { test } from "bun:test"; import { appendFileSync } from "node:fs"; test("${name}", () => appendFileSync("tmp/checks.log", "${name}\\n"));`;
    const protocolTest = `${makeTest("protocol")}\n// DAFUNG_SLOW\n`;
    const wire = "packages/core/src/protocol/wire.ts";
    for (const changeTest of [false, true]) {
      const { root } = fixture({
        "test/online/protocol-online.test.ts": protocolTest,
        "test/online/server-cmd-error.test.ts": makeTest("command-error"),
      });
      jj(root, "edit", "codex/fixture");
      mkdirSync(dirname(join(root, wire)), { recursive: true });
      writeFileSync(join(root, wire), "export const protocol = true;\n");
      if (changeTest)
        writeFileSync(
          join(root, "test/online/protocol-online.test.ts"),
          `${protocolTest}test("新增", () => {});\n`,
        );
      jj(root, "new");
      const extraPaths = [wire, ...(changeTest ? ["test/online/protocol-online.test.ts"] : [])];
      const result = merge(root, {}, extraPaths);
      expect(result.code, result.output).toBe(0);
      const checks = readFileSync(join(root, "tmp/checks.log"), "utf8").trim().split("\n");
      expect(checks).toContain("typecheck:scripts");
      expect(checks.filter((check) => check === "protocol")).toHaveLength(1);
      expect(checks.filter((check) => check === "command-error")).toHaveLength(1);
    }
  },
  30_000,
);

testMerge(
  "响应窗截止变更追加重启恢复慢例，不跑协议故障和整局恢复",
  () => {
    const makeTest = (name: string) =>
      `import { test } from "bun:test"; import { appendFileSync } from "node:fs"; test("${name}", () => appendFileSync("tmp/checks.log", "${name}\\n"));`;
    const { root } = fixture({
      "test/online/protocol-online.test.ts": makeTest("protocol"),
      "test/online/server-cmd-error.test.ts": makeTest("command-error"),
      "test/online/room-recovery.test.ts": makeTest("recovery"),
      "test/online/reaction-deadline-recovery.test.ts": makeTest("deadline-recovery"),
    });
    const deadline = "packages/core/src/room/reaction-deadline.ts";
    jj(root, "edit", "codex/fixture");
    mkdirSync(dirname(join(root, deadline)), { recursive: true });
    writeFileSync(join(root, deadline), "export const deadline = 1;\n");
    jj(root, "new");
    const result = merge(root, {}, [deadline]);
    expect(result.code, result.output).toBe(0);
    const checks = readFileSync(join(root, "tmp/checks.log"), "utf8").trim().split("\n");
    expect(checks).toContain("test");
    expect(checks).toContain("typecheck:scripts");
    expect(checks).toContain("deadline-recovery");
    expect(checks).not.toContain("recovery");
    expect(checks).not.toContain("protocol");
    expect(checks).not.toContain("command-error");
  },
  30_000,
);

test("响应窗截止的写入与恢复触发重启预检，慢例同改也只执行一次", () => {
  const recovery = "test/online/reaction-deadline-recovery.test.ts";
  for (const paths of [
    ["packages/core/src/room/room.ts"],
    ["packages/core/src/room/room-record.ts"],
    ["packages/core/src/room/watchdogs.ts"],
    ["packages/core/src/room/player-submissions.ts"],
    ["apps/server/src/room-persistence.ts"],
    ["apps/server/src/server.ts"],
    ["packages/core/src/room/reaction-deadline.ts", recovery],
  ]) {
    const checks = checksFor("base", "target", paths, () => "", true);
    const args = checks.flatMap((check) => check.command);
    expect(
      args.filter((arg) => arg === recovery),
      paths.join(", "),
    ).toHaveLength(1);
  }
});

testMerge(
  "行为改动选专项,仅注释改动不重复运行专项",
  () => {
    const original = "export const value = 1;\n";
    for (const commentOnly of [false, true]) {
      const { root } = fixture({
        "scripts/build-dist.ts": original,
        "test/infra/build-dist.test.ts":
          'import { test } from "bun:test"; import { appendFileSync } from "node:fs"; test("build-check", () => appendFileSync("tmp/checks.log", "build-check\\n"));',
      });
      jj(root, "edit", "codex/fixture");
      writeFileSync(
        join(root, "scripts/build-dist.ts"),
        commentOnly ? `// 新说明\n${original}` : "export const value = 2;\n",
      );
      jj(root, "new");
      const result = merge(root, {}, ["scripts/build-dist.ts"]);
      expect(result.code, result.output).toBe(0);
      const checks = readFileSync(join(root, "tmp/checks.log"), "utf8").trim().split("\n");
      expect(checks).toContain("typecheck:scripts");
      expect(checks.filter((check) => check === "build-check")).toHaveLength(commentOnly ? 0 : 1);
    }
  },
  45_000,
);

testMerge(
  "只改引擎规则时自动追加引擎、黄金台账和 bot 基准",
  () => {
    const { root } = fixture();
    jj(root, "edit", "codex/fixture");
    mkdirSync(join(root, "packages/core/src/engine"), { recursive: true });
    writeFileSync(
      join(root, "packages/core/src/engine/city-income.ts"),
      "export const rule = 1;\n",
    );
    jj(root, "new");
    const result = merge(root, {}, ["packages/core/src/engine/city-income.ts"]);
    expect(result.code, result.output).toBe(0);
    const checks = readFileSync(join(root, "tmp/checks.log"), "utf8").trim().split("\n");
    for (const name of ["check:rule-docs", "check:core", "check:goldens", "check:sim-bench"])
      expect(checks.filter((check) => check === name)).toHaveLength(1);
  },
  30_000,
);

testMerge(
  "节拍和客户端改动不误触发无关模拟或服务端故障慢例",
  () => {
    const makeTest = (name: string) =>
      `import { test } from "bun:test"; import { appendFileSync } from "node:fs"; test("${name}", () => appendFileSync("tmp/checks.log", "${name}\\n"));`;
    const { root } = fixture({
      "packages/core/src/engine/timings.ts": "export const delay = 1;\n",
      "apps/client/src/app/controllers/registry.ts": "export const registry = 1;\n",
      "apps/client/src/app/store/gameStore.ts": "export const state = 1;\n",
      "apps/client/src/app/net/reconnecting-socket.ts": "export const socket = 1;\n",
      "test/online/protocol-online.test.ts": makeTest("protocol"),
      "test/online/server-cmd-error.test.ts": makeTest("command-error"),
      "test/online/room-recovery.test.ts": makeTest("recovery"),
    });
    jj(root, "edit", "codex/fixture");
    writeFileSync(join(root, "packages/core/src/engine/timings.ts"), "export const delay = 2;\n");
    writeFileSync(
      join(root, "apps/client/src/app/controllers/registry.ts"),
      "export const registry = 2;\n",
    );
    writeFileSync(
      join(root, "apps/client/src/app/store/gameStore.ts"),
      "export const state = 2;\n",
    );
    writeFileSync(
      join(root, "apps/client/src/app/net/reconnecting-socket.ts"),
      "export const socket = 2;\n",
    );
    jj(root, "new");
    const result = merge(root, {}, [
      "packages/core/src/engine/timings.ts",
      "apps/client/src/app/controllers/registry.ts",
      "apps/client/src/app/store/gameStore.ts",
      "apps/client/src/app/net/reconnecting-socket.ts",
    ]);
    expect(result.code, result.output).toBe(0);
    const checks = readFileSync(join(root, "tmp/checks.log"), "utf8").trim().split("\n");
    expect(checks).toContain("check:core");
    for (const name of [
      "check:goldens",
      "check:sim-bench",
      "protocol",
      "command-error",
      "recovery",
    ])
      expect(checks).not.toContain(name);
  },
  30_000,
);

testMerge(
  "新增未知影响域时在检查和推送前停止",
  () => {
    const { root } = fixture();
    jj(root, "edit", "codex/fixture");
    mkdirSync(join(root, "deployment"), { recursive: true });
    writeFileSync(join(root, "deployment/future.conf"), "unknown\n");
    jj(root, "new");
    const result = merge(root, {}, ["deployment/future.conf"]);
    expect(result.code, result.output).not.toBe(0);
    expect(result.output).toContain("未知影响域:deployment/future.conf");
    expect(() => readFileSync(join(root, "tmp/checks.log"), "utf8")).toThrow();
    expect(readFileSync(join(root, "tmp/remote.log"), "utf8")).not.toContain('"push"');
  },
  20_000,
);

testMerge(
  "新增未登记脚本不会静默只跑类型检查",
  () => {
    const { root } = fixture();
    jj(root, "edit", "codex/fixture");
    writeFileSync(join(root, "scripts/future-adapter.ts"), "export const value = 1;\n");
    jj(root, "new");
    const result = merge(root, {}, ["scripts/future-adapter.ts"]);
    expect(result.code, result.output).not.toBe(0);
    expect(result.output).toContain("未知影响域:scripts/future-adapter.ts");
    expect(readFileSync(join(root, "tmp/remote.log"), "utf8")).not.toContain('"push"');
  },
  20_000,
);

// 仅记录交给发版流程的提交。版本 PR 和发布由 pr-release.test.ts 单独验证。
const releaseProbe = {
  "scripts/pr-release.ts":
    'export const preparePrRelease = () => (commit: string) => console.log("fixture release " + commit);',
};

function mergeAfter502(env: Record<string, string> = {}) {
  const { root, remote } = fixture(releaseProbe);
  const result = merge(
    root,
    { FIXTURE_COMPLETE: "1", FIXTURE_MERGE_ERROR: "1", FIXTURE_REAL_PUSH: "1", ...env },
    [],
    "--release",
  );
  expect(result.output).toContain("HTTP 502: Bad Gateway");
  const log = readFileSync(join(root, "tmp/remote.log"), "utf8");
  expect(log.match(/"merge"/g)).toHaveLength(1);
  expect(log).toMatch(/"merge","42".*\n.*"view","42".*mergeCommit/);
  expect(log).not.toContain('"close"');
  return { root, remote, result, log };
}

testMerge(
  "合入命令报错后查询本次 PR 回执，已合入则收账并按请求发版",
  () => {
    const { root, result } = mergeAfter502();
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("[result] merge · PR #42 · 合入于 2026-11-06T10:12:34Z");
    expect(result.output).toContain("fixture release " + "a".repeat(40));
    expect(jj(root, "bookmark", "list")).not.toContain("codex/fixture");
  },
  30_000,
);

testMerge(
  "合入命令报错后回执不符、仍开放或书签被移动，保留分支和书签且不发版",
  () => {
    for (const failure of ["FIXTURE_BAD_HEAD", "FIXTURE_STILL_OPEN", "FIXTURE_MOVED_HEAD"]) {
      const { root, remote, result, log } = mergeAfter502({ [failure]: "1" });
      expect(result.code, result.output).not.toBe(0);
      expect(result.output).toContain("保留");
      expect(result.output).not.toContain("fixture release");
      if (failure === "FIXTURE_STILL_OPEN") expect(log.match(/mergeCommit/g)).toHaveLength(5);
      const ref = "refs/heads/codex/fixture";
      const branch = command(root, ["git", "--git-dir", remote, "rev-parse", ref]);
      expect(branch.code, branch.output).toBe(0);
      if (failure === "FIXTURE_MOVED_HEAD") {
        expect(log.match(/"push"/g)).toHaveLength(1);
        expect(
          jj(root, "log", "-r", "codex/fixture & master", "--no-graph", "-T", "commit_id"),
        ).not.toBe("");
        continue;
      }
      expect(branch.output.trim()).toBe(
        jj(root, "log", "-r", "codex/fixture", "--no-graph", "-T", "commit_id"),
      );
    }
  },
  60_000,
);

testMerge(
  "自动归拢收口保留旧链上其他工作区与书签",
  () => {
    const { root, middle } = fixture();
    const other = join(root, "tmp/other-workspace");
    jj(root, "bookmark", "set", "other-work", "-r", middle);
    jj(root, "workspace", "add", "--name", "other", "--revision", middle, other);
    const before = jj(other, "log", "-r", "@", "--no-graph", "-T", "commit_id");
    const result = command(
      root,
      [
        process.execPath,
        "--preload",
        join(root, "tmp/remote-boundary.ts"),
        join(root, "scripts/pr-merge.ts"),
        "codex/fixture",
        "--expect",
        "docs/note.md",
        "--expect",
        "test/infra/canary.test.ts",
      ],
      { FIXTURE_COMPLETE: "1" },
    );
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("[result] merge · PR #42 · 合入于 2026-11-06T10:12:34Z");
    expect(jj(root, "log", "-r", "other-work", "--no-graph", "-T", "commit_id")).toBe(middle);
    expect(jj(other, "log", "-r", "@", "--no-graph", "-T", "commit_id")).toBe(before);
  },
  60_000,
);

testMerge(
  "同树时保留主树和在途改动，只允许独立交付区起空层及归拢",
  () => {
    const { root, base } = fixture({}, "default");
    const refuse = () => {
      const before = jj(root, "log", "-r", "@", "--no-graph", "-T", "commit_id");
      const result = merge(root);
      expect(result.code, result.output).not.toBe(0);
      expect(jj(root, "log", "-r", "@", "--no-graph", "-T", "commit_id")).toBe(before);
      expect(() => readFileSync(join(root, "tmp/checks.log"))).toThrow();
    };
    refuse();
    jj(root, "edit", "codex/fixture");
    refuse();
    addMain(root, base);
    jj(root, "new", "-m", "在途任务");
    refuse();
    jj(root, "new", base, "-m", "独立同树改动");
    jj(root, "restore", "--from", "codex/fixture");
    refuse();
    jj(root, "edit", "codex/fixture");
    const before = jj(root, "log", "-r", "@", "--no-graph", "-T", "commit_id");
    const result = merge(root);
    expect(result.code, result.output).toBe(0);
    expect(jj(root, "file", "show", "-r", before, "docs/note.md")).toBe("新说明");
    expect(jj(root, "file", "show", "-r", "codex/fixture", "docs/note.md")).toBe("新说明");
  },
  30_000,
);

testMerge(
  "不同树时拒绝收口,切到目标树后才检查",
  () => {
    const { root, base } = fixture({}, "default");
    jj(root, "new", base, "-m", "单提交");
    writeFileSync(join(root, "docs/note.md"), "目标树\n");
    jj(root, "bookmark", "move", "codex/fixture", "--to", "@", "--allow-backwards");
    jj(root, "new", base);
    const args = [
      process.execPath,
      "--preload",
      join(root, "tmp/remote-boundary.ts"),
      join(root, "scripts/pr-merge.ts"),
      "codex/fixture",
      "--create-only",
      "--expect",
      "docs/note.md",
    ];
    const refused = command(root, args, { EXPECT_NOTE: "目标树" });
    expect(refused.code, refused.output).not.toBe(0);
    expect(refused.output).toContain("工作区与目标书签内容不同");
    expect(() => readFileSync(join(root, "tmp/checks.log"), "utf8")).toThrow();
    jj(root, "new", "codex/fixture");
    const accepted = command(root, args, { EXPECT_NOTE: "目标树" });
    expect(accepted.code, accepted.output).toBe(0);
  },
  30_000,
);

testMerge(
  "收账前置失败时不假报已停靠新基线",
  () => {
    for (const failure of ["fetch", "move"]) {
      const { root, main } = fixture();
      const mainBefore = jj(main, "log", "-r", "@", "--no-graph", "-T", "commit_id");
      const result = command(
        root,
        [
          process.execPath,
          "--preload",
          join(root, "tmp/remote-boundary.ts"),
          join(root, "scripts/pr-merge.ts"),
          "codex/fixture",
          "--expect",
          "docs/note.md",
          "--expect",
          "test/infra/canary.test.ts",
        ],
        {
          FIXTURE_COMPLETE: "1",
          [failure === "fetch" ? "FIXTURE_FAIL_FETCH" : "FIXTURE_FAIL_MOVE"]: "1",
        },
      );
      expect(result.code, result.output).toBe(0);
      expect(result.output).toContain(failure === "fetch" ? "fetch 失败" : "master 书签移动失败");
      expect(jj(root, "file", "show", "-r", "@-", "docs/note.md")).toBe("新说明");
      expect(jj(main, "log", "-r", "@", "--no-graph", "-T", "commit_id")).toBe(mainBefore);
    }
  },
  60_000,
);

testMerge(
  "同名未合 PR 存在时不进入恢复清理",
  () => {
    const { root } = fixture();
    const head = jj(root, "log", "-r", "codex/fixture", "--no-graph", "-T", "commit_id");
    const result = merge(root, { FIXTURE_RECOVERY: head, FIXTURE_OPEN_PR: "1" });
    expect(result.code, result.output).not.toBe(0);
    expect(result.output).toContain("仍有未合 PR");
    const writes = readFileSync(join(root, "tmp/remote.log"), "utf8");
    expect(writes).not.toContain('"push"');
    expect(jj(root, "log", "-r", "codex/fixture", "--no-graph", "-T", "commit_id")).toMatch(
      /^[a-f0-9]{40}$/,
    );
  },
  20_000,
);

testMerge(
  "帮助不连接远端,缺少书签时直接拒绝参数",
  () => {
    const { root } = fixture();
    const cli = join(root, "scripts/pr-merge.ts");
    const help = command(root, [process.execPath, cli, "--help"]);
    expect(help.code, help.output).toBe(0);
    expect(help.output).toContain("--expect");

    const invalid = command(root, [
      process.execPath,
      "--preload",
      join(root, "tmp/remote-boundary.ts"),
      cli,
      "--title",
      "不是书签",
    ]);
    expect(invalid.code, invalid.output).toBe(2);
    expect(invalid.output).toContain("书签");
    expect(() => readFileSync(join(root, "tmp/remote.log"), "utf8")).toThrow();
  },
  20_000,
);

testMerge(
  "远端恢复查询返回空内容时停止,不推送或创建 PR",
  () => {
    const { root } = fixture();
    const result = merge(root, { FIXTURE_EMPTY_GH: "1" });
    expect(result.code, result.output).not.toBe(0);
    expect(result.output).toContain("解析失败");
    const writes = readFileSync(join(root, "tmp/remote.log"), "utf8");
    expect(writes).not.toContain('"push"');
    expect(writes).not.toContain('"create"');
  },
  20_000,
);

testMerge(
  "正文不存在时在归拢提交前停止",
  () => {
    const { root } = fixture();
    const before = jj(root, "log", "-r", "@", "--no-graph", "-T", "commit_id");
    const target = jj(root, "log", "-r", "codex/fixture", "--no-graph", "-T", "commit_id");
    const result = command(root, [
      process.execPath,
      "--preload",
      join(root, "tmp/remote-boundary.ts"),
      join(root, "scripts/pr-merge.ts"),
      "codex/fixture",
      "--create-only",
      "--expect",
      "docs/note.md",
      "--expect",
      "test/infra/canary.test.ts",
      "--body-file",
      "tmp/missing.md",
    ]);
    expect(result.code, result.output).not.toBe(0);
    expect(jj(root, "log", "-r", "@", "--no-graph", "-T", "commit_id")).toBe(before);
    expect(jj(root, "log", "-r", "codex/fixture", "--no-graph", "-T", "commit_id")).toBe(target);
  },
  20_000,
);

testMerge(
  "文件集不符时列出缺失与多出的路径并拒绝推送",
  () => {
    const { root } = fixture();
    const result = command(root, [
      process.execPath,
      "--preload",
      join(root, "tmp/remote-boundary.ts"),
      join(root, "scripts/pr-merge.ts"),
      "codex/fixture",
      "--create-only",
      "--expect",
      "docs/note.md",
      "--expect",
      "docs/missing.md",
    ]);
    expect(result.code, result.output).not.toBe(0);
    expect(result.output).toContain("test/infra/canary.test.ts");
    expect(result.output).toContain("docs/missing.md");
    const writes = readFileSync(join(root, "tmp/remote.log"), "utf8");
    expect(writes).not.toContain('"push"');
  },
  20_000,
);

testMerge(
  "恢复时旧回执不能删除同名新书签或新远端分支，也不发版",
  () => {
    const { root, remote, base } = fixture(releaseProbe);
    const local = () => jj(root, "log", "-r", "codex/fixture", "--no-graph", "-T", "commit_id");
    const head = local();
    const recovery = { FIXTURE_RECOVERY: head, FIXTURE_REAL_PUSH: "1" };
    jj(root, "git", "push", "--allow-empty-description", "--bookmark", "codex/fixture");
    const ref = "refs/heads/codex/fixture";
    for (const [bookmark, branch] of [
      [base, head],
      [head, base],
    ]) {
      jj(root, "bookmark", "move", "codex/fixture", "--to", bookmark, "--allow-backwards");
      expect(command(root, ["git", "--git-dir", remote, "update-ref", ref, branch]).code).toBe(0);
      const result = merge(root, recovery, [], "--release");
      expect(result.code, result.output).not.toBe(0);
      expect(result.output).not.toContain("fixture release");
      expect(readFileSync(join(root, "tmp/remote.log"), "utf8")).not.toMatch(
        /"push"|"merge"|"close"/,
      );
      expect(local()).toBe(bookmark);
      const origin = command(root, ["git", "--git-dir", remote, "rev-parse", ref]);
      expect(origin.output.trim()).toBe(branch);
    }
  },
  30_000,
);

testMerge(
  "合入后及中断恢复仅删除本票远端书签,其他待删除书签不受影响",
  () => {
    for (const alreadyDeleted of [false, true]) {
      const { root, remote } = fixture();
      const head = jj(root, "log", "-r", "codex/fixture", "--no-graph", "-T", "commit_id");
      jj(root, "bookmark", "set", "codex/other", "-r", "codex/fixture");
      jj(
        root,
        "git",
        "push",
        "--allow-empty-description",
        "--bookmark",
        "codex/fixture",
        "--bookmark",
        "codex/other",
      );
      jj(root, "bookmark", "delete", "codex/other");
      if (alreadyDeleted) jj(root, "bookmark", "delete", "codex/fixture");

      const recovery = { FIXTURE_RECOVERY: head, FIXTURE_REAL_PUSH: "1" };
      const recovered = merge(root, recovery);
      expect(recovered.code, recovered.output).toBe(0);
      if (alreadyDeleted) {
        const retry = merge(root, recovery);
        expect(retry.code, retry.output).toBe(0);
      }
      expect(() => readFileSync(join(root, "tmp/checks.log"), "utf8")).toThrow();
      const refs = command(root, [
        "git",
        "--git-dir",
        remote,
        "for-each-ref",
        "--format=%(refname)",
        "refs/heads/codex",
      ]);
      expect(refs.code, refs.output).toBe(0);
      expect(refs.output).toContain("refs/heads/codex/other");
      expect(refs.output).not.toContain("refs/heads/codex/fixture");
    }
  },
  60_000,
);
