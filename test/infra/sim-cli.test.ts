import { expect, test } from "bun:test";
import { resolve } from "node:path";

const root = resolve(import.meta.dir, "../..");

test("批量模拟拒绝多余的位置参数", () => {
  const result = Bun.spawnSync(
    [process.execPath, "scripts/sim-batch.ts", "1", "1000", "EXTRA", "--map", "guanzhong"],
    { cwd: root, stderr: "pipe" },
  );
  expect(result.exitCode).not.toBe(0);
  expect(result.stderr.toString()).toContain("多余的位置参数 EXTRA");
});

test("单局摘要拒绝重复的席位参数", () => {
  const result = Bun.spawnSync(
    [process.execPath, "scripts/sim-digest.ts", "3001", "--seats", "2", "--seats", "4"],
    { cwd: root, stderr: "pipe" },
  );
  expect(result.exitCode).not.toBe(0);
  expect(result.stderr.toString()).toContain("重复旗标 --seats");
});
