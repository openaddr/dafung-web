import { realpathSync } from "node:fs";
import { isAbsolute } from "node:path";

const commitId = /^[a-f0-9]{40}$/;

function run(cwd: string, ...args: string[]): string {
  const result = Bun.spawnSync(["jj", ...args], { cwd });
  if (result.exitCode !== 0) {
    throw new Error(`jj ${args.join(" ")} 失败：${result.stderr.toString().trim()}`);
  }
  return result.stdout.toString().replace(/\r?\n$/, "");
}

function commit(cwd: string, rev: string): string {
  const id = run(cwd, "log", "-r", rev, "--no-graph", "-T", "commit_id");
  if (!commitId.test(id)) throw new Error(`无法确认 ${rev} 的唯一提交：${id}`);
  return id;
}

export function mainWorkspace(): string {
  const root = run(process.cwd(), "workspace", "root", "--name", "default");
  if (!isAbsolute(root)) throw new Error(`无法确认主树路径：${root}`);
  return realpathSync(root);
}

export function workspaceStatus(cwd: string) {
  const occupancy = 'commit_id ++ if(empty, if(description, " DESCRIBED", " EMPTY"), " CHANGED")';
  const status = run(cwd, "log", "-r", "@", "--no-graph", "-T", occupancy);
  const match = /^([a-f0-9]{40}) (EMPTY|DESCRIBED|CHANGED)$/.exec(status);
  if (!match) throw new Error(`无法确认 @ 占用状态：${status}`);
  const [, at, state] = match;
  return { at, state };
}

function dock(cwd: string, master: string, delivered?: string): void {
  const label = delivered === undefined ? "主树" : "交付区";
  try {
    const { at, state } = workspaceStatus(cwd);
    if (state === "EMPTY") {
      if (commit(cwd, "@-") === master) {
        console.log(`[pr-merge] ${label}已停靠新 master,跳过前移`);
        return;
      }
    } else if (state !== "CHANGED" || at !== delivered) {
      console.warn(`[pr-merge] ${label} @ 有活，保留原位`);
      return;
    } else if (run(cwd, "diff", "--from", "@", "--to", master, "--name-only")) {
      console.warn("[pr-merge] 交付区 @ 与新 master 内容不同，保留原位");
      return;
    }
    // jj new 自己会快照工作区。此时 @ 如已变化，exactly 要求的空集不成立，拒绝移动。
    run(cwd, "new", `(master & ${master}) | exactly(@ ~ ${at}, 0)`);
    console.log(`[pr-merge] ${label}已前移停靠新 master`);
  } catch (error) {
    console.warn(`[pr-merge] ${label}停靠失败：${String(error)}`);
  }
}

export function cleanupMerged(bookmark: string, delivered: string): void {
  // 确认合入后仅传播本书签的删除,不触碰其他工作区待删的书签。
  const localDelete = Bun.spawnSync(["jj", "bookmark", "delete", bookmark]);
  if (localDelete.exitCode !== 0) {
    console.warn(
      `[pr-merge] 本地书签 ${bookmark} 删除失败(可手动 jj bookmark delete):${localDelete.stderr.toString().trim()}`,
    );
  } else {
    const pushDeleted = Bun.spawnSync(["jj", "git", "push", "--bookmark", bookmark], {
      stdout: "inherit",
      stderr: "inherit",
    });
    if (pushDeleted.exitCode !== 0) {
      console.warn(`[pr-merge] 远端分支删除失败,请定点清理 ${bookmark};合并已验证。`);
    }
  }
  // 不 abandon 归拢前的提交:其他工作区和书签可能仍在使用它们。
  // 只在远端和本地 master 均更新成功后前移停靠位。
  const fetched = Bun.spawnSync(["jj", "git", "fetch"], {
    stdout: "inherit",
    stderr: "inherit",
  });
  if (fetched.exitCode !== 0) {
    console.warn(
      "[pr-merge] jj git fetch 失败——跳过自动收账(手动:fetch → move master → 回主树 jj new master)",
    );
    return;
  }
  const moved = Bun.spawnSync(["jj", "bookmark", "move", "master", "--to", "master@origin"]);
  if (moved.exitCode !== 0) {
    console.warn(
      `[pr-merge] master 书签移动失败(可手动 jj bookmark move master --to master@origin):${moved.stderr.toString().trim()}`,
    );
    return;
  }
  try {
    const work = realpathSync(process.cwd());
    const main = mainWorkspace();
    const master = commit(work, "master");
    dock(main, master);
    if (main !== work) dock(work, master, delivered);
  } catch (error) {
    console.warn(`[pr-merge] 无法确认收账目标，跳过前移：${String(error)}`);
  }
}
