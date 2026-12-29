import { cpSync, rmSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import {
  SOUND_EVENTS,
  soundClipsFor,
  soundClipUrl,
  soundAssetUrl,
} from "../apps/client/src/app/fx/sound-clips";
import { auditionRecordingFiles } from "../apps/client/src/app/screens/sound/sound-catalog";
import clientAssets from "../apps/client/asset-plugin";
import { CLIENT_DIR } from "./dist-freshness";
import { readPackagedMaps } from "./packaged-maps";

const assets = resolve(CLIENT_DIR, "public");
const entry = join(assets, "index.html");
const outdir = resolve(CLIENT_DIR, "dist");
rmSync(outdir, { recursive: true, force: true });
// Ogg 按对局和试听目录复制，混音用的原始录音只留在仓库。
const audio = join(assets, "assets/audio") + sep;
cpSync(assets, outdir, {
  recursive: true,
  filter: (path) => path !== entry && !(path.startsWith(audio) && path.endsWith(".ogg")),
});
const sounds = new Set([
  ...SOUND_EVENTS.flatMap(soundClipsFor).map(soundClipUrl),
  ...auditionRecordingFiles().map(soundAssetUrl),
]);
for (const url of sounds) cpSync(join(assets, url), join(outdir, url));

const maps = resolve("packages/core/maps");
for (const file of readPackagedMaps(maps).files) {
  await Bun.write(join(outdir, "maps", file), Bun.file(join(maps, file)));
}

const { metafile } = await Bun.build({
  entrypoints: [entry, join(CLIENT_DIR, "src/app/screens/game/match.css")],
  root: process.cwd(),
  outdir,
  target: "browser",
  minify: true,
  splitting: true,
  minChunkSize: 16384,
  metafile: true,
  publicPath: "/",
  external: ["./assets/*", "./fonts/*"],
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
  plugins: [clientAssets],
});
for (const path of Object.keys(metafile!.inputs)) {
  if (/^(?:\.\/)?(apps\/server|scripts)\//.test(path.replaceAll("\\", "/")))
    throw new Error(`客户端构建引入宿主或仓库工具代码:${path}`);
}
