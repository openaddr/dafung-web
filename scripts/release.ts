// 统一发版入口。部署并核验公服，公开 GitHub Release 后分发华为 AppTest 内部组。
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { buildApk, readLocalApkConfig } from "./android-apk";
import { buildHarmonyApp } from "./harmony-app";
import { assertMobileSource, withMobileBuildLock } from "./mobile-source";
import { reportCommandResult } from "./command-log";
import {
  buildVpsInstaller,
  deployReleaseServer,
  verifyPublicRelease,
  type PublicServerVerification,
} from "./deploy-vps";

const REPO = "openaddr/dafung-web";
const RELEASES = `repos/${REPO}/releases`;
type Execute = (argv: string[]) => string;
type Fingerprint = { size: number; sha256: string };
type ReleaseAsset = Fingerprint & { path: string };
type HarmonyAsset = ReleaseAsset & { version: string };
interface ReleaseDelivery {
  harmony: HarmonyAsset & { archive: ReleaseAsset & { downloadUrl: string } };
  releaseUrl: string;
  publishedAt: string | null;
  downloadUrl: string;
  serverArchive: ReleaseAsset & { downloadUrl: string };
  publicServer?: PublicServerVerification;
}
type Publication =
  | { draft: true }
  | {
      draft: false;
      reusedPrepared: boolean;
      existingReleaseId?: number;
      deploy: () => Promise<void>;
      verify: (version: string) => Promise<PublicServerVerification>;
    };

interface RemoteRelease {
  id: number;
  tag_name: string;
  html_url: string;
  draft: boolean;
  prerelease: boolean;
  published_at?: string | null;
  assets: { name: string; size: number; digest: string | null; browser_download_url: string }[];
}

