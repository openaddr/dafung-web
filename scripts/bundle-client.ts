import { cpSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import tailwind from "bun-plugin-tailwind";
import { CLIENT_DIR } from "./dist-freshness";
import { readPackagedMaps } from "./packaged-maps";

const assets = resolve(CLIENT_DIR, "public");
const entry = join(assets, "index.html");
const outdir = resolve(CLIENT_DIR, "dist");
rmSync(outdir, { recursive: true, force: true });
cpSync(assets, outdir, { recursive: true, filter: (path) => path !== entry });
const maps = resolve("packages/core/maps");
for (const file of readPackagedMaps(maps).files) {
  await Bun.write(join(outdir, "maps", file), Bun.file(join(maps, file)));
}

const { metafile } = await Bun.build({
  entrypoints: [entry],
  root: process.cwd(),
  outdir,
  target: "browser",
  minify: true,
  splitting: true,
  sourcemap: "linked",
  metafile: true,
  publicPath: "/",
  external: ["./assets/*", "./fonts/*", "/assets/*", "/fonts/*"],
  naming: {
    entry: "[name].[ext]",
    chunk: "bundles/[name]-[hash].[ext]",
    asset: "bundles/[name]-[hash].[ext]",
  },
  define: {
    "import.meta.env.DEV": "false",
    "import.meta.env.PROD": "true",
    "process.env.NODE_ENV": '"production"',
  },
  plugins: [tailwind],
});
for (const path of Object.keys(metafile!.inputs)) {
  if (/^(?:\.\/)?(apps\/server|scripts)\//.test(path.replaceAll("\\", "/")))
    throw new Error(`客户端构建引入宿主或仓库工具代码:${path}`);
}

// Bun 1.5 将懒加载屏的样式并入入口，同时另写一份未引用的副本。只移除逐字相同的副本。
const outputs = Object.entries(metafile!.outputs);
const entryCss = outputs.find(
  ([, info]) => info.entryPoint?.endsWith("index.html") && info.cssBundle,
)?.[1].cssBundle;
if (entryCss) {
  const main = await Bun.file(join(outdir, entryCss)).text();
  for (const [name] of outputs) {
    if (name === entryCss || !name.endsWith(".css")) continue;
    const path = join(outdir, name);
    const css = (await Bun.file(path).text()).split("/*# sourceMappingURL")[0].trim();
    if (!main.includes(css)) throw new Error(`入口样式缺少 ${name}`);
    rmSync(path);
    rmSync(path + ".map");
  }
}
