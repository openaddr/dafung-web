// PR 收口:核基线与文件集 → 一次检查 → push → 开 PR → squash → 定点收账。
// 用法与恢复条件见 docs/how-to/开发与测试.md「版本协作」。
import { existsSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { parseArgs } from "node:util";
import { reportCommandResult } from "./command-log";
import { cleanupMerged, mainWorkspace, workspaceStatus } from "./pr-merge-cleanup";
import { checksFor } from "./pr-merge-checks";
import { runPrChecks } from "./pr-merge-receipts";

const repo = "openaddr/dafung-web";
const repoFlag = ["-R", repo];
const pullPrefix = `https://github.com/${repo}/pull/`;

function pullNumber(url: string): string {
  const number = url.slice(pullPrefix.length);
  if (!url.startsWith(pullPrefix) || !/^[1-9]\d*$/.test(number)) {
    console.error(`[pr-merge] 无法确认本仓 PR 链接：${url}`);
    process.exit(1);
  }
  return number;
}

// Date.parse 会接受单个数字，也会将不存在的日期滚到下个月。只认往返一致的 UTC 时间。
function mergedTime(value: string | null): number {
  if (typeof value !== "string") return NaN;
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return NaN;
  const utc = new Date(time).toISOString();
  return value === utc || value === utc.replace(".000Z", "Z") ? time : NaN;
}

function rawOutput(tool: "jj" | "gh" | "git", args: string[]): string {
  const command = tool === "gh" ? [tool, ...repoFlag, ...args] : [tool, ...args];
  const proc = Bun.spawnSync(command, { stdout: "pipe", stderr: "pipe" });
  const decoder = new TextDecoder();
  if (proc.exitCode !== 0) {
    const error = decoder.decode(proc.stderr).trim();
    console.error(`[pr-merge] ${tool} ${args.join(" ")} 失败:${error}`);
    process.exit(1);
  }
  return decoder.decode(proc.stdout);
}

const jj = (...args: string[]) => rawOutput("jj", args).trim();
const gh = (...args: string[]) => rawOutput("gh", args).trim();

function changedPaths(output: string): string[] {
  return output
    .split("\n")
    .map((p) => p.trim().replaceAll("\\", "/"))
    .filter(Boolean)
    .sort();
}

function comparePaths(actual: string[], declared: string[]) {
  const actualSet = new Set(actual);
  const declaredSet = new Set(declared);
  return {
    extras: actual.filter((p) => !declaredSet.has(p)),
    missing: declared.filter((p) => !actualSet.has(p)),
  };
}

const sleepSync = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

const usage =
  "用法: bun scripts/pr-merge.ts <书签名> [--title 标题] [--body-file 路径] [--preflight | --create-only | --release] --expect 路径 [--expect 路径 ...]";
const parsed = (() => {
  try {
    return parseArgs({
      options: {
        help: { type: "boolean" },
        title: { type: "string" },
        "body-file": { type: "string" },
        preflight: { type: "boolean" },
        "create-only": { type: "boolean" },
        release: { type: "boolean" },
        expect: { type: "string", multiple: true },
      },
      allowPositionals: true,
    });
  } catch (error) {
    console.error(`[pr-merge] ${String(error)}\n${usage}`);
    process.exit(2);
  }
})();
if (parsed.values.help) {
  console.log(usage);
  process.exit(0);
}
const bookmark = parsed.positionals[0];
if (!bookmark || parsed.positionals.length !== 1) {
  console.error(`[pr-merge] 请指定唯一书签。${usage}`);
  process.exit(2);
}
const exactBookmark = `exact:${JSON.stringify(bookmark)}`;
const localBookmark = `bookmarks(${exactBookmark})`;
const bookmarkHead = () => jj("log", "-r", localBookmark, "--no-graph", "-T", "commit_id");
function parkOnBookmark(target: string) {
  jj("new", `@ & ${localBookmark} & ${target}`);
  const { at, state } = workspaceStatus(process.cwd());
  if (state !== "EMPTY") throw new Error("停靠期间工作区已被占用，停止收口");
  return at;
}
if (realpathSync(path.dirname(import.meta.dir)) !== realpathSync(process.cwd())) {
  console.error("[pr-merge] 请从当前工作区根目录运行该工作区的收口脚本。");
  process.exit(1);
}
const {
  preflight = false,
  "create-only": createOnly = false,
  release: releaseRequested = false,
} = parsed.values;
if ([preflight, createOnly, releaseRequested].filter(Boolean).length > 1) {
  console.error("[pr-merge] --preflight、--create-only 与 --release 互斥。");
  process.exit(2);
}
const releasePlan = await (async () => {
  if (!releaseRequested) return undefined;
  try {
    return (await import("./pr-release")).preparePrRelease();
  } catch (error) {
    console.error(`[pr-release] 预检失败 ${String(error)}`);
    process.exit(1);
  }
})();
const expectPaths = [...new Set((parsed.values.expect ?? []).map((p) => p.replaceAll("\\", "/")))];
let bodyFile = parsed.values["body-file"];

// 0) 恢复预检:head=本书签的 PR 若已 MERGED,即上次收口已过合并、断在清理/收账——
//    跳过描述检查/新鲜度门/push/开 PR/合并(1-4 步)直达删分支+收账。各步本就容忍
//    已做过的状态(书签被手工删走→删分支步 warn 后照走)。
//    撞名守卫(#753 实锤:书签名与历史已合 PR 撞头名——retro-gates 撞 #594——预检
//    命中旧 PR 误入恢复模式,删头分支=自动关掉在途 PR):命中多条、或唯一命中合入
//    时间超过 1 天(真恢复=收口刚断在清理/收账,重跑就在当下),一律响亮中止不进
//    恢复模式,按提示换名书签重开(惯例 <票号>-<名>,how-to「版本协作」)。
const RECOVERY_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const mergedMatches = (() => {
  if (preflight) return [];
  const probe = Bun.spawnSync(
    [
      "gh",
      ...repoFlag,
      "pr",
      "list",
      "--head",
      bookmark,
      "--state",
      "merged",
      "--json",
      "url,mergedAt,headRefOid",
    ],
    { stdout: "pipe", stderr: "pipe" },
  );
  // 探测失败不许静默降级成「无已合入 PR」——网络抖动会误入主流程,死在第 1 步书签
  // 检查(书签已被手工删走的恢复态)或合并步 already-merged 死循环。此刻零状态变更,
  // 响亮中止零成本;下游合并本来就离不开 gh。
  if (probe.exitCode !== 0) {
    console.error(
      `[pr-merge] 恢复预检 gh 探测失败(网络?)——停,稍后重跑:${new TextDecoder().decode(probe.stderr).trim()}`,
    );
    process.exit(1);
  }
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(probe.stdout));
    if (!Array.isArray(parsed)) throw new Error("非数组");
    return parsed as Array<{ url: string; mergedAt: string; headRefOid: string }>;
  } catch (err) {
    console.error(
      `[pr-merge] 恢复预检返回解析失败——停,稍后重跑:${err instanceof Error ? err.message : String(err)}`,
    );
    process.exit(1);
  }
})();
if (mergedMatches.length > 1) {
  console.error(
    `[pr-merge] 恢复预检撞名:书签 ${bookmark} 名下有 ${mergedMatches.length} 个已合 PR(${mergedMatches.map((m) => m.url).join(", ")})——歧义,不进恢复模式。换名书签重开(惯例 <票号>-<名>,how-to「版本协作」)。`,
  );
  process.exit(1);
}
let prNumber: string;
let expectedHead: string;
if (mergedMatches.length === 1) {
  const only = mergedMatches[0]!;
  const ageMs = Date.now() - mergedTime(only.mergedAt);
  if (!Number.isFinite(ageMs) || ageMs < 0 || ageMs > RECOVERY_MAX_AGE_MS) {
    console.error(
      `[pr-merge] 恢复预检命中陈旧已合 PR:${only.url}(合入于 ${only.mergedAt})——疑与历史分支撞名(#594 实锤),不进恢复模式。换名书签重开(惯例 <票号>-<名>);确属本票恢复态走手动清理+收账链(how-to「版本协作」)。`,
    );
    process.exit(1);
  }
  const openMatches: unknown = JSON.parse(
    gh("pr", "list", "--head", bookmark, "--state", "open", "--json", "url"),
  );
  if (!Array.isArray(openMatches)) throw new Error("恢复预检返回的未合 PR 列表不是数组");
  if (openMatches.length > 0) {
    console.error(`[pr-merge] 书签 ${bookmark} 仍有未合 PR,停止恢复清理以保留其分支。`);
    process.exit(1);
  }
  expectedHead = only.headRefOid;
  prNumber = pullNumber(only.url);
  console.log(`[pr-merge] PR #${prNumber} 恢复模式，跳过推送和合入，复核回执。`);
} else {
  if (expectPaths.length === 0 || expectPaths.some((p) => !p)) {
    console.error("[pr-merge] 缺少 --expect 路径,请先声明预期文件集。");
    process.exit(2);
  }
  if (bodyFile === "-") {
    const body = readFileSync(0, "utf8");
    if (!body) {
      console.error("[pr-merge] PR 正文为空。");
      process.exit(2);
    }
    bodyFile = path.join(os.tmpdir(), `pr-merge-body-${Date.now()}.md`);
    writeFileSync(bodyFile, body);
  } else if (
    bodyFile !== undefined &&
    (!existsSync(bodyFile) || !statSync(bodyFile).isFile() || statSync(bodyFile).size === 0)
  ) {
    console.error(`[pr-merge] PR 正文文件不存在或为空:${bodyFile}`);
    process.exit(2);
  }

  const { at: startup, state } = workspaceStatus(process.cwd());
  const originalTarget = bookmarkHead();
  if (jj("diff", "--from", startup, "--to", originalTarget, "--name-only") !== "") {
    console.error(
      "[pr-merge] 工作区与目标书签内容不同,请先在自己的空工作区 jj new 目标书签再运行。",
    );
    process.exit(1);
  }
  jj("git", "fetch");
  const base = jj("log", "-r", "master@origin", "--no-graph", "-T", "commit_id");
  if (
    jj("log", "-r", "@", "--no-graph", "-T", "commit_id") !== startup ||
    bookmarkHead() !== originalTarget
  ) {
    console.error("[pr-merge] 工作区或目标书签在预检期间变化,停止收口。");
    process.exit(1);
  }
  if (jj("log", "-r", `${base} & ::${originalTarget}`, "--no-graph", "-T", "commit_id") !== base) {
    console.error("[pr-merge] 书签不在最新 master@origin 之上,先重定基。");
    process.exit(1);
  }
  const onMain = !preflight && mainWorkspace() === realpathSync(process.cwd());
  let working = startup;
  if (!preflight && state !== "EMPTY") {
    if (onMain || state !== "CHANGED" || startup !== originalTarget) {
      console.error("[pr-merge] 工作区 @ 有活，保留原位。请从自己的空工作区收口。");
      process.exit(1);
    }
    working = parkOnBookmark(originalTarget);
    console.log("[pr-merge] 交付区 @ 为目标书签提交，已起空停靠。");
  }

  // 1) 书签在本地且已描述(空描述=未交付,红)
  const description = jj(
    "log",
    "-r",
    originalTarget,
    "--no-graph",
    "-T",
    "description.first_line()",
  );
  if (!description && !preflight) {
    console.error(`[pr-merge] 书签 ${bookmark} 的 change 没有描述——先 jj describe(交付纪律)。`);
    process.exit(1);
  }
  const title = parsed.values.title ?? description;

  const range = base + ".." + originalTarget;
  const commits = jj("log", "-r", range, "--no-graph", "-T", 'commit_id ++ "\\n"')
    .split("\n")
    .filter(Boolean);
  const needsSquash = commits.length > 1;
  if (needsSquash) {
    if (onMain) {
      console.error("[pr-merge] 主树不归拢多提交链，请从交付工作区收口。");
      process.exit(1);
    }
    const rootParents = jj(
      "log",
      "-r",
      "roots(" + range + ")-",
      "--no-graph",
      "-T",
      'commit_id ++ "\\n"',
    );
    if (rootParents !== base) {
      console.error("[pr-merge] 多提交链底必须在最新 master@origin 上，请先重定基。");
      process.exit(1);
    }
  }

  const paths = changedPaths(jj("diff", "--from", base, "--to", originalTarget, "--name-only"));
  if (!needsSquash) {
    const changeFiles = changedPaths(jj("diff", "-r", originalTarget, "--name-only"));
    const { extras, missing } = comparePaths(paths, changeFiles);
    if (extras.length > 0 || missing.length > 0) {
      console.error("[pr-merge] 书签基线落后 master@origin，请先重定基。");
      process.exit(1);
    }
  }

  // 1.18) 冲突态预检(#990 会话实锤:jj rebase 留冲突不报错、一等公民只挡 push——
  //       push 处的拒收迟到且不含文件名;提前红 = 重定基后忘消解的场景一句话定位)。
  if (jj("log", "-r", originalTarget, "--no-graph", "-T", 'if(conflict, "yes", "no")') === "yes") {
    console.error(
      `[pr-merge] ${bookmark} 提交含未解冲突——消解冲突文件后(进该 workspace 跑一条 jj 命令触发快照)再重跑`,
    );
    process.exit(1);
  }

  // 文件集对账针对完整候选树与基线的差分。
  if (expectPaths.length > 0) {
    const actual = paths;
    const declared = [...expectPaths].sort();
    const { extras, missing } = comparePaths(actual, declared);
    if (extras.length > 0 || missing.length > 0) {
      if (extras.length > 0) {
        console.error(
          `[pr-merge] change 里有声明外的文件(并行写入折入?先 split 拆出再推):\n  ${extras.join("\n  ")}`,
        );
      }
      if (missing.length > 0) {
        console.error(
          `[pr-merge] 声明了但 change 里没有(编辑被并行抹掉?声明笔误?):\n  ${missing.join("\n  ")}`,
        );
      }
      process.exit(1);
    }
    console.log(`[pr-merge] 文件集对账通过(声明 ${declared.length} = 实际 ${actual.length} 个)`);
  }

  if (jj("diff", "--from", "@", "--to", originalTarget, "--name-only") !== "") {
    console.error("[pr-merge] 工作区与目标书签内容不同,停止收口。");
    process.exit(1);
  }

  let target = originalTarget;
  const assertUnchanged = () => {
    if (
      jj("log", "-r", "@", "--no-graph", "-T", "commit_id") !== working ||
      bookmarkHead() !== target ||
      jj("log", "-r", "master@origin", "--no-graph", "-T", "commit_id") !== base
    ) {
      console.error("[pr-merge] 检查期间代码、书签或基线发生变化,停止收口。");
      process.exit(1);
    }
  };
  assertUnchanged();
  try {
    const checks = checksFor(base, target, paths, (...args) => rawOutput("jj", args), preflight);
    console.log("[pr-merge] 检查：" + checks.map(({ name }) => name).join(", "));
    runPrChecks(checks, base, target, jj("git", "root"), assertUnchanged);
  } catch (error) {
    console.error("[pr-merge] 检查失败：" + String(error));
    process.exit(1);
  }
  jj("git", "fetch");
  assertUnchanged();
  if (preflight) {
    reportCommandResult("preflight · " + bookmark + " · 专项通过");
    process.exit(0);
  }

  // 检查通过后才归拢并移动交付书签，失败时可在原线续作。
  if (needsSquash) {
    const fullDescription = jj("log", "-r", originalTarget, "--no-graph", "-T", "description");
    jj("new", `(master@origin & ${base}) | exactly(@ ~ ${working}, 0)`, "-m", fullDescription);
    jj("restore", "--from", originalTarget, "--into", `@ & empty() & ${base}+`);
    const squashed = jj("log", "-r", "@", "--no-graph", "-T", "commit_id");
    if (
      bookmarkHead() !== originalTarget ||
      jj("log", "-r", "master@origin", "--no-graph", "-T", "commit_id") !== base ||
      jj("diff", "--from", originalTarget, "--to", squashed, "--name-only") !== ""
    ) {
      console.error("[pr-merge] 归拢期间目标、基线或树内容变化，停止收口。");
      process.exit(1);
    }
    jj(
      "bookmark",
      "move",
      exactBookmark,
      "--from",
      originalTarget,
      "--to",
      `@ & ${squashed}`,
      "--allow-backwards",
    );
    target = squashed;
    working = parkOnBookmark(target);
    assertUnchanged();
    console.log("[pr-merge] 已将 " + commits.length + " 个提交归拢为同树单提交。");
  }

  // 1.5) push(幂等:已推过=exit 0)——先推后验新鲜度(#751 retro 实锤:归拢 squash
  //      后本地书签与远端旧链尖必然 divergence,此时验新鲜度=「落后自己的 upstream」
  //      假红,红文案还误导成 master 被推进;先推平再验,红就只剩真并行推进一种)。
  //      推了才发现红=远端留一条待重定基的分支,无实害,下次收口自然覆盖。
  jj("git", "push", "--bookmark", exactBookmark);
  console.log(`[pr-merge] 书签已推:${bookmark}`);

  // 1.6) 新鲜度门(2026-10-18 retro:并行落票期 DIRTY 拖到合并才被 GitHub 告知,
  // 回溯重定基冤枉半小时;红即停,刻意带旧基线收口走手动链 + check:freshness --allow-behind)
  const freshness = Bun.spawnSync(["bun", "scripts/check-freshness.ts"], {
    stdout: "inherit",
    stderr: "inherit",
  });
  if (freshness.exitCode !== 0) {
    console.error(
      "[pr-merge] check:freshness 红——处置看上方 [freshness] 逐条输出(落后自己的远端书签=改写头后直推;落后 origin/master=并行推进先重定基;主树占用=验归属),勿按单一猜测处置。",
    );
    process.exit(1);
  }
  assertUnchanged();

  // 3) 开 PR(已存在则复用开着的)
  let url = "";
  const createArgs = ["pr", "create", "--head", bookmark, "--base", "master", "--title", title];
  if (bodyFile) {
    createArgs.push("--body-file", bodyFile);
  } else {
    createArgs.push("--body", title);
  }
  const created = Bun.spawnSync(["gh", ...repoFlag, ...createArgs], {
    stdout: "pipe",
    stderr: "pipe",
  });
  if (created.exitCode === 0) {
    url = new TextDecoder().decode(created.stdout).trim();
  } else {
    const existing = gh(
      "pr",
      "list",
      "--head",
      bookmark,
      "--state",
      "open",
      "--json",
      "url",
      "-q",
      ".[0].url",
    );
    if (!existing) {
      console.error(
        `[pr-merge] 开 PR 失败且无现存开着的 PR:${new TextDecoder().decode(created.stderr).trim()}`,
      );
      process.exit(1);
    }
    url = existing;
    console.log("[pr-merge] PR 已存在,复用。");
  }
  prNumber = pullNumber(url);
  console.log(`[pr-merge] PR #${prNumber}:${url}`);

  const prBase = JSON.parse(gh("pr", "view", prNumber, "--json", "baseRefName,baseRefOid")) as {
    baseRefName: string;
    baseRefOid: string;
  };
  assertUnchanged();
  if (prBase.baseRefName !== "master" || prBase.baseRefOid !== base) {
    console.error("[pr-merge] PR 目标分支或基线不符,请核对并重新检查。");
    process.exit(1);
  }

  if (createOnly) {
    console.log("[pr-merge] --create-only:到此为止,合并交主线。");
    process.exit(0);
  }

  // 4) GitHub 可能已合入但响应丢失。只发一次请求，保留原始错误，再只读核对回执。
  expectedHead = target;
  const request = Bun.spawnSync(
    ["gh", ...repoFlag, "pr", "merge", prNumber, "--squash", "--match-head-commit", target],
    { stdout: "pipe", stderr: "pipe" },
  );
  if (request.exitCode !== 0) {
    console.error(`[pr-merge] gh pr merge #${prNumber} 退出码 ${request.exitCode}，继续查询回执。`);
    process.stdout.write(request.stdout);
    console.error(request.stderr.toString().trimEnd());
  }
}