function run(argv: string[], cwd = process.cwd()): string {
  const result = Bun.spawnSync(argv, { cwd, stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0)
    throw new Error(
      `${argv.join(" ")} 失败:\n${result.stdout.toString()}${result.stderr.toString()}`,
    );
  return result.stdout.toString().trim();
}

function fingerprint(bytes: Uint8Array) {
  return { size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
}

function assetFingerprint(path: string) {
  return fingerprint(readFileSync(path));
}

function readVerifiedAsset(path: string, expected: Fingerprint, failure: string) {
  const bytes = readFileSync(path);
  if (bytes.length !== expected.size || fingerprint(bytes).sha256 !== expected.sha256)
    throw new Error(failure);
  return bytes;
}

function assertAssetUnchanged(path: string, expected: Fingerprint) {
  return readVerifiedAsset(path, expected, `交付前资产内容发生变化:${path}`);
}

function remoteTagCommit(ref: string, execute: Execute): string | undefined {
  const output = execute(["git", "ls-remote", "origin", ref, `${ref}^{}`]);
  const refs = new Map(
    output.split("\n").map((row) => {
      const [sha, name] = row.split("\t");
      return [name, sha];
    }),
  );
  return refs.get(`${ref}^{}`) ?? refs.get(ref);
}

function releaseForTag(tag: string, execute: Execute): RemoteRelease | undefined {
  const matches = execute([
    "gh",
    "api",
    RELEASES,
    "--hostname",
    "github.com",
    "--paginate",
    "--jq",
    `.[] | select(.tag_name == ${JSON.stringify(tag)}) | @json`,
  ]);
  if (!matches) return undefined;
  const [first, ...others] = matches.split("\n");
  if (!first || others.length) throw new Error(`同一标签有多个远端 Release:${tag}`);
  const remote = JSON.parse(first) as RemoteRelease;
  if (
    !Number.isSafeInteger(remote.id) ||
    remote.id <= 0 ||
    remote.tag_name !== tag ||
    !remote.html_url
  ) {
    throw new Error(`远端 Release 身份不符:${tag}`);
  }
  return remote;
}

function releaseTarget(tag: string, commit: string, execute: Execute, reusePublished = false) {
  const ref = `refs/tags/${tag}`;
  const local = execute(["git", "tag", "--list", tag]) === tag;
  if (local && execute(["git", "rev-parse", "--verify", `${ref}^{commit}`]) !== commit) {
    throw new Error(`本地 ${tag} 指向其他提交`);
  }
  const remoteCommit = remoteTagCommit(ref, execute);
  if (remoteCommit !== undefined && remoteCommit !== commit) {
    throw new Error(`远端 ${tag} 指向其他提交`);
  }
  const release = releaseForTag(tag, execute);
  if (release) {
    if (release.draft === false && !reusePublished) throw new Error(`远端 ${tag} 已公开发布`);
    if (
      typeof release.draft !== "boolean" ||
      release.prerelease !== false ||
      remoteCommit !== commit
    ) {
      throw new Error(`远端 Release 与固定提交不符:${tag}`);
    }
  }
  return { ref, local, remoteCommit, release };
}

type ApkReport = Pick<ReturnType<typeof buildApk>, "apk" | "size" | "sha256" | "version">;

async function verifyHarmonyEntry(zip: Uint8Array, name: string, bytes: Buffer) {
  const entries = await new Bun.Archive(zip, { format: "zip" }).files();
  const entry = entries.get(name);
  if (entries.size !== 1 || !entry || !bytes.equals(await entry.bytes()))
    throw new Error(`鸿蒙 ZIP 与签名原包不一致，应只包含 ${name}`);
}

// GitHub 拒收 .app。固定条目时间，让同一签名原包在中断续传时生成相同的 ZIP。
async function archiveHarmonyApp(tag: string, app: HarmonyAsset) {
  const name = basename(app.path);
  if (`v${app.version}` !== tag || name !== `${tag}-harmony.app`)
    throw new Error(`鸿蒙 APP 版本或包名与发版标签不符:${tag}`);
  const bytes = assertAssetUnchanged(app.path, app);
  const file = new File([bytes], name, { lastModified: Date.UTC(2000, 0, 1) });
  const zip = await new Bun.Archive({ [name]: file }, { format: "zip", compress: "store" }).bytes();
  await verifyHarmonyEntry(zip, name, bytes);
  const path = join(dirname(app.path), `${tag}-harmony.zip`);
  const archive = { path, ...fingerprint(zip) };
  if (!existsSync(path)) {
    const pending = path + ".tmp";
    writeFileSync(pending, zip);
    renameSync(pending, path);
  }
  assertAssetUnchanged(path, archive);
  return { ...app, archive };
}

function releaseAssets(
  tag: string,
  apkReport: ApkReport,
  harmony: HarmonyAsset & { archive: ReleaseAsset },
  serverArchive: ReleaseAsset,
) {
  const apk = { path: apkReport.apk, size: apkReport.size, sha256: apkReport.sha256 };
  if (
    basename(apk.path) !== `${tag}-aarch64.apk` ||
    basename(serverArchive.path) !== `dafung-server-${tag}.tar.gz`
  ) {
    throw new Error(`待交付资产名称与标签不符:${tag}`);
  }
  if (`v${apkReport.version}` !== tag) throw new Error(`APK 版本与发版标签不符:${tag}`);
  if (
    `v${harmony.version}` !== tag ||
    basename(harmony.path) !== `${tag}-harmony.app` ||
    basename(harmony.archive.path) !== `${tag}-harmony.zip`
  ) {
    throw new Error(`鸿蒙 APP 版本或包名与发版标签不符:${tag}`);
  }
  const expectedAssets = new Map(
    [apk, harmony.archive, serverArchive].map((asset) => [basename(asset.path), asset]),
  );
  const verifyAssets = (remote: RemoteRelease): Map<string, string> => {
    const verified = new Map<string, string>();
    for (const asset of remote.assets) {
      const expected = expectedAssets.get(asset.name);
      if (
        !expected ||
        verified.has(asset.name) ||
        asset.size !== expected.size ||
        asset.digest !== `sha256:${expected.sha256}` ||
        !asset.browser_download_url
      ) {
        throw new Error(`远端 Release 资产与本地文件不一致:${asset.name}`);
      }
      verified.set(asset.name, asset.browser_download_url);
    }
    return verified;
  };
  const reportFor = (remote: RemoteRelease) => {
    const verified = verifyAssets(remote);
    const downloadUrl = verified.get(basename(apk.path));
    const archiveUrl = verified.get(basename(serverArchive.path));
    const zipUrl = verified.get(basename(harmony.archive.path));
    if (!downloadUrl || !archiveUrl || !zipUrl) throw new Error(`远端 Release 资产缺失:${tag}`);
    let publishedAt: string | null = null;
    if (!remote.draft) {
      if (
        typeof remote.published_at !== "string" ||
        !Number.isFinite(Date.parse(remote.published_at))
      ) {
        throw new Error("远端 Release 缺少公开发布时间：" + tag);
      }
      publishedAt = remote.published_at;
    }
    return {
      releaseUrl: remote.html_url,
      publishedAt,
      downloadUrl,
      harmony: { ...harmony, archive: { ...harmony.archive, downloadUrl: zipUrl } },
      serverArchive: { ...serverArchive, downloadUrl: archiveUrl },
    };
  };

  return { expectedAssets, verifyAssets, reportFor };
}

// AppTest 只使用本机已正式交付的原包。复用双端发布核验，再把同一份字节交给上传接口。
export async function publishedHarmonyApp(version: string, execute: Execute = run) {
  const tag = "v" + version;
  if (execute(["git", "tag", "--list", tag]) !== tag)
    throw new Error(`本机尚无正式发版标签 ${tag}`);
  const commit = execute(["git", "rev-parse", "--verify", `refs/tags/${tag}^{commit}`]);
  const { release } = releaseTarget(tag, commit, execute, true);
  if (!release || release.draft) throw new Error(`${tag} 未正式发布`);
  const fileName = tag + "-harmony.app";
  const zipName = tag + "-harmony.zip";
  if (!release.assets.some((asset) => asset.name === zipName))
    throw new Error(`${tag} 缺少鸿蒙发布包 ${zipName}`);
  const root = execute(["jj", "workspace", "root", "--name", "default"]);
  const out = join(root, "tmp/release", commit);
  const report = JSON.parse(readFileSync(join(out, "report.json"), "utf8")) as ReturnType<
    typeof buildApk
  > &
    ReleaseDelivery;
  const remote = releaseAssets(tag, report, report.harmony, report.serverArchive).reportFor(
    release,
  );
  const path = join(out, fileName);
  if (
    report.commit !== commit ||
    report.publicServer?.version !== version ||
    report.releaseUrl !== remote.releaseUrl ||
    report.publishedAt !== remote.publishedAt ||
    report.harmony.path !== path ||
    report.harmony.archive.path !== join(out, zipName) ||
    report.harmony.archive.downloadUrl !== remote.harmony.archive.downloadUrl
  )
    throw new Error(`${tag} 与本机正式发布回执不一致`);
  const bytes = readVerifiedAsset(path, report.harmony, `${fileName} 与本机正式发布回执不一致`);
  const archive = report.harmony.archive;
  const zip = readVerifiedAsset(archive.path, archive, `${zipName} 与本机正式发布回执不一致`);
  await verifyHarmonyEntry(zip, fileName, bytes);
  return { path, fileName, bytes, sha256: report.harmony.sha256, apkSize: report.size };
}

export async function publishReleaseAssets(
  tag: string,
  apkReport: ApkReport,
  app: HarmonyAsset,
  serverArchive: ReleaseAsset,
  execute: Execute,
  commit: string,
  publication: Publication,
): Promise<ReleaseDelivery> {
  const harmony = await archiveHarmonyApp(tag, app);
  const { expectedAssets, verifyAssets, reportFor } = releaseAssets(
    tag,
    apkReport,
    harmony,
    serverArchive,
  );
  for (const asset of expectedAssets.values()) assertAssetUnchanged(asset.path, asset);
  const target = releaseTarget(
    tag,
    commit,
    execute,
    !publication.draft && publication.reusedPrepared,
  );
  let release = target.release;
  if (
    !publication.draft &&
    publication.existingReleaseId !== undefined &&
    (!target.local || release?.id !== publication.existingReleaseId)
  )
    throw new Error(`续发时原标签或 Release 身份发生变化:${tag}`);
  if (!publication.draft && release?.draft === false) {
    const report = reportFor(release);
    const publicServer = await publication.verify(apkReport.version);
    return { ...report, publicServer };
  }
  if (release) verifyAssets(release);
  if (!target.local) execute(["git", "tag", tag, commit]);
  if (!target.remoteCommit) {
    // 空 lease 只允许新建，避免并发认领的同名标签被覆盖。
    execute([
      "git",
      "push",
      `--force-with-lease=${target.ref}:`,
      "origin",
      `${commit}:${target.ref}`,
    ]);
  }
  if (remoteTagCommit(target.ref, execute) !== commit) {
    throw new Error(`远端 ${tag} 未指向固定提交`);
  }
  if (!release) {
    if (releaseForTag(tag, execute)) throw new Error(`远端 Release 已被其他发布认领:${tag}`);
    release = JSON.parse(
      execute([
        "gh",
        "api",
        RELEASES,
        "--hostname",
        "github.com",
        "--method",
        "POST",
        "-f",
        `tag_name=${tag}`,
        "-f",
        `target_commitish=${commit}`,
        "-f",
        `name=${tag}`,
        "-F",
        "draft=true",
        "-F",
        "generate_release_notes=true",
      ]),
    ) as RemoteRelease;
  }
  const id = release.id;
  const loadDraft = () => {
    const fresh = releaseTarget(tag, commit, execute).release;
    if (!fresh || fresh.id !== id) throw new Error(`远端 Release 草稿身份发生变化:${tag}`);
    return fresh;
  };

  // 按 Release ID 写入，GitHub 会拒绝重名资产，已核验的文件不重传。
  for (const [name, asset] of expectedAssets) {
    if (!verifyAssets(loadDraft()).has(name)) {
      execute([
        "gh",
        "api",
        `https://uploads.github.com/${RELEASES}/${id}/assets?name=${encodeURIComponent(name)}`,
        "--hostname",
        "github.com",
        "--method",
        "POST",
        "--header",
        name.endsWith(".zip")
          ? "Content-Type: application/zip"
          : "Content-Type: application/octet-stream",
        "--input",
        asset.path,
        "--silent",
      ]);
    }
  }
  for (const asset of expectedAssets.values()) assertAssetUnchanged(asset.path, asset);
  assertAssetUnchanged(app.path, app);
  const draftReport = reportFor(loadDraft());
  if (publication.draft) return draftReport;
  await publication.deploy();
  reportFor(loadDraft());
  await publication.verify(apkReport.version);

  const published = JSON.parse(
    execute([
      "gh",
      "api",
      `${RELEASES}/${id}`,
      "--hostname",
      "github.com",
      "--method",
      "PATCH",
      "-F",
      "draft=false",
    ]),
  ) as RemoteRelease;
  if (
    published.id !== id ||
    published.tag_name !== tag ||
    published.draft !== false ||
    published.prerelease !== false ||
    !published.html_url ||
    remoteTagCommit(target.ref, execute) !== commit
  ) {
    throw new Error(`远端 Release 发布状态不符:${tag}`);
  }
  const report = reportFor(published);
  const publicServer = await publication.verify(apkReport.version);
  return { ...report, publicServer };
}

interface PreparedRelease {
  apk: ReturnType<typeof buildApk>;
  harmony: Awaited<ReturnType<typeof buildHarmonyApp>> & Fingerprint;
  server: Fingerprint;
  installer: Fingerprint;
}

async function prepareRelease(
  config: ReturnType<typeof readLocalApkConfig>,
  commit: string,
  tag: string,
  out: string,
  reuseOnly: boolean,
) {
  const archive = join(out, `dafung-server-${tag}.tar.gz`);
  const installer = join(out, "deploy-server.js");
  const receipt = join(out, "prepared.json");
  const delivery = (prepared: PreparedRelease, reused: boolean) => ({
    report: prepared.apk,
    harmony: prepared.harmony,
    archive: { ...prepared.server, path: archive },
    installer: { ...prepared.installer, path: installer },
    reused,
  });
  if (existsSync(receipt)) {
    const prepared = JSON.parse(readFileSync(receipt, "utf8")) as PreparedRelease;
    if (
      prepared.apk.commit !== commit ||
      `v${prepared.apk.version}` !== tag ||
      prepared.harmony.version !== prepared.apk.version ||
      prepared.harmony.path !== join(out, `${tag}-harmony.app`) ||
      prepared.apk.apk !== join(out, `${tag}-aarch64.apk`) ||
      prepared.apk.certificateSha256 !== config.certificateSha256
    ) {
      throw new Error(`发版缓存与固定提交或签名不一致:${receipt}`);
    }
    assertAssetUnchanged(prepared.apk.apk, prepared.apk);
    assertAssetUnchanged(prepared.harmony.path, prepared.harmony);
    assertAssetUnchanged(archive, prepared.server);
    assertAssetUnchanged(installer, prepared.installer);
    return delivery(prepared, true);
  }
  if (reuseOnly) throw new Error(`${tag} 缺少本地发版回执:${receipt}`);

  // 等两端都结束再释放锁。某端构建失败也不能留下正在写缓存的子进程。
  const [app, apk] = await Promise.allSettled([
    buildHarmonyApp(config, commit, out),
    Promise.resolve().then(() => buildApk(config, commit, tag, out)),
  ]);
  if (app.status === "rejected") throw app.reason;
  if (apk.status === "rejected") throw apk.reason;
  const report = apk.value;
  if (
    report.commit !== commit ||
    app.value.version !== report.version ||
    `v${report.version}` !== tag
  )
    throw new Error("安卓、鸿蒙与发版标签必须同版");
  const harmony = { ...app.value, ...assetFingerprint(app.value.path) };
  console.log("[release] 构建服务端发布包");
  if (
    run([config.bun, "scripts/build-server.ts", "--out-dir", out], config.buildRoot) !== archive
  ) {
    throw new Error(`服务端发布包路径与发版号不符:${archive}`);
  }
  console.log("[release] 构建 VPS 安装器");
  buildVpsInstaller(config.bun, config.buildRoot, installer);
  assertMobileSource(commit, config.buildRoot);
  assertAssetUnchanged(report.apk, report);
  assertAssetUnchanged(harmony.path, harmony);
  const prepared: PreparedRelease = {
    apk: report,
    harmony,
    server: assetFingerprint(archive),
    installer: assetFingerprint(installer),
  };
  const pending = `${receipt}.tmp`;
  writeFileSync(pending, `${JSON.stringify(prepared, null, 2)}\n`);
  renameSync(pending, receipt);
  return delivery(prepared, false);
}

// 仅允许用修复后的发布工具续交已定档的原产物。版本、构建输入和部署程序都不能变。
function checkResumeRange(commit: string, head: string) {
  if (run(["git", "merge-base", commit, head]) !== commit)
    throw new Error(`续发提交 ${commit} 不在当前主线`);
  const changed = run(["git", "diff", "--no-renames", "--name-only", "-z", commit, head]).split(
    "\0",
  );
  const forbidden = changed.filter(
    (path) =>
      path &&
      !path.startsWith("docs/") &&
      !path.startsWith("test/infra/") &&
      ![
        "AGENTS.md",
        "README.md",
        "apps/client/harmony/README.md",
        "scripts/release.ts",
        "scripts/pr-release.ts",
        "scripts/apptest.ts",
        "scripts/apptest-internal.ts",
        "scripts/huawei-connect.ts",
      ].includes(path),
  );
  if (forbidden.length)
    throw new Error(`版本提交之后存在发布流程以外的改动，不能续发：${forbidden.join("、")}`);
}

async function release(): Promise<void> {
  const { values, tokens } = parseArgs({
    options: {
      draft: { type: "boolean" },
      "dry-run": { type: "boolean" },
      "build-only": { type: "boolean" },
      "prepare-only": { type: "boolean" },
      commit: { type: "string" },
      resume: { type: "string" },
    },
    tokens: true,
  });
  const names = tokens.flatMap((token) => (token.kind === "option" ? [token.name] : []));
  if (new Set(names).size !== names.length) throw new Error("发版参数不能重复");
  const { draft = false, commit: fixedCommit, "build-only": buildOnly, "dry-run": dryRun } = values;
  const prepareOnly = values["prepare-only"] === true;
  const { resume } = values;
  if (
    [draft, buildOnly, prepareOnly, fixedCommit !== undefined, resume !== undefined].filter(Boolean)
      .length > 1
  )
    throw new Error("--draft、--build-only、--prepare-only、--commit 与 --resume 互斥");
  const publishing = !buildOnly && !prepareOnly;
  if (fixedCommit !== undefined && !/^[a-f0-9]{40}$/.test(fixedCommit))
    throw new Error("--commit 必须是完整 commit");
  if (resume !== undefined && !/^[a-f0-9]{40}$/.test(resume))
    throw new Error("--resume 必须是完整版本提交");
  const config = readLocalApkConfig();
  if (publishing) {
    if (run(["jj", "workspace", "root"]) !== resolve(import.meta.dir, ".."))
      throw new Error("请从发布入口所在仓库根目录运行");
    if (run(["jj", "workspace", "root", "--name", "default"]) !== process.cwd())
      throw new Error("正式发版只从主树空停靠运行");
    run(["jj", "git", "fetch"]);
  }
  const head = run(["jj", "log", "-r", "@-", "--no-graph", "-T", "commit_id"]);
  if (run(["jj", "log", "-r", "@", "--no-graph", "-T", 'if(empty, "empty", "dirty")']) !== "empty")
    throw new Error("@ 必须为空停靠;先 describe 固定源码,再 jj new 留出停靠层");
  if (
    publishing &&
    head !== run(["jj", "log", "-r", "master@origin", "--no-graph", "-T", "commit_id"])
  )
    throw new Error("发布父提交不是最新 master@origin,先收账对齐");
  if (fixedCommit !== undefined && head !== fixedCommit)
    throw new Error(`预期发版提交 ${fixedCommit}，当前主树停靠 ${head}`);
  if (resume !== undefined) checkResumeRange(resume, head);
  const commit = resume === undefined ? head : resume;
  const pkg = JSON.parse(run(["git", "show", `${commit}:package.json`])) as { version: string };
  if (!/^\d{4}\.[1-9]\d?\.\d+$/.test(pkg.version)) throw new Error(`非法版本:${pkg.version}`);
  const tag = `v${pkg.version}`;
  const releaseOut = resolve("tmp/release", commit);
  const checkTarget = () => {
    const prepared = existsSync(join(releaseOut, "prepared.json"));
    const target = releaseTarget(tag, commit, run, !draft && prepared);
    if (resume !== undefined && (!prepared || !target.local || !target.release))
      throw new Error(`续发 ${tag} 必须保留原标签、GitHub Release 和本地 prepared.json`);
    return target;
  };
  if (publishing) {
    run(["gh", "auth", "status", "--hostname", "github.com"]);
    checkTarget();
  }
  const assets = buildOnly ? "arm64 APK" : "arm64 APK、鸿蒙 ZIP 与服务端发布包";
  console.log(`[release] commit=${commit} tag=${tag};${assets}`);
  if (dryRun) {
    reportCommandResult(`${buildOnly ? "apk" : "release"} · 预检通过 · ${tag} · ${assets}`);
    return;
  }

  const result = await withMobileBuildLock(config.buildRoot, commit, async () => {
    const out = buildOnly ? join(releaseOut, "apk") : releaseOut;
    mkdirSync(out, { recursive: true });
    if (prepareOnly) {
      const local = await prepareRelease(config, commit, tag, out, false);
      const { archive } = await archiveHarmonyApp(tag, local.harmony);
      return `release · 同版构建验证完成 · ${local.report.apk} · ${archive.path} · ${local.archive.path}`;
    }
    let report: ReturnType<typeof buildApk>;
    let publication = "";
    if (buildOnly) {
      report = buildApk(config, commit, tag, out);
    } else {
      const remote = checkTarget().release;
      const prepared = await prepareRelease(
        config,
        commit,
        tag,
        out,
        resume !== undefined || remote?.draft === false,
      );
      report = prepared.report;
      const published = await publishReleaseAssets(
        tag,
        report,
        prepared.harmony,
        prepared.archive,
        run,
        commit,
        draft
          ? { draft: true }
          : {
              draft: false,
              reusedPrepared: prepared.reused,
              existingReleaseId: remote?.id,
              deploy: async () => {
                console.log(`[release] 部署公共服务器 ${tag}`);
                console.log(
                  await deployReleaseServer(tag, {
                    archive: prepared.archive,
                    installer: prepared.installer,
                    apk: { path: report.apk, sha256: report.sha256 },
                  }),
                );
              },
              verify: (version) => verifyPublicRelease(version, report.size),
            },
      );
      assertAssetUnchanged(prepared.harmony.path, prepared.harmony);
      Object.assign(report, published);
      console.log(
        `[release] 鸿蒙 ZIP ${published.harmony.archive.downloadUrl} · SHA-256 ${published.harmony.archive.sha256}`,
      );
      const status = published.publishedAt === null ? "草稿" : `发布于 ${published.publishedAt}`;
      publication = ` · 鸿蒙 ZIP ${published.harmony.archive.path} · ${status} ${published.releaseUrl} · 服务端包 ${prepared.archive.path}`;
      if (published.publicServer) {
        publication += ` · 公共服务器 ${published.publicServer.version} 已核验`;
        console.log(`[release] 公共下载 ${published.publicServer.downloadUrl}`);
      }
      console.log(`[release] ${published.downloadUrl}`);
      console.log(
        `[release] ${published.serverArchive.downloadUrl};SHA256=${published.serverArchive.sha256}`,
      );
    }
    assertAssetUnchanged(report.apk, report);
    const receipt = resolve(out, "report.json");
    const pendingReceipt = `${receipt}.tmp`;
    writeFileSync(pendingReceipt, `${JSON.stringify(report, null, 2)}\n`);
    renameSync(pendingReceipt, receipt);
    // AppTest 从正式回执核对归档和原包。华为失败也要保留已公开的同版资产和回执。
    if (publishing && !draft) {
      try {
        const log = run([process.execPath, "scripts/apptest.ts", "publish", tag]);
        console.log(log);
        publication += ` · AppTest ${log.split("\n").at(-1)}`;
      } catch (error) {
        throw new Error(
          `${tag} 已公开，公服已核验。AppTest 分发未确认，请用 bun run apptest check 核对。\n${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    console.log(`[release] 完成:${report.apk};SHA256=${report.sha256}`);
    return `${buildOnly ? "apk" : "release"} · ${tag} · APK ${report.apk}${publication} · 回执 ${receipt}`;
  });
  reportCommandResult(result);
}

if (import.meta.main) {
  release().catch((error: unknown) => {
    console.error(`[release] ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
