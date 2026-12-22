// 聚焦标记和浏览器依赖共用的源码扫描。文本只用于排除无关文件，判定仍走语法树。
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

const files = new Bun.Glob("**/*");

export function* testSources(root: string, dir: string, marker: RegExp): Generator<ts.SourceFile> {
  for (const file of files.scanSync({ cwd: join(root, dir), dot: true, onlyFiles: true })) {
    if (!/\.[cm]?[jt]sx?$/.test(file) || /(^|[\\/])node_modules[\\/]/.test(file)) continue;
    const path = `${dir}/${file.replaceAll("\\", "/")}`;
    const text = readFileSync(join(root, path), "utf8");
    // 数值转义与续行直接交给解析器。普通转义去掉反斜杠再筛，避免漏掉 "play\wright"。
    if (!/\\[xu0-7\r\n\u2028\u2029]/.test(text) && !marker.test(text.replaceAll("\\", "")))
      continue;
    yield ts.createSourceFile(path, text, ts.ScriptTarget.Latest);
  }
}
