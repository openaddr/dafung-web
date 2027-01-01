import { extname } from "node:path";
import { version } from "../package.json";
import project from "../apps/client/harmony/tauri.conf.json";

// 与 Tauri 安卓默认升级码同序，禁止补丁位进位后和下个月重号。
export function harmonyVersion(name: string) {
  const match = /^([1-9]\d{3})\.([1-9]|1[0-2])\.(0|[1-9]\d{0,2})$/.exec(name);
  if (!match) throw new Error(`无法编码移动端版本 ${name}`);
  const versionCode = Number(match[1]) * 1_000_000 + Number(match[2]) * 1000 + Number(match[3]);
  if (versionCode > 2_100_000_000) throw new Error(`超出移动端升级码范围 ${name}`);
  return { version: name, versionCode, buildVersion: "1" };
}

export function checkHarmonyVersion(file: string) {
  if (![".hap", ".app"].includes(extname(file))) throw new Error("请提供鸿蒙 HAP 或 APP 文件路径");
  const pack = file.endsWith(".app");
  const entry = pack ? "pack.info" : "module.json";
  const result = Bun.spawnSync(["unzip", "-p", file, entry], { stderr: "inherit" });
  if (!result.success) throw new Error(`无法读取 ${file} 内的 ${entry}`);
  const manifest = JSON.parse(result.stdout.toString());
  const app = pack ? manifest.summary.app : manifest.app;
  const expected = harmonyVersion(version);
  if (
    app.bundleName !== project.identifier ||
    (pack ? app.version.name : app.versionName) !== version ||
    (pack ? app.version.code : app.versionCode) !== expected.versionCode ||
    (pack ? app.version.build : app.buildVersion) !== expected.buildVersion
  ) {
    throw new Error(`${entry} 中的包名、发版号、升级码或构建号与 ${version} 不一致`);
  }
  return expected;
}

if (import.meta.main) {
  const file = process.argv[2];
  if (!file) throw new Error("缺少鸿蒙包路径");
  const { versionCode, buildVersion } = checkHarmonyVersion(file);
  console.log(`鸿蒙版本已核对 ${project.identifier} ${version} (${versionCode}_${buildVersion})`);
}
