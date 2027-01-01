// 使用公共客户端构建，仅在鸿蒙副本中处理 ArkWeb 的资源和窗口差异。
import { copyFileSync, cpSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { Theme } from "@dafung/core/engine/theme";
import { harmonyVersion } from "./harmony-version";
import { version } from "../package.json";
import project from "../apps/client/harmony/tauri.conf.json";

const root = resolve(import.meta.dir, "..");
const shell = resolve(root, "apps/client/harmony");
const gen = resolve(shell, "gen/ohos");
const entry = resolve(gen, "entry/src/main");
const appPack = process.argv.includes("--app");

function run(cwd: string, ...cmd: string[]) {
  const result = Bun.spawnSync(cmd, { cwd, stdout: "inherit", stderr: "inherit" });
  if (!result.success) throw new Error(`构建失败 ${cmd.join(" ")} (${result.exitCode})`);
}

function writeConfig(path: string, data: unknown) {
  writeFileSync(path, JSON.stringify(data, null, 2) + "\n");
}

// 只处理鸿蒙壳自己的副本，避免污染安卓打包复用的 dist 和构建回执。
function prepareAssets() {
  const out = resolve(shell, "dist");
  if (existsSync(out)) rmSync(out, { recursive: true });
  cpSync(resolve(shell, "../dist"), out, { recursive: true });
  const files: Record<string, string> = {};
  for (const path of new Bun.Glob("assets/audio/**/*.{ogg,mp3}").scanSync(out)) {
    files["/" + path] = "/" + path;
  }
  // 这段升级拟音的最后一包没有 PTS。ArkWeb 拒绝解复用，提前解码成 PCM 保持采样率和时长。
  const clip = "wood_falling_02";
  const directory = "assets/audio/playback";
  const ffmpeg = process.env.DAFUNG_FFMPEG === undefined ? "ffmpeg" : process.env.DAFUNG_FFMPEG;
  run(
    resolve(out, directory),
    ffmpeg,
    "-v",
    "error",
    "-i",
    clip + ".ogg",
    "-c:a",
    "pcm_s16le",
    clip + ".wav",
  );
  files[`/${directory}/${clip}.ogg`] = `/${directory}/${clip}.wav`;
  writeConfig(resolve(out, "arkweb-media.json"), files);
}

// 发行版号与安卓、公服共用。
function preparePhone() {
  const { versionCode, buildVersion } = harmonyVersion(version);
  // 发版每次从模板重建工程，Hvigor 守护进程若保留上次的工作目录会在下次原生编译时报 ENOENT。
  const hvigorFile = resolve(gen, "hvigor/hvigor-config.json5");
  const hvigor = Bun.JSON5.parse(readFileSync(hvigorFile, "utf8")) as {
    execution: { daemon: boolean };
  };
  hvigor.execution.daemon = false;
  writeConfig(hvigorFile, hvigor);
  const appFile = resolve(gen, "AppScope/app.json5");
  const app = JSON.parse(readFileSync(appFile, "utf8"));
  if (app.app.bundleName !== project.identifier) throw new Error("鸿蒙工程包名与 Tauri 配置不一致");
  app.app.versionName = version;
  app.app.versionCode = versionCode;
  app.app.buildVersion = buildVersion;
  app.app.icon = "$media:dafung";
  writeConfig(appFile, app);
  const file = resolve(entry, "module.json5");
  const mod = JSON.parse(readFileSync(file, "utf8"));
  mod.module.deviceTypes = ["phone", "tablet"];
  const ability = mod.module.abilities[0];
  if (ability.name !== "EntryAbility") throw new Error("上游模板已更改入口");
  ability.orientation = "auto_rotation_landscape";
  ability.icon = "$media:dafung";
  ability.startWindowIcon = "$media:dafung";
  writeConfig(file, mod);
  const icon = resolve(
    root,
    "apps/client/src-tauri/gen/android/app/src/main/res/mipmap-xxxhdpi/ic_launcher.png",
  );
  for (const dir of [resolve(gen, "AppScope"), entry]) {
    copyFileSync(icon, resolve(dir, "resources/base/media/dafung.png"));
  }
  const title = { string: [{ name: "app_name", value: project.productName }] };
  writeConfig(resolve(gen, "AppScope/resources/base/element/string.json"), title);
  writeConfig(resolve(entry, "resources/base/element/string.json"), {
    string: ["module_desc", "EntryAbility_desc", "EntryAbility_label"].map((name) => ({
      name,
      value: project.productName,
    })),
  });
  const color =
    "#" + [Theme.bg.r, Theme.bg.g, Theme.bg.b].map((v) => v.toString(16).padStart(2, "0")).join("");
  for (const mode of ["base", "dark"]) {
    writeConfig(resolve(entry, "resources", mode, "element/color.json"), {
      color: [{ name: "start_window_background", value: color }],
    });
  }
  copyFileSync(
    resolve(shell, "EntryAbility.ets"),
    resolve(entry, "ets/entryability/EntryAbility.ets"),
  );
  for (const file of ["Index.ets", "DiagnosticSave.ets"]) {
    copyFileSync(resolve(shell, file), resolve(entry, "ets/pages", file));
  }
}

// @ohos-rs/ability 0.4.0-beta.0 的 WebBuilder 没有暴露存储开关或控制器。
// 只修改此工程的安装副本。去掉本次补丁后校验原文，避免复用旧的窗口接口。
function prepareArkWeb() {
  const file = resolve(
    gen,
    "entry/oh_modules/@ohos-rs/ability/src/main/ets/webview/DefaultWebview.ets",
  );
  const src = readFileSync(file, "utf8");
  const storage = "\n    .domStorageAccess(true)";
  const attach = '\n      AppStorage.setOrCreate("dafung.controller", ctrl);';
  // 须在首次 loadUrl 之前注册，页面才能直接调用。
  const diagnostic =
    '\n      ctrl.registerJavaScriptProxy(AppStorage.get<object>("dafung.diagnostic")!, "DafungDiagnostic", ["save"]);';
  const original = src.replace(storage, "").replace(attach, "").replace(diagnostic, "");
  if (
    new Bun.CryptoHasher("sha256").update(original).digest("hex") !==
    "8c412c80e01748bbed24896239e8f1ccc5c354143820b2567c5b49af6029c14a"
  ) {
    throw new Error(
      "ArkWeb 适配库与预期不符，请按 apps/client/harmony/README.md「本地重建」核对安装副本",
    );
  }
  const patched = original
    .replace(".javaScriptAccess(data?.javascriptEnable)", (s) => s + storage)
    .replace("const ctrl = data.controller;", (s) => s + attach + diagnostic);
  if (src !== patched) writeFileSync(file, patched);
}

run(root, process.execPath, "run", "build:client");
prepareAssets();
if (!existsSync(gen))
  run(shell, "cargo", "tauri", "ohos", "init", "--ci", "--skip-targets-install");
preparePhone();
run(gen, "ohpm", "install");
prepareArkWeb();
const build = ["cargo", "tauri", "ohos", "build", "--target", "aarch64", "--ci"];
if (appPack) {
  // Tauri CLI 已先构建 release 库。模板的 IDE 钩子会再次按 debug 构建并覆盖它，
  // 单独运行 assembleApp 时还会尝试连接已退出的 CLI。仅本次打包停用这个重复钩子。
  const hook = resolve(gen, "entry/hvigorfile.ts");
  const original = readFileSync(hook, "utf8");
  if (!original.includes("plugins:[tauriPlugin()]")) throw new Error("请复核 Tauri 的 Hvigor 插件");
  try {
    writeFileSync(hook, original.replace("plugins:[tauriPlugin()]", "plugins:[]"));
    run(shell, ...build);
    run(
      gen,
      "hvigorw",
      "--mode",
      "project",
      "-p",
      "product=default",
      "-p",
      "buildMode=release",
      "assembleApp",
      "--no-daemon",
    );
    const lib = "libdafung.so";
    run(
      shell,
      "cmp",
      resolve(shell, "target/aarch64-unknown-linux-ohos/release", lib),
      resolve(gen, "entry/libs/arm64-v8a", lib),
    );
  } finally {
    writeFileSync(hook, original);
  }
} else {
  run(shell, ...build, "--debug");
}
