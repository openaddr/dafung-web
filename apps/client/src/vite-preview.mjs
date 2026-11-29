import { statSync } from "node:fs";
import { resolve } from "node:path";
import { preview } from "vite";

function isFile(path) {
  return statSync(path, { throwIfNoEntry: false })?.isFile() === true;
}

export async function previewClient(workspaceRoot, port) {
  const repoRoot = resolve(workspaceRoot);
  const clientRoot = resolve(repoRoot, "apps/client");
  let root;
  if (isFile(resolve(clientRoot, "vite.config.ts"))) root = clientRoot;
  else if (isFile(resolve(repoRoot, "vite.config.ts"))) root = repoRoot;
  else
    throw new Error(
      `Vite 预览找不到 ${repoRoot} 中的 apps/client/vite.config.ts 或 vite.config.ts`,
    );

  const outDir = resolve(root, "dist");
  const index = resolve(outDir, "index.html");
  if (!isFile(index)) throw new Error(`Vite 预览缺少构建产物 ${index}，请先运行 bun run build`);

  // 配置文件标识构建布局，预览只提供本机静态服务。
  return preview({
    root,
    configFile: false,
    build: { outDir },
    preview: { port, strictPort: true, host: "localhost", proxy: {} },
  });
}
