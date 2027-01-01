import { createHash } from "node:crypto";
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { version as androidSource } from "../../apps/client/src-tauri/tauri.conf.json";
import { version as harmonySource } from "../../apps/client/harmony/tauri.conf.json";
import { harmonyVersion } from "../../scripts/harmony-version";
import { publishedHarmonyApp, publishReleaseAssets } from "../../scripts/release";

test("原生版本名共用根声明，升级码跨月递增且拒绝进位重号", () => {
  const client = resolve(import.meta.dir, "../../apps/client");
  const root = resolve(import.meta.dir, "../../package.json");
  expect(resolve(client, "src-tauri", androidSource)).toBe(root);
  expect(resolve(client, "harmony", harmonySource)).toBe(root);
  expect(harmonyVersion("2026.12.999").versionCode).toBeLessThan(
    harmonyVersion("2027.1.0").versionCode,
  );
  expect(() => harmonyVersion("2026.11.1000")).toThrow("无法编码");
  expect(() => harmonyVersion("2026.13.0")).toThrow("无法编码");
});

const TAG = "v2026.11.1";
const VERSION = "2026.11.1";
const COMMIT = "a".repeat(40);
const RELEASES = "repos/openaddr/dafung-web/releases";
const APK = {
  name: "v2026.11.1-aarch64.apk",
  size: 3,
  digest: "sha256:dd37c2d7274f7ea982cb83390c36918fee9ce8889073c44b68cdc00bdb8c3e04",
  browser_download_url: "https://example.test/download/apk",
};
const APP = "v2026.11.1-harmony.app";
const ZIP = "v2026.11.1-harmony.zip";
const ZIP_URL = "https://example.test/download/harmony.zip";
const SERVER = {
  name: "dafung-server-v2026.11.1.tar.gz",
  size: 14,
  digest: "sha256:cb9bd4b731cf502b6eab98c3676d762b401d5cf68b0c846f54dbd10c89daa716",
  browser_download_url: "https://example.test/download/server",
};
const RELEASE_URL = "https://example.test/release/123";
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true });
});

function fixture(local?: string, remote?: string) {
  const root = mkdtempSync(join(tmpdir(), "dafung-release-assets-"));
  roots.push(root);
  const out = join(root, "tmp/release", COMMIT);
  mkdirSync(out, { recursive: true });
  const apk = join(out, APK.name);
  const archive = join(out, SERVER.name);
  const app = join(out, APP);
  writeFileSync(app, "app");
  writeFileSync(apk, "apk");
  writeFileSync(archive, "server archive");
  const writes: string[] = [];
  const versionChecks: { draft: boolean; version: string }[] = [];
  const release = {
    id: 123,
    tag_name: TAG,
    target_commitish: "master",
    draft: true,
    prerelease: false,
    published_at: null as string | null,
    html_url: RELEASE_URL,
    assets: [] as (typeof APK)[],
  };
  let created = remote !== undefined;
  let uploadedAsset = (asset: typeof APK) => asset;
  let afterUpload = () => {};
  let afterPublish = () => {};
  const publicServer = {
    serverBase: "https://example.test",
    version: VERSION,
    downloadUrl: "https://example.test/download",
    checkedAt: "2026-11-01T00:00:00.000Z",
  };
  let verifyPublicServer = async (_version: string) => publicServer;
  const run = (argv: string[]) => {
    const [program, command, endpoint] = argv;
    const method = argv[argv.indexOf("--method") + 1];
    if (program === "jj" && command === "workspace" && endpoint === "root") return root;
    if (program === "git" && command === "tag") {
      if (endpoint === "--list") return local ? TAG : "";
      writes.push("tag");
      local = argv[3];
      return "";
    }
    if (program === "git" && command === "rev-parse") return local || "";
    if (program === "git" && command === "ls-remote") {
      return remote ? `${remote}\trefs/tags/${TAG}` : "";
    }
    if (program === "git" && command === "push") {
      writes.push("push");
      if (remote) throw new Error("远端标签已存在");
      remote = COMMIT;
      return "";
    }
    if (program === "gh" && command === "api") {
      if (endpoint === RELEASES && method === "POST") {
        writes.push("create");
        created = true;
        release.draft = argv.includes("draft=true");
        return JSON.stringify(release);
      }
      if (endpoint === RELEASES) return created ? JSON.stringify(release) : "";
      if (endpoint === `${RELEASES}/${release.id}` && method === "PATCH") {
        writes.push("publish");
        release.draft = false;
        release.published_at = "2026-11-06T10:45:00Z";
        afterPublish();
        return JSON.stringify(release);
      }
      if (endpoint?.startsWith(`https://uploads.github.com/${RELEASES}/${release.id}/assets?`)) {
        const name = new URL(endpoint).searchParams.get("name");
        if (name === APP)
          throw new Error("HTTP 422: name has a file extension that is not allowed");
        const bytes = readFileSync(argv[argv.indexOf("--input") + 1]);
        const asset =
          name === ZIP
            ? {
                name,
                size: bytes.length,
                digest: "sha256:" + createHash("sha256").update(bytes).digest("hex"),
                browser_download_url: ZIP_URL,
              }
            : [APK, SERVER].find((value) => value.name === name);
        if (!asset || release.assets.some((value) => value.name === name)) {
          throw new Error(`意外或重复上传:${name}`);
        }
        writes.push(asset.name);
        release.assets.push(uploadedAsset(asset));
        afterUpload();
        return "";
      }
    }
    throw new Error(`意外的发布命令:${argv.join(" ")}`);
  };
  const apkReport = {
    apk,
    version: VERSION,
    size: APK.size,
    sha256: APK.digest.slice("sha256:".length),
  };
  const harmony = {
    path: app,
    version: VERSION,
    size: 3,
    sha256: createHash("sha256").update("app").digest("hex"),
  };
  return {
    readApp: () => publishedHarmonyApp(VERSION, run),
    saveReport: (delivery: object) =>
      writeFileSync(
        join(out, "report.json"),
        JSON.stringify({ ...apkReport, commit: COMMIT, ...delivery }),
      ),
    writes,
    versionChecks,
    app,
    zip: join(out, ZIP),
    harmony,
    release,
    publicServer,
    uploadAs: (transform: typeof uploadedAsset) => {
      uploadedAsset = transform;
    },
    afterUpload: (callback: () => void) => {
      afterUpload = callback;
    },
    afterPublish: (callback: () => void) => {
      afterPublish = callback;
    },
    verifyWith: (check: typeof verifyPublicServer) => {
      verifyPublicServer = check;
    },
    publish: (draft: boolean, reusedPrepared = false) =>
      publishReleaseAssets(
        TAG,
        apkReport,
        harmony,
        { path: archive, size: SERVER.size, sha256: SERVER.digest.slice("sha256:".length) },
        run,
        COMMIT,
        draft
          ? { draft: true }
          : {
              draft: false,
              reusedPrepared,
              deploy: async () => {
                writes.push("deploy");
              },
              verify: (version) => {
                versionChecks.push({ draft: release.draft, version });
                return verifyPublicServer(version);
              },
            },
      ),
    archive,
  };
}

