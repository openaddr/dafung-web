// 浏览器回归退役边界。截图/排查工具可保留,测试目录不启动真实浏览器。
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { testSources } from "./test-source-scan";

export function inspectTestBoundaries(root: string): string[] {
  const issues: string[] = [];
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  for (const field of ["dependencies", "devDependencies"]) {
    if (!(field in pkg)) continue;
    for (const name of ["@playwright/test", "playwright"])
      if (name in pkg[field])
        issues.push(`package.json: 浏览器辅助只需 playwright-core，移除 ${name}`);
  }
  if ("scripts" in pkg)
    for (const [name, command] of Object.entries(pkg.scripts))
      if (name.startsWith("test:e2e") || /playwright(?:-core)?\s+test/.test(String(command)))
        issues.push(`package.json: 浏览器回归入口 ${name} 已退役`);
  for (const name of readdirSync(root))
    if (/^playwright\.config\.[cm]?[jt]s$/.test(name)) issues.push(`${name}: 浏览器测试配置已退役`);
  if (
    existsSync(join(root, "e2e")) &&
    [...new Bun.Glob("**/*").scanSync({ cwd: join(root, "e2e"), onlyFiles: true })].length > 0
  )
    issues.push("e2e/: 常驻浏览器用例目录已退役");

  const browserPackage =
    /@playwright\/test|playwright(?:-core)?|puppeteer(?:-core)?|selenium-webdriver|webdriverio/;
  const browserModule = new RegExp(`^(?:${browserPackage.source})(?:/|$)`);
  const auxiliary = new Set([
    "scripts/shot.mjs",
    "scripts/frame-probe.ts",
    "scripts/cost-probe.ts",
    "scripts/visual-compare.mjs",
    "scripts/mobile-context.ts",
  ]);
  function scan(source: ts.SourceFile): void {
    const path = source.fileName;
    const visit = (node: ts.Node): void => {
      let module: ts.Expression | undefined;
      if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node))
        module = node.moduleSpecifier;
      else if (
        ts.isCallExpression(node) &&
        (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
          (ts.isIdentifier(node.expression) && node.expression.text === "require"))
      )
        module = node.arguments[0];
      if (
        module &&
        ts.isStringLiteralLike(module) &&
        browserModule.test(module.text) &&
        !(module.text === "playwright-core" && auxiliary.has(path))
      )
        issues.push(`${path}: 仅既有单次辅助工具可导入浏览器 ${module.text}`);
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  for (const dir of [
    "apps/client/src",
    "apps/server/src",
    "packages/core/src",
    "packages/core/extensions",
    "scripts",
    "test",
  ]) {
    if (!existsSync(join(root, dir))) continue;
    for (const source of testSources(root, dir, browserPackage)) scan(source);
  }
  return issues;
}

if (import.meta.main) {
  const issues = inspectTestBoundaries(process.cwd());
  if (issues.length > 0) {
    console.error(issues.join("\n"));
    process.exit(1);
  }
  console.log("[test-boundaries] 无常驻浏览器回归入口");
}
