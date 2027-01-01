// 正式发版与手动续传共用入口。check 和 plan 不创建回执，也不执行华为写操作。
import { existsSync, mkdirSync, renameSync, rmdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { version } from "../package.json";
import {
  checkInternal,
  MAX_INVITATION_TEST_DAYS,
  publishInternal,
  type Progress,
} from "./apptest-internal";
import { verifyPublicRelease } from "./deploy-vps";
import { checkHarmonyVersion } from "./harmony-version";
import { localConnect } from "./huawei-connect";
import { publishedHarmonyApp } from "./release";

const tag = "v" + version;
const confirmStatus = "可安装状态请在华为后台的内部群组「测试版本」中确认。";

async function main(args: string[]) {
  const [action, selected] = args;
  if (action === "check" && args.length === 1) {
    const { lines } = await checkInternal(localConnect());
    console.log([...lines, confirmStatus].join("\n"));
    return;
  }
  if ((action !== "plan" && action !== "publish") || selected !== tag || args.length !== 2)
    throw new Error(`用法 bun run apptest check | plan ${tag} | publish ${tag}`);

  const dir = join(homedir(), ".local/state/dafung-web/apptest");
  const receipt = join(dir, tag + ".json");
  const app = await publishedHarmonyApp(version);
  const file = { ...app, ...checkHarmonyVersion(app.path) };
  await verifyPublicRelease(version, app.apkSize);
  const api = localConnect();
  console.log(
    `${app.fileName} · SHA-256 ${app.sha256} · 仅内部组 · 默认测试期 ${MAX_INVITATION_TEST_DAYS} 天 · 不发通知、不生成分享链接`,
  );
  if (action === "plan") {
    if (existsSync(receipt)) throw new Error(`已记录过 ${tag}，请用 apptest check 核对`);
    const { lines } = await checkInternal(api, file);
    console.log(lines.join("\n"), "\n预检通过，未上传或提交。");
    return;
  }
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const lock = receipt + ".lock";
  mkdirSync(lock, { mode: 0o700 });
  try {
    const identity = { tag, sha256: app.sha256, ...api.target };
    let previous: Progress | undefined;
    if (existsSync(receipt)) {
      const saved = await Bun.file(receipt).json();
      if (
        !saved ||
        Object.entries(identity).some(([key, value]) => saved[key] !== value) ||
        typeof saved.phase !== "string" ||
        typeof saved.versionId !== "string" ||
        !saved.versionId ||
        ("pkgId" in saved && (typeof saved.pkgId !== "string" || !saved.pkgId))
      )
        throw new Error("回执不完整或与本次发版、原包或内部组不符，请核对华为后台");
      previous = saved;
    }
    let started = previous !== undefined;
    const status = await publishInternal(
      api,
      file,
      (progress) => {
        const entry = JSON.stringify({ ...identity, ...progress, at: new Date() }) + "\n";
        if (!started) {
          writeFileSync(receipt, entry, { flag: "wx", mode: 0o600 });
          started = true;
          console.log(`本次回执 ${receipt}`);
        } else {
          writeFileSync(receipt + ".tmp", entry, { flag: "wx", mode: 0o600 });
          renameSync(receipt + ".tmp", receipt);
        }
        console.log(progress.phase);
      },
      previous,
    );
    console.log(`${tag} · ${api.target.groupName} · ${status}。${confirmStatus}`);
  } finally {
    rmdirSync(lock);
  }
}

if (import.meta.main) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