test("AppTest 拒绝草稿，正式发布后只读取与回执和 GitHub 完全相同的鸿蒙原包", async () => {
  const host = fixture();
  await host.publish(true);
  await expect(host.readApp()).rejects.toThrow("未正式发布");
  const delivery = await host.publish(false);
  host.saveReport(delivery);
  const writes = host.writes.slice();
  const original = await host.readApp();
  expect(original.fileName).toBe(APP);
  expect(original.bytes.toString()).toBe("app");
  writeFileSync(host.app, "bad");
  await expect(host.readApp()).rejects.toThrow("不一致");
  // 即使本地原包与本机记录一起被替换，也必须匹配已公开的 ZIP 内文。
  host.saveReport({
    ...delivery,
    harmony: { ...delivery.harmony, sha256: createHash("sha256").update("bad").digest("hex") },
  });
  await expect(host.readApp()).rejects.toThrow("鸿蒙 ZIP 与签名原包不一致");
  host.saveReport(delivery);
  writeFileSync(host.app, "app");
  host.release.assets = host.release.assets.map((asset) =>
    asset.name === ZIP ? { ...asset, digest: APK.digest } : asset,
  );
  await expect(host.readApp()).rejects.toThrow("不一致");
  expect(host.writes).toEqual(writes);
});

test("草稿只上传鸿蒙 ZIP，解压取得唯一的同名签名原包，内外摘要分开核验", async () => {
  const host = fixture();
  const report = await host.publish(true);
  expect(host.writes).toEqual(["tag", "push", "create", APK.name, ZIP, SERVER.name]);
  expect(Bun.spawnSync(["unzip", "-Z1", host.zip]).stdout.toString().trim()).toBe(APP);
  expect(Bun.spawnSync(["unzip", "-p", host.zip, APP]).stdout).toEqual(readFileSync(host.app));
  const zip = readFileSync(host.zip);
  expect(host.release.draft).toBe(true);
  expect(host.versionChecks).toEqual([]);
  expect(report).toEqual({
    releaseUrl: RELEASE_URL,
    publishedAt: null,
    downloadUrl: APK.browser_download_url,
    harmony: {
      ...host.harmony,
      archive: {
        path: host.zip,
        downloadUrl: ZIP_URL,
        size: zip.length,
        sha256: createHash("sha256").update(zip).digest("hex"),
      },
    },
    serverArchive: {
      path: host.archive,
      size: SERVER.size,
      sha256: SERVER.digest.slice("sha256:".length),
      downloadUrl: SERVER.browser_download_url,
    },
  });
});

test("要求公开时，远端服务端包摘要核对失败的 Release 保留为草稿", async () => {
  const host = fixture();
  host.uploadAs((asset) => (asset.name === SERVER.name ? { ...asset, digest: APK.digest } : asset));
  await expect(host.publish(false)).rejects.toThrow("远端 Release 资产与本地文件不一致");
  expect(host.release.draft).toBe(true);
  expect(host.writes).toEqual(["tag", "push", "create", APK.name, ZIP, SERVER.name]);
});

