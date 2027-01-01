import { expect, test } from "bun:test";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "../..");

test.skipIf(!process.env.DAFUNG_SLOW)(
  "合入后自动定档，公服核验通过后才公开并分发 AppTest，华为失败可续发同版",
  () => {
    const temp = mkdtempSync(join(tmpdir(), "dafung-pr-release-"));
    try {
      const main = join(temp, "main");
      const delivery = join(temp, "delivery");
      const origin = join(temp, "origin.git");
      const bin = join(temp, "bin");
      const env = { ...process.env, PATH: `${bin}:${process.env.PATH}` };
      const spawn = (cwd: string, ...args: string[]) => Bun.spawnSync(args, { cwd, env });
      const run = (cwd: string, ...args: string[]) => {
        const result = spawn(cwd, ...args);
        expect(result.exitCode, result.stderr.toString()).toBe(0);
        return result.stdout.toString().trim();
      };
      const rev = (cwd: string, revision: string) =>
        run(cwd, "jj", "log", "-r", revision, "--no-graph", "-T", "commit_id");
      mkdirSync(join(main, "scripts"), { recursive: true });
      mkdirSync(bin);
      const configPath = join(temp, "apk.json");
      writeFileSync(
        configPath,
        JSON.stringify({
          buildRoot: join(temp, "build"),
          bun: process.execPath,
          cargoDir: bin,
          javaHome: bin,
          androidHome: bin,
          ndkHome: bin,
          keystore: process.execPath,
          buildToolsVersion: "1.0.0",
          certificateSha256: "f".repeat(64),
        }),
      );
      for (const file of [
        "pr-release.ts",
        "pr-merge-cleanup.ts",
        "release.ts",
        "mobile-source.ts",
        "command-log.ts",
      ])
        cpSync(join(ROOT, "scripts", file), join(main, "scripts", file));
      const deployModule = JSON.stringify(join(ROOT, "scripts/deploy-vps.ts"));
      writeFileSync(
        join(main, "scripts/deploy-vps.ts"),
        `
import { readFileSync } from "node:fs";
import { verifyPublicRelease as verifyNetwork } from ${deployModule};
export { buildVpsInstaller, deployReleaseServer } from ${deployModule};
export function verifyPublicRelease(version, size) {
  return verifyNetwork(version, size, async (url, init) => {
    const path = new URL(url).pathname;
    if (path === "/health") {
      return Response.json({ ok: true, version: readFileSync("tmp/fixture-public-version", "utf8") });
    }
    if (path !== "/download" || init.method !== "HEAD") throw new Error("公网下载检查应读取 HEAD /download");
    const apkVersion = readFileSync("tmp/fixture-public-apk-version", "utf8");
    const { assets } = JSON.parse(readFileSync("tmp/fixture-remote-release.json", "utf8"));
    const apk = assets.find(({ name }) => name.endsWith(".apk"));
    return new Response(null, { headers: {
      "content-disposition": 'attachment; filename="v' + apkVersion + '-aarch64.apk"',
      "content-length": String(apk.size),
      "content-type": "application/vnd.android.package-archive",
    } });
  });
}
`,
      );
      const apkModule = readFileSync(join(ROOT, "scripts/android-apk.ts"), "utf8");
      writeFileSync(
        join(main, "scripts/apk-source.ts"),
        apkModule.replace(
          'join(homedir(), ".config", "dafung-web", "apk.json")',
          JSON.stringify(configPath),
        ),
      );
      // 保留真实源码同步与构建回执。只有独占构建目录会安装打包器所需的依赖。
      writeFileSync(
        join(main, "scripts/android-apk.ts"),
        `
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { syncMobileSource } from "./mobile-source";
import { unlinkSync } from "node:fs";
export * from "./apk-source";
export function buildApk(config, commit, tag, out) {
  unlinkSync(join(out, "harmony-building"));
  syncMobileSource(commit, config.buildRoot);
  const apk = join(out, tag + "-aarch64.apk");
  const bytes = Buffer.from("verified arm64 apk fixture");
  writeFileSync(apk, bytes);
  return { commit, apk, version: tag.slice(1), certificateSha256: config.certificateSha256,
    size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
}
`,
      );
      writeFileSync(
        join(main, "scripts/harmony-app.ts"),
        `
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
export async function buildHarmonyApp(config, commit, out) {
  const marker = join(out, "harmony-building");
  writeFileSync(marker, commit);
  await Bun.sleep(0);
  if (existsSync(marker)) throw new Error("鸿蒙构建结束前安卓没有启动");
  if (!existsSync("tmp/fixture-harmony-signed")) throw new Error("模拟鸿蒙签名失败");
  const path = join(out, "v2026.11.78-harmony.app");
  writeFileSync(path, "verified harmony app fixture");
  return { path, version: "2026.11.78", versionCode: 2026011078, buildVersion: "1" };
}
`,
      );
      writeFileSync(
        join(main, "scripts/build-server.ts"),
        `
import { writeFileSync } from "node:fs";
import { join } from "node:path";
const out = process.argv[process.argv.indexOf("--out-dir") + 1];
const archive = join(out, "dafung-server-v2026.11.78.tar.gz");
writeFileSync(join(out, "release.json"), JSON.stringify({ version: "2026.11.78", bunVersion: Bun.version }));
const result = Bun.spawnSync(["tar", "-czf", archive, "./release.json"], { cwd: out });
if (result.exitCode !== 0) throw new Error(result.stderr.toString());
console.log(archive);
`,
      );
      const appTest = join(main, "tmp/fixture-apptest");
      writeFileSync(
        join(main, "scripts/apptest.ts"),
        `
import { existsSync, writeFileSync } from "node:fs";
import { publishedHarmonyApp } from "./release";
if (process.argv.slice(2).join(" ") !== "publish v2026.11.78") throw new Error("AppTest 参数错误");
const marker = "tmp/fixture-apptest";
const first = !existsSync(marker);
writeFileSync(marker, "called");
const app = await publishedHarmonyApp("2026.11.78");
if (app.bytes.toString() !== "verified harmony app fixture") throw new Error("必须提交正式回执对应的原包");
if (first) throw new Error("模拟华为中断");
console.log("内部组已提交");
`,
      );
      writeFileSync(join(main, "scripts/deploy-server.ts"), 'import "installer-fixture";');
      writeFileSync(join(main, ".gitignore"), "tmp/\n");
      writeFileSync(
        join(main, "package.json"),
        '{"version":"2026.11.77","scripts":{"release":"bun scripts/release.ts"}}\n',
      );
      // 模拟版本 PR 合入。
      writeFileSync(
        join(main, "scripts/pr-merge.ts"),
        String.raw`
const [bookmark, flag, file] = process.argv.slice(2);
if (!/^codex\/release-2026\.11\.78-[a-f0-9]{12}$/.test(bookmark) || flag !== "--expect" || file !== "package.json") throw new Error("版本 PR 参数错误");
const jj = (cwd, ...args) => {
  const p = Bun.spawnSync(["jj", ...args], { cwd });
  if (p.exitCode !== 0) throw new Error(p.stderr.toString());
  return p.stdout.toString().trim();
};
const dir = process.cwd();
const main = jj(dir, "workspace", "root", "--name", "default");
const commit = jj(dir, "log", "-r", bookmark, "--no-graph", "-T", "commit_id");
jj(dir, "bookmark", "move", "master", "--to", commit);
jj(dir, "git", "push", "--bookmark", "master");
jj(dir, "bookmark", "delete", bookmark);
jj(dir, "new", "master");
jj(main, "new", "master");
`,
      );
      writeFileSync(
        join(bin, "ssh"),
        `#!${process.execPath}
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
const tag = "v2026.11.78";
const release = JSON.parse(readFileSync("tmp/fixture-remote-release.json", "utf8"));
if (!release.draft || release.assets.length !== 3) throw new Error("须在三项草稿资产齐备后部署");
const bundle = Buffer.from(await Bun.stdin.arrayBuffer());
const installer = Bun.spawnSync(["tar", "-xOzf", "-", "deploy-server.js"], { stdin: bundle });
if (!installer.stdout.includes("installer from build root")) throw new Error("部署必须复用安装器");
const uploadedDigest = (name) => {
  const asset = release.assets.find((entry) => entry.name === name);
  const uploaded = Bun.spawnSync(["tar", "-xOzf", "-", name], { stdin: bundle });
  if (uploaded.exitCode !== 0) throw new Error(uploaded.stderr.toString());
  const digest = createHash("sha256").update(uploaded.stdout).digest("hex");
  if (asset.digest !== "sha256:" + digest) throw new Error("实际上传的文件与草稿摘要必须相同 " + name);
  return digest;
};
const server = uploadedDigest("dafung-server-" + tag + ".tar.gz");
const apk = uploadedDigest(tag + "-aarch64.apk");
const deployCommand = ["release", tag, Bun.version, "9981", server, apk].map((arg) => "'" + arg + "'").join(" ");
if (!process.argv.at(-1).endsWith(deployCommand)) throw new Error("部署应核对服务器和 APK 的摘要");
writeFileSync("tmp/fixture-deployed-server", tag);
console.log("部署命令已验证");
`,
        { mode: 0o755 },
      );
      writeFileSync(
        join(bin, "gh"),
        `#!${process.execPath}
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
const [verb, endpoint, ...args] = process.argv.slice(2);
const releases = "repos/openaddr/dafung-web/releases";
const tag = "v2026.11.78";
const record = "tmp/fixture-remote-release.json";
const readRecord = () => JSON.parse(readFileSync(record, "utf8"));
const save = (release) => writeFileSync(record, JSON.stringify(release));
if (verb === "auth" && endpoint === "status") process.exit(0);
if (verb !== "api") throw new Error("意外的 gh 命令 " + process.argv.slice(2));
const method = args.includes("--method") ? args[args.indexOf("--method") + 1] : "GET";
if (endpoint === releases && method === "GET") {
  if (existsSync(record)) console.log(JSON.stringify(readRecord()));
} else if (endpoint === releases && method === "POST") {
  if (existsSync(record) || !args.includes("draft=true") || !args.includes("tag_name=" + tag))
    throw new Error("重复创建 Release 或草稿参数有误");
  const initial = { id: 1, tag_name: tag, prerelease: false,
    draft: true, html_url: "https://example.invalid/release", assets: [] };
  save(initial);
  console.log(JSON.stringify(initial));
} else if (endpoint.startsWith("https://uploads.github.com/" + releases + "/1/assets?") && method === "POST") {
  const remote = readRecord();
  const name = new URL(endpoint).searchParams.get("name");
  const apk = name === tag + "-aarch64.apk";
  if (!remote.draft || remote.assets.some((asset) => asset.name === name))
    throw new Error("重复上传资产");
  if (name.endsWith(".app")) throw new Error("HTTP 422: name has a file extension that is not allowed");
  const harmony = name === tag + "-harmony.zip";
  if (!apk && !harmony && !existsSync("tmp/fixture-upload-interrupted")) {
    writeFileSync("tmp/fixture-upload-interrupted", "");
    throw new Error("模拟服务端包上传中断");
  }
  const bytes = readFileSync(args[args.indexOf("--input") + 1]);
  remote.assets.push({ name, size: bytes.length, digest: "sha256:" + createHash("sha256").update(bytes).digest("hex"),
    browser_download_url: apk ? "https://example.invalid/apk" : harmony ? "https://example.invalid/app" : "https://example.invalid/server" });
  save(remote);
} else if (endpoint === releases + "/1" && method === "PATCH") {
  const remote = readRecord();
  if (!remote.draft || remote.assets.length !== 3 || !args.includes("draft=false"))
    throw new Error("草稿发布状态有误");
  remote.draft = false;
  remote.published_at = "2026-11-06T10:45:00Z";
  save(remote);
  console.log(JSON.stringify(remote));
} else throw new Error("意外的 gh 命令 " + process.argv.slice(2));
`,
        { mode: 0o755 },
      );
      run(main, "jj", "git", "init");
      run(main, "jj", "config", "set", "--repo", "user.name", "Fixture");
      run(main, "jj", "config", "set", "--repo", "user.email", "fixture@example.invalid");
      run(main, "jj", "metaedit", "--update-author");
      run(main, "jj", "describe", "-m", "功能已合入");
      run(main, "jj", "bookmark", "set", "master");
      run(main, "git", "init", "--bare", origin);
      run(main, "jj", "git", "remote", "add", "origin", origin);
      run(main, "jj", "git", "push", "--bookmark", "master");
      const feature = rev(main, "master@origin");
      run(main, "jj", "new", feature);
      run(main, "jj", "workspace", "add", "--revision", feature, delivery);

      const flow = [
        process.execPath,
        "-e",
        `import { preparePrRelease } from "./scripts/pr-release"; preparePrRelease()("${feature}");`,
      ];
      run(delivery, "jj", "describe", "-m", "在途任务");
      const occupied = rev(delivery, "@");
      const refused = spawn(delivery, ...flow);
      expect(refused.exitCode).not.toBe(0);
      expect(rev(delivery, "@")).toBe(occupied);
      expect(refused.stderr.toString()).toContain("交付工作区");
      run(delivery, "jj", "new", feature);
      const unsigned = spawn(delivery, ...flow);
      expect(unsigned.exitCode).not.toBe(0);
      expect(unsigned.stderr.toString()).toContain("模拟鸿蒙签名失败");
      expect(run(main, "git", "ls-remote", "origin", "refs/tags/v2026.11.78")).toBe("");
      expect(existsSync(join(main, "tmp/fixture-remote-release.json"))).toBe(false);
      writeFileSync(join(main, "tmp/fixture-harmony-signed"), "ok");
      const missing = spawn(delivery, ...flow);
      expect(missing.exitCode).not.toBe(0);
      expect(missing.stderr.toString()).toContain("installer-fixture");
      expect(run(main, "git", "ls-remote", "origin", "refs/tags/v2026.11.78")).toBe("");
      expect(existsSync(join(main, "tmp/fixture-remote-release.json"))).toBe(false);

      const dependency = join(temp, "build/node_modules/installer-fixture");
      mkdirSync(dependency, { recursive: true });
      writeFileSync(join(dependency, "index.js"), 'console.log("installer from build root");');
      const interrupted = spawn(delivery, ...flow);
      expect(interrupted.exitCode).not.toBe(0);
      expect(interrupted.stderr.toString()).toContain("模拟服务端包上传中断");
      const release = rev(main, "master@origin");
      expect(rev(main, `${release}-`)).toBe(feature);
      expect(run(main, "jj", "diff", "-r", release, "--name-only")).toBe("package.json");
      expect(run(main, "git", "ls-remote", "origin", "refs/tags/v2026.11.78")).toStartWith(release);
      const remotePath = join(main, "tmp/fixture-remote-release.json");
      expect(JSON.parse(readFileSync(remotePath, "utf8")).assets).toHaveLength(2);
      const deployed = join(main, "tmp/fixture-deployed-server");
      const publicVersion = join(main, "tmp/fixture-public-version");
      const publicApkVersion = join(main, "tmp/fixture-public-apk-version");
      const receipt = join(main, "tmp/release", release, "report.json");
      expect(existsSync(deployed)).toBe(false);

      rmSync(dependency, { recursive: true });
      const installer = join(main, "tmp/release", release, "deploy-server.js");
      const original = readFileSync(installer);
      writeFileSync(installer, "changed");
      const modified = spawn(delivery, ...flow);
      expect(modified.exitCode).not.toBe(0);
      expect(modified.stderr.toString()).toContain(`交付前资产内容发生变化:${installer}`);
      expect(JSON.parse(readFileSync(remotePath, "utf8")).assets).toHaveLength(2);
      writeFileSync(installer, original);
      run(main, process.execPath, "run", "release", "--dry-run");
      run(main, process.execPath, "run", "release", "--draft");
      expect(existsSync(appTest)).toBe(false);
      expect(JSON.parse(readFileSync(receipt, "utf8")).publishedAt).toBeNull();
      rmSync(receipt);
      writeFileSync(publicVersion, "2026.11.77");
      const stillOld = spawn(delivery, ...flow);
      expect(stillOld.exitCode).not.toBe(0);
      expect(stillOld.stderr.toString()).toContain("服务器 2026.11.77");
      expect(readFileSync(deployed, "utf8")).toBe("v2026.11.78");
      expect(existsSync(receipt)).toBe(false);
      expect(JSON.parse(readFileSync(remotePath, "utf8"))).toMatchObject({ draft: true });

      writeFileSync(publicVersion, "2026.11.78");
      writeFileSync(publicApkVersion, "2026.11.77");
      const oldApk = spawn(delivery, ...flow);
      expect(oldApk.exitCode).not.toBe(0);
      expect(oldApk.stderr.toString()).toContain("未提供 v2026.11.78-aarch64.apk");
      expect(JSON.parse(readFileSync(remotePath, "utf8"))).toMatchObject({ draft: true });

      writeFileSync(publicApkVersion, "2026.11.78");
      expect(existsSync(appTest)).toBe(false);
      const blocked = spawn(delivery, ...flow);
      expect(blocked.exitCode).not.toBe(0);
      expect(blocked.stderr.toString()).toContain("模拟华为中断");
      expect(blocked.stderr.toString()).toContain("已公开");
      expect(JSON.parse(readFileSync(remotePath, "utf8")).draft).toBe(false);
      expect(JSON.parse(readFileSync(receipt, "utf8")).commit).toBe(release);
      const resumed = run(delivery, ...flow);
      expect(resumed).toContain("内部组已提交");
      expect(resumed).toContain("发布于 2026-11-06T10:45:00Z");
      expect(resumed).toContain("https://example.invalid/apk");
      expect(resumed).toContain("https://example.invalid/app");
      expect(resumed).toContain("https://example.invalid/server");
      expect(resumed).toContain("https://dafung.o-app.cn/download");
      expect(resumed).toContain("2026.11.78 已核验");
      expect(JSON.parse(readFileSync(receipt, "utf8"))).toMatchObject({
        version: "2026.11.78",
        harmony: { version: "2026.11.78", archive: { downloadUrl: "https://example.invalid/app" } },
        publicServer: { version: "2026.11.78", downloadUrl: "https://dafung.o-app.cn/download" },
      });
      expect(run(delivery, ...flow)).toContain("https://example.invalid/server");
      expect(rev(main, "master@origin")).toBe(release);
      const wrongPin = spawn(main, process.execPath, "run", "release", "--commit", feature);
      expect(wrongPin.exitCode).not.toBe(0);
      expect(wrongPin.stderr.toString()).toContain(`预期发版提交 ${feature}`);
      const remote = JSON.parse(readFileSync(remotePath, "utf8"));
      expect(remote.draft).toBe(false);
      remote.assets[1].digest = "sha256:" + "0".repeat(64);
      writeFileSync(remotePath, JSON.stringify(remote));
      const mismatch = spawn(delivery, ...flow);
      expect(mismatch.exitCode).not.toBe(0);
      expect(mismatch.stderr.toString()).toContain("远端 Release 资产与本地文件不一致");

      // 已有同版标签与两份上传回执。修复归档脚本后只能续交原包，不能把新源码放进原标签。
      const advance = (file: string) => {
        writeFileSync(join(main, file), "\n// 新提交\n", { flag: "a" });
        run(main, "jj", "describe", "-m", "修改 " + file);
        run(main, "jj", "bookmark", "move", "master", "--to", "@");
        run(main, "jj", "git", "push", "--bookmark", "master");
        run(main, "jj", "new", "master");
      };
      remote.draft = true;
      remote.published_at = null;
      remote.assets.splice(1, 1);
      writeFileSync(remotePath, JSON.stringify(remote));
      rmSync(receipt);
      rmSync(join(main, "tmp/release", release, "v2026.11.78-harmony.zip"));
      advance("scripts/release.ts");
      const retry = [process.execPath, "run", "release", "--resume", release];
      const recovery = run(main, ...retry);
      expect(recovery).toContain("发布于 2026-11-06T10:45:00Z");
      expect(recovery).toContain("内部组已提交");
      expect(JSON.parse(readFileSync(receipt, "utf8")).commit).toBe(release);
      expect(run(main, "git", "rev-parse", "v2026.11.78")).toBe(release);
      advance("game.ts");
      const unsafe = spawn(main, ...retry);
      expect(unsafe.exitCode).not.toBe(0);
      expect(unsafe.stderr.toString()).toContain("game.ts");
    } finally {
      rmSync(temp, { recursive: true });
    }
  },
  30_000,
);
