import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { RELEASE_TAG } from "./server-release-archive";

const CHECKSUM = "sha256";

function verifyApk(path: string, sha256: string): void {
  const status = lstatSync(path);
  if (!status.isFile() || status.size === 0) throw new Error(`APK 必须是非空普通文件:${path}`);
  if (createHash("sha256").update(readFileSync(path)).digest("hex") !== sha256) {
    throw new Error(`APK SHA-256 不符:${path}`);
  }
}

function retainedChecksum(directory: string, tag: string): string {
  if (!lstatSync(directory, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error(`缺少 ${tag} 的下载包，请先用 stage-apk 暂存已签名 APK:${directory}`);
  }
  const sha256 = readFileSync(join(directory, CHECKSUM), "utf8").trim();
  verifyApk(join(directory, `${tag}-aarch64.apk`), sha256);
  return sha256;
}

export function assertRetainedApk(apks: string, tag: string): void {
  if (lstatSync(apks, { throwIfNoEntry: false })) retainedChecksum(join(apks, tag), tag);
}

export function stageServerApk(
  apks: string,
  { tag, apk, sha256 }: { tag: string; apk: string; sha256: string },
): void {
  const filename = `${tag}-aarch64.apk`;
  if (!RELEASE_TAG.test(tag) || basename(apk) !== filename || !/^[a-f0-9]{64}$/.test(sha256)) {
    throw new Error(`APK 文件名、发版标签或 SHA-256 无效:${apk}`);
  }
  if (!statSync(apks, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error(`APK 下载目录未配置:${apks}`);
  }
  if (!lstatSync(apk).isFile()) throw new Error(`APK 必须是普通文件:${apk}`);

  const destination = join(apks, tag);
  const staging = mkdtempSync(join(apks, ".upload-"));
  try {
    const stagedApk = join(staging, filename);
    copyFileSync(apk, stagedApk);
    verifyApk(stagedApk, sha256);
    if (lstatSync(destination, { throwIfNoEntry: false })) {
      if (retainedChecksum(destination, tag) !== sha256) {
        throw new Error(`同一发版号的下载包摘要不同:${destination}`);
      }
      return;
    }
    chmodSync(stagedApk, 0o644);
    writeFileSync(join(staging, CHECKSUM), `${sha256}\n`, { mode: 0o600 });
    chmodSync(staging, 0o755);
    renameSync(staging, destination);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}