function rejectReceipt(reason: string): never {
  console.error(
    `[pr-merge] PR #${prNumber} 合入回执${reason}，保留远端分支和本地书签，请人工核对。`,
  );
  process.exit(1);
}

function readReceipt() {
  const fields = "number,baseRefName,headRefOid,state,mergedAt,mergeCommit,url";
  const view = Bun.spawnSync(["gh", ...repoFlag, "pr", "view", prNumber, "--json", fields]);
  if (view.exitCode !== 0) rejectReceipt("查询失败：" + view.stderr.toString().trim());
  let receipt: {
    number: number;
    baseRefName: string;
    headRefOid: string;
    state: string;
    mergedAt: string | null;
    mergeCommit: { oid: string } | null;
    url: string;
  };
  try {
    receipt = JSON.parse(view.stdout.toString());
  } catch (error) {
    rejectReceipt("解析失败：" + String(error));
  }
  if (
    !receipt ||
    receipt.number !== Number(prNumber) ||
    receipt.url !== pullPrefix + prNumber ||
    receipt.baseRefName !== "master" ||
    !/^[a-f0-9]{40}$/.test(expectedHead) ||
    receipt.headRefOid !== expectedHead
  ) {
    rejectReceipt("的编号、链接、目标分支或头提交不符");
  }
  return receipt;
}

