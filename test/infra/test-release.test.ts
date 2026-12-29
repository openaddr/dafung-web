// #1438:守 CLI 的放行判决和同机测试锁。只在临时目录运行 Bun。
// CLI 子进程例仅修改放行入口时定向执行;默认池跳过。
import { afterEach, expect, test } from "bun:test";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "../..");
const roots: string[] = [];
const testRelease = test.skipIf(!process.env.DAFUNG_SLOW);
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true });
});

function fixture(): string {
  mkdirSync(join(ROOT, "tmp"), { recursive: true });
  const root = mkdtempSync(join(ROOT, "tmp/test-release-"));
  roots.push(root);
  mkdirSync(join(root, "test"));
  cpSync(join(ROOT, "scripts"), join(root, "scripts"), { recursive: true });
  const { scripts } = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  writeFileSync(join(root, "package.json"), JSON.stringify({ type: "module", scripts }));
  writeFileSync(join(root, "bunfig.toml"), '[test]\nroot = "test"\n');
  return root;
}

function run(root: string, entry: string, args: string[] = []) {
  const child = Bun.spawnSync([process.execPath, "run", entry, ...args], {
    cwd: root,
    env: { ...process.env, DAFUNG_TEST_LOCK_PATH: join(root, "test.lock") },
  });
  return { code: child.exitCode, output: child.stdout.toString() + child.stderr.toString() };
}

testRelease("取消等待中的测试进程不会释放另一进程持有的锁", async () => {
  const root = fixture();
  const lock = join(root, "test.lock");
  const owner = JSON.stringify({ pid: process.pid, cwd: root });
  writeFileSync(lock, owner);
  const waiter = Bun.spawn(
    [process.execPath, "scripts/test-lock.ts", process.execPath, "--version"],
    {
      cwd: root,
      env: { ...process.env, DAFUNG_TEST_LOCK_PATH: lock, DAFUNG_TEST_LOCK_WAIT: "10" },
      stderr: "pipe",
    },
  );
  const { value } = await waiter.stderr.getReader().read();
  expect(new TextDecoder().decode(value)).toContain(`[test-lock] 持锁者存活(pid ${process.pid},`);
  waiter.kill("SIGTERM");
  await waiter.exited;
  expect(readFileSync(lock, "utf8")).toBe(owner);
});

testRelease("拿锁后命令启动失败也会释放测试锁", () => {
  const root = fixture();
  const lock = join(root, "test.lock");
  const child = Bun.spawnSync([process.execPath, "scripts/test-lock.ts", join(root, "missing")], {
    cwd: root,
    env: { ...process.env, DAFUNG_TEST_LOCK_PATH: lock },
  });
  expect(child.exitCode).not.toBe(0);
  expect(existsSync(lock)).toBe(false);
});

testRelease(
  "Bun 放行拒绝聚焦与筛选参数,稳定通过与文本中的 only 不误拒绝",
  () => {
    const root = fixture();
    const file = join(root, "test/fixture.test.ts");
    const stable =
      'import { test, expect } from "bun:test";\n// test.only("注释")\ntest("稳定", () => expect("test.only").toBe("test.only"));';
    writeFileSync(file, stable);
    const passed = run(root, "test");
    expect(passed.code, passed.output).toBe(0);
    expect(passed.output).toContain("1 通过 · 0 跳过");
    expect(passed.output).not.toContain("(pass) 稳定");
    writeFileSync(file, stable + '\ntest.only("聚焦", () => {});');
    const focused = run(root, "test");
    expect(focused.code, focused.output).not.toBe(0);
    writeFileSync(file, stable + '\ntest[`on\\x6cy`]("转义键聚焦", () => {});');
    expect(run(root, "test").output).toContain("拒绝聚焦标记");
    for (const binding of ["const alias = test;", "const alias = test.skipIf(false);"]) {
      writeFileSync(file, stable + `\n${binding}\nalias.only("别名聚焦", () => {});`);
      const aliased = run(root, "test");
      expect(aliased.code, aliased.output).not.toBe(0);
    }
    writeFileSync(file, stable);
    for (const args of [
      ["--only"],
      ["--pass-with-no-tests"],
      ["-t", "不存在"],
      ["test/fixture.test.ts"],
    ]) {
      const selected = run(root, "test", args);
      expect(selected.code, selected.output).not.toBe(0);
    }
  },
  20_000,
);

testRelease("失败摘要保留首个失败断言，完整输出可按日志路径读取", () => {
  const root = fixture();
  writeFileSync(
    join(root, "test/fixture.test.ts"),
    'import { test, expect } from "bun:test";\ntest("首个失败", () => expect(1).toBe(2));\ntest("嘈杂用例", () => console.error("detail-lead-" + "x".repeat(12000)));',
  );
  const failed = run(root, "test");
  expect(failed.code, failed.output).toBe(1);
  expect(failed.output).toContain("首个失败");
  expect(failed.output).toContain("test/fixture.test.ts");
  expect(failed.output).toContain("expect(received).toBe(expected)");
  expect(failed.output).not.toContain("detail-lead-");
  const log = /完整日志 (.+)$/m.exec(failed.output)?.[1];
  expect(log).toBeDefined();
  roots.push(log!);
  expect(readFileSync(join(log!, "stderr.log"), "utf8")).toContain("detail-lead-");
});

testRelease(
  "Bun 拒绝零执行，多文件选检只运行所选文件并隔离各自的全局状态",
  () => {
    const root = fixture();
    writeFileSync(
      join(root, "test/fixture.test.ts"),
      'import { test } from "bun:test"; test.skip("未执行", () => {});',
    );
    const skipped = run(root, "test");
    expect(skipped.code, skipped.output).not.toBe(0);
    const selected = (...more: string[]) =>
      Bun.spawnSync(
        [process.execPath, "scripts/bun-release.ts", "--files", "test/fixture.test.ts", ...more],
        { cwd: root },
      );
    expect(selected().exitCode).not.toBe(0);
    // 两份夹具对称写入同一标记，任意执行顺序都能检出跨文件污染。
    for (const name of ["fixture", "second"]) {
      writeFileSync(
        join(root, `test/${name}.test.ts`),
        `import { test, expect } from "bun:test";
         test("${name}", () => {
           expect(Reflect.has(globalThis, "selectedFile")).toBe(false);
           Reflect.set(globalThis, "selectedFile", "${name}");
         });`,
      );
    }
    writeFileSync(
      join(root, "test/unselected.test.ts"),
      'import { test } from "bun:test"; test("未选失败", () => { throw new Error("不应运行"); });',
    );
    const stable = selected("test/second.test.ts");
    expect(stable.exitCode, stable.stdout.toString() + stable.stderr.toString()).toBe(0);
  },
  10_000,
);
