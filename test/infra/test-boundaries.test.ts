// 测试体系边界:允许单次浏览器辅助工具,拒绝常驻浏览器回归。临时小目录,毫秒级。
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspectTestBoundaries } from "../../scripts/check-test-boundaries";

const roots: string[] = [];
function fixture(): string {
  const root = mkdtempSync(join(tmpdir(), "dafung-test-boundaries-"));
  roots.push(root);
  mkdirSync(join(root, "test"));
  writeFileSync(join(root, "package.json"), JSON.stringify({ scripts: {}, devDependencies: {} }));
  return root;
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true });
});

test("Bun 与组件测试、浏览器辅助工具和文档字符串不误拒绝", () => {
  const root = fixture();
  const browser = join(root, "scripts/browser");
  mkdirSync(join(browser, "node_modules/playwright-core"), { recursive: true });
  writeFileSync(
    join(browser, "package.json"),
    JSON.stringify({ devDependencies: { "playwright-core": "1" } }),
  );
  writeFileSync(join(browser, "shot.ts"), 'import { chromium } from "playwright-core";');
  writeFileSync(
    join(browser, "node_modules/playwright-core/index.js"),
    'require("playwright-core");',
  );
  writeFileSync(
    join(root, "test/example.test.ts"),
    'import { test } from "bun:test"; const text = "playwright"; // import x from "playwright"',
  );
  expect(inspectTestBoundaries(root)).toEqual([]);
});

test("浏览器回归依赖、配置、目录与测试内浏览器导入均被拒绝", () => {
  const root = fixture();
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({
      scripts: { "test:e2e": "playwright test" },
      devDependencies: { "@playwright/test": "1", playwright: "1", "playwright-core": "1" },
    }),
  );
  writeFileSync(join(root, "playwright.config.ts"), "export default {};");
  mkdirSync(join(root, "e2e"));
  writeFileSync(join(root, "e2e/flow.spec.ts"), "// 常驻浏览器回归");
  writeFileSync(join(root, "test/browser.test.ts"), 'import { chromium } from "playwright";');
  writeFileSync(join(root, "test/types.ts"), 'import type { Page } from "playwright-core";');
  writeFileSync(join(root, "test/reexport.ts"), 'export * from "puppeteer-core";');
  writeFileSync(join(root, "test/escaped.cjs"), 'require("playwri\\x67ht");');
  writeFileSync(join(root, "test/identity.cjs"), 'require("play\\wright");');
  writeFileSync(join(root, "test/literal.ts"), "await import(`playwright`);");
  mkdirSync(join(root, "scripts/browser"), { recursive: true });
  writeFileSync(
    join(root, "scripts/browser/package.json"),
    JSON.stringify({ dependencies: { playwright: "1" } }),
  );
  writeFileSync(
    join(root, "scripts/browser-regression.ts"),
    'const browser = await import("playwright");',
  );
  const issues = inspectTestBoundaries(root).join("\n");
  for (const marker of [
    "@playwright/test",
    "移除 playwright",
    "移除 playwright-core",
    "scripts/browser/package.json",
    "test:e2e",
    "playwright.config.ts",
    "e2e/",
    "test/browser.test.ts",
    "test/types.ts",
    "test/reexport.ts",
    "test/escaped.cjs",
    "test/identity.cjs",
    "test/literal.ts",
    "scripts/browser-regression.ts",
  ])
    expect(issues).toContain(marker);
});