let merged = readReceipt();
for (let i = 1; i < 5 && merged.state === "OPEN"; i++) {
  sleepSync(1000);
  merged = readReceipt();
}
if (merged.state !== "MERGED") rejectReceipt(`状态为 ${merged.state}，未确认合入`);
if (
  !Number.isFinite(mergedTime(merged.mergedAt)) ||
  !merged.mergeCommit ||
  typeof merged.mergeCommit.oid !== "string" ||
  !/^[a-f0-9]{40}$/.test(merged.mergeCommit.oid)
) {
  rejectReceipt("缺少有效合入时间或提交");
}
// GitHub 可在合入后自动删除分支，恢复时本地书签也可能已删。仍存在的目标都须属于本次交付。
const ref = `refs/heads/${bookmark}`;
const remote = rawOutput("git", [
  "--git-dir",
  jj("git", "root"),
  "ls-remote",
  "--refs",
  "origin",
  ref,
]).trim();
if (remote && remote !== `${expectedHead}\t${ref}`) rejectReceipt("与远端分支不符");
const local = bookmarkHead();
if (local && local !== expectedHead) rejectReceipt("与本地书签不符");
reportCommandResult(
  "merge · PR #" + prNumber + " · 合入于 " + merged.mergedAt + " · " + merged.url,
);
cleanupMerged(exactBookmark, expectedHead);
if (releasePlan) {
  try {
    releasePlan(merged.mergeCommit.oid);
  } catch (error) {
    console.error(
      `[pr-release] PR #${prNumber} 已合入。${String(error)}\n修复报错后使用同一条 --release 命令续跑。`,
    );
    process.exitCode = 1;
  }
}
