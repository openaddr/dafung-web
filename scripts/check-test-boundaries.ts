// 浏览器回归退役边界。截图/排查工具可保留,测试目录不启动真实浏览器。
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { testSources } from "./test-source-scan";

export function inspectTestBoundaries(root: string): string[] {
  const issues: string[] = [];
  const browser = "scripts/browser";
  for (const dir of ["", browser]) {
    const manifest = join(dir, "package.json");
    const pkg = JSON.parse(readFileSync(join(root, manifest), "utf8"));
    for (const field of ["dependencies", "devDependencies", "optionalDependencies"]) {
      if (!(field in pkg)) continue;
      for (const name of ["@playwright/test", "playwright", "playwright-core"]) {
        if (dir === browser && name === "playwright-core" && field === "devDependencies") continue;
        if (name in pkg[field])
          issues.push(
            `${manifest}: 仅浏览器辅助包的开发依赖允许使用 playwright-core，请移除 ${name}`,
          );
      }
    }
    if ("scripts" in pkg)
      for (const [name, command] of Object.entries(pkg.scripts))
        if (name.startsWith("test:e2e") || /playwright(?:-core)?\s+test/.test(String(command)))
          issues.push(`${manifest}: 浏览器回归入口 ${name} 已退役`);
    for (const name of readdirSync(join(root, dir)))
      if (/^playwright\.config\.[cm]?[jt]s$/.test(name))
        issues.push(`${join(dir, name)}: 浏览器测试配置已退役`);
  }
  if (
    existsSync(join(root, "e2e")) &&
    [...new Bun.Glob("**/*").scanSync({ cwd: join(root, "e2e"), onlyFiles: true })].length > 0
  )
    issues.push("e2e/: 常驻浏览器用例目录已退役");

  const browserPackage =
    /@playwright\/test|playwright(?:-core)?|puppeteer(?:-core)?|selenium-webdriver|webdriverio/;
  const browserModule = new RegExp(`^(?:${browserPackage.source})(?:/|$)`);
  const auxiliary = new Set([
    "scripts/browser/shot.ts",
    "scripts/browser/frame-probe.ts",
    "scripts/browser/cost-probe.ts",
    "scripts/browser/visual-compare.ts",
    "scripts/browser/mobile-context.ts",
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
