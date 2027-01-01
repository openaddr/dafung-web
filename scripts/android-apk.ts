// Linux 原生 Android 工具链;源码、依赖和编译缓存均留在 Linux 文件系统。
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";

import { prepareMobileSource, assertMobileSource } from "./mobile-source";

interface ApkConfig {
  buildRoot: string;
  bun: string;
  cargoDir: string;
  javaHome: string;
  androidHome: string;
  ndkHome: string;
  buildToolsVersion: string;
  keystore: string;
  certificateSha256: string;
}

function readApkConfig(file: string): ApkConfig {
  const data: unknown = JSON.parse(readFileSync(file, "utf8"));
  if (!data || typeof data !== "object" || Array.isArray(data))
    throw new Error("APK 配置必须是 JSON 对象");
  const fields = [
    "buildRoot",
    "bun",
    "cargoDir",
    "javaHome",
    "androidHome",
    "ndkHome",
    "buildToolsVersion",
    "keystore",
    "certificateSha256",
  ];
  for (const field of fields) {
    if (
      !(field in data) ||
      typeof (data as Record<string, unknown>)[field] !== "string" ||
      !(data as Record<string, string>)[field]
    )
      throw new Error(`APK 配置缺少字符串:${field}`);
  }
  for (const field of Object.keys(data))
    if (!fields.includes(field)) throw new Error(`未知 APK 配置:${field}`);
  const config = data as ApkConfig;
  if (process.platform !== "linux") throw new Error("APK 构建需要 Linux 工具链");
  for (const field of [
    "buildRoot",
    "bun",
    "cargoDir",
    "javaHome",
    "androidHome",
    "ndkHome",
    "keystore",
  ] as const) {
    if (!isAbsolute(config[field])) throw new Error(`${field} 必须是 Linux 绝对路径`);
    config[field] = resolve(config[field]);
    if (config[field].startsWith("/mnt/"))
      throw new Error(`${field} 必须放在 Linux 文件系统,不能使用 Windows 挂载目录`);
    if (field !== "buildRoot" && !existsSync(config[field]))
      throw new Error(`${field} 不存在:${config[field]}`);
  }
  if (!/^\d+\.\d+\.\d+$/.test(config.buildToolsVersion))
    throw new Error("buildToolsVersion 必须显式指定 SDK 版本");
  if (!/^[a-f0-9]{64}$/.test(config.certificateSha256))
    throw new Error("certificateSha256 必须是既有发布证书的 SHA256");
  return config;
}

export function readLocalApkConfig(): ApkConfig {
  return readApkConfig(join(homedir(), ".config", "dafung-web", "apk.json"));
}

const CLIENT_DIR = "apps/client";
const TAURI_DIR = `${CLIENT_DIR}/src-tauri`;