test("公共服务器版本与 APK 不一致时，三项资产保留在草稿", async () => {
  const host = fixture();
  host.verifyWith(async () => {
    throw new Error("公共服务器仍在运行 2026.11.0");
  });
  await expect(host.publish(false)).rejects.toThrow("公共服务器仍在运行 2026.11.0");
  expect(host.release.draft).toBe(true);
  expect(host.release.assets).toHaveLength(3);
  expect(host.writes).toEqual(["tag", "push", "create", APK.name, ZIP, SERVER.name, "deploy"]);
});

test("同一提交重试补齐缺少资产，核对公服与 APK 同版后公开", async () => {
  const host = fixture(COMMIT, COMMIT);
  host.release.assets = [APK, SERVER];
  const report = await host.publish(false);
  expect(report.downloadUrl).toBe(APK.browser_download_url);
  expect(report.publishedAt).toBe("2026-11-06T10:45:00Z");
  expect(report.publicServer).toEqual(host.publicServer);
  expect(host.writes).toEqual([ZIP, "deploy", "publish"]);
  expect(host.versionChecks).toEqual([
    { draft: true, version: VERSION },
    { draft: false, version: VERSION },
  ]);
  expect(host.release.draft).toBe(false);
  await expect(host.publish(false)).rejects.toThrow("已公开发布");
  expect(host.writes).toEqual([ZIP, "deploy", "publish"]);
});

test("预检拦下冲突的标签或草稿资产，发布前拦下被换掉的草稿", async () => {
  const wrongTag = fixture(COMMIT, "b".repeat(40));
  await expect(wrongTag.publish(false)).rejects.toThrow("指向其他提交");
  expect(wrongTag.writes).toEqual([]);

  const badAssets = fixture(COMMIT, COMMIT);
  for (const assets of [
    [APK, SERVER, { ...SERVER, name: "extra.tar.gz" }],
    [APK, { ...SERVER, name: "wrong.tar.gz" }],
    [APK, { ...SERVER, size: SERVER.size + 1 }],
    [{ ...APK, digest: SERVER.digest }, SERVER],
  ]) {
    badAssets.release.assets = assets;
    await expect(badAssets.publish(false)).rejects.toThrow("远端 Release 资产");
    expect(badAssets.writes).toEqual([]);
  }

  const replaced = fixture(COMMIT, COMMIT);
  replaced.release.assets = [APK];
  replaced.afterUpload(() => {
    replaced.release.id += 1;
  });
  await expect(replaced.publish(false)).rejects.toThrow("草稿身份发生变化");
  expect(replaced.release.draft).toBe(true);
  expect(replaced.writes).toEqual([ZIP]);
});

test("签名核验后记录的摘要用于发布，服务端包被改写时不上传", async () => {
  const host = fixture(COMMIT, COMMIT);
  writeFileSync(host.archive, "modified archive");
  await expect(host.publish(false)).rejects.toThrow("交付前资产内容发生变化");
  expect(host.writes).toEqual([]);
});

test("公开请求已生效但丢失响应时，只读补验资产与公服版本", async () => {
  const host = fixture(COMMIT, COMMIT);
  await host.publish(true);
  host.writes.length = 0;
  host.afterPublish(() => {
    throw new Error("发布响应丢失");
  });
  await expect(host.publish(false)).rejects.toThrow("发布响应丢失");
  expect(host.release.draft).toBe(false);
  await expect(host.publish(false)).rejects.toThrow("已公开发布");
  await expect(host.publish(true, true)).rejects.toThrow("已公开发布");
  const resumed = await host.publish(false, true);
  expect(resumed.serverArchive.downloadUrl).toBe(SERVER.browser_download_url);
  expect(resumed.publishedAt).toBe("2026-11-06T10:45:00Z");
  expect(resumed.publicServer).toEqual(host.publicServer);
  expect(host.versionChecks.at(-1)).toEqual({ draft: false, version: VERSION });
  host.release.assets = [APK];
  await expect(host.publish(false, true)).rejects.toThrow("远端 Release 资产缺失");
  expect(host.writes).toEqual(["deploy", "publish"]);
});

test("鸿蒙版本不一致或文件被替换时，打标签和上传都不能发生", async () => {
  const wrong = fixture();
  wrong.harmony.version = "1.0.0";
  await expect(wrong.publish(false)).rejects.toThrow("鸿蒙");
  expect(wrong.writes).toEqual([]);
  const replaced = fixture();
  writeFileSync(replaced.app, "bad");
  await expect(replaced.publish(false)).rejects.toThrow("交付前资产内容发生变化");
  expect(replaced.writes).toEqual([]);
});

test("已公开的同版 Release 缺鸿蒙包时拒绝按成功续跑", async () => {
  const host = fixture(COMMIT, COMMIT);
  host.release.assets = [APK, SERVER];
  host.release.draft = false;
  host.release.published_at = "2026-11-06T10:45:00Z";
  await expect(host.publish(false, true)).rejects.toThrow("资产缺失");
  expect(host.writes).toEqual([]);
});