export function buildApk(
  config: ApkConfig,
  commit: string,
  tag: string,
  out: string,
  target: "aarch64" | "x86_64" = "aarch64",
) {
  const startedAt = new Date().toISOString();
  const root = config.buildRoot;
  prepareMobileSource(commit, root, config.bun);
  const tools = join(config.androidHome, "build-tools", config.buildToolsVersion);
  for (const name of ["zipalign", "apksigner", "aapt"])
    if (!existsSync(join(tools, name))) throw new Error(`SDK 工具不存在:${name}`);
  const generated = `${TAURI_DIR}/gen/android/app`;
  for (const relative of [
    `${generated}/build/outputs/apk`,
    `${generated}/build/outputs/bundle`,
    `${generated}/src/main/jniLibs`,
    "tmp/apk-output",
  ]) {
    const file = join(root, relative);
    if (existsSync(file)) rmSync(file, { recursive: true });
  }
  mkdirSync(join(root, "tmp/apk-output"), { recursive: true });
  const apkName = `${tag}-${target}.apk`;
  const unsigned = join(
    root,
    generated,
    "build/outputs/apk/universal/release/app-universal-release-unsigned.apk",
  );
  const aligned = join(root, "tmp/apk-output/aligned.apk");
  const signed = join(root, "tmp/apk-output", apkName);
  const env = {
    ...process.env,
    JAVA_HOME: config.javaHome,
    ANDROID_HOME: config.androidHome,
    NDK_HOME: config.ndkHome,
    ANDROID_NDK_HOME: config.ndkHome,
    GRADLE_OPTS: "-Dorg.gradle.daemon=false",
    PATH: [
      config.cargoDir,
      dirname(config.bun),
      join(config.javaHome, "bin"),
      join(config.androidHome, "platform-tools"),
      process.env.PATH,
    ].join(":"),
  };
  const command = (label: string, argv: string[], output?: string) => {
    console.log(`[apk] ${label}`);
    const result = Bun.spawnSync(argv, {
      cwd: root,
      env,
      stdout: output ? "pipe" : "inherit",
      stderr: "inherit",
    });
    if (result.exitCode !== 0) throw new Error(`${label} 失败:${result.exitCode}`);
    if (output) writeFileSync(join(root, output), result.stdout!);
  };
  command("构建 APK", [
    config.bun,
    "run",
    "--cwd",
    CLIENT_DIR,
    "--bun",
    "tauri",
    "android",
    "build",
    "--apk",
    "--target",
    target,
    "--ci",
  ]);
  command("对齐 APK", [join(tools, "zipalign"), "-f", "4", unsigned, aligned]);
  command("签名", [
    join(tools, "apksigner"),
    "sign",
    "--ks",
    config.keystore,
    "--ks-key-alias",
    "androiddebugkey",
    "--ks-pass",
    "pass:android",
    "--key-pass",
    "pass:android",
    "--out",
    signed,
    aligned,
  ]);
  command(
    "验证签名",
    [join(tools, "apksigner"), "verify", "--verbose", "--print-certs", signed],
    "tmp/apk-output/signature.txt",
  );
  command(
    "核对包信息",
    [join(tools, "aapt"), "dump", "badging", signed],
    "tmp/apk-output/badging.txt",
  );
  assertMobileSource(commit, root);
  const badging = readFileSync(join(root, "tmp/apk-output/badging.txt"), "utf8");
  const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
    version: string;
  };
  const { identifier } = JSON.parse(
    readFileSync(join(root, TAURI_DIR, "tauri.conf.json"), "utf8"),
  ) as { identifier: string };
  const packageLine = /^package: name='([^']+)' versionCode='\d+' versionName='([^']+)'/m.exec(
    badging,
  );
  if (!packageLine || packageLine[1] !== identifier || packageLine[2] !== version)
    throw new Error("APK 包名/版本与固定源码不一致");
  const abi = target === "aarch64" ? "arm64-v8a" : "x86_64";
  const actualAbi = /^native-code: '([^']+)'\s*$/m.exec(badging)?.[1];
  if (actualAbi !== abi) throw new Error(`APK 必须只包含 ${abi} native 库`);
  const signature = readFileSync(join(root, "tmp/apk-output/signature.txt"), "utf8");
  const certificate = /^Signer #1 certificate SHA-256 digest: ([a-f0-9]+)\s*$/m.exec(signature);
  if (!certificate) throw new Error("签名核验未返回证书 SHA256");
  if (certificate[1] !== config.certificateSha256)
    throw new Error("APK 签名证书与既有发布身份不一致");
  const apk = join(out, apkName);
  copyFileSync(signed, apk);
  copyFileSync(join(root, "tmp/apk-output/signature.txt"), join(out, "signature.txt"));
  copyFileSync(join(root, "tmp/apk-output/badging.txt"), join(out, "badging.txt"));
  const bytes = readFileSync(apk);
  const report = {
    commit,
    host: process.platform,
    version,
    identifier,
    apk,
    size: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    certificateSha256: certificate[1],
    startedAt,
    finishedAt: new Date().toISOString(),
  };
  writeFileSync(join(out, "build.json"), `${JSON.stringify(report, null, 2)}\n`);
  return report;
}
