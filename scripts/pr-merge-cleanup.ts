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

// 同名书签可被别的工作区改指。核验和按名写入必须使用同一个 jj 操作快照。
export function bookmarkSnapshot(bookmark: string, expectedOrigin?: string) {
  const cwd = process.cwd();
  const op = run(cwd, "op", "log", "--no-graph", "-n1", "-T", "id");
  const list = ["bookmark", "list", bookmark, "--at-op", op];
  const target = 'if(conflict, "conflict", if(present, normal_target.commit_id()))';
  const local = run(cwd, ...list, "-T", `if(!remote, ${target})`);
  if (local === "conflict") throw new Error(`本地书签 ${bookmark} 存在冲突`);
  if (expectedOrigin !== undefined) {
    const tracked = run(
      cwd,
      ...list,
      "--all-remotes",
      "-T",
      `if(remote == "origin" && tracked, ${target})`,
    );
    if (tracked !== expectedOrigin) throw new Error(`${bookmark}@origin 的跟踪头与交付提交不符`);
  }
  return {
    local,
    deleteLocal: () => run(cwd, "bookmark", "delete", bookmark, "--at-op", op),
    push: () =>
      run(cwd, "git", "push", "--bookmark", bookmark, "--remote", "origin", "--at-op", op),
  };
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

// 已停靠或有在途工作时按约定保留原位。只有探测或前移命令失败才算收账中断。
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
    throw new Error(`${label}停靠失败：${String(error)}`);
  }
}

export function cleanupMerged(bookmark: string, delivered: string, remotePresent: boolean): void {
  const cwd = realpathSync(process.cwd());
  const before = bookmarkSnapshot(bookmark, remotePresent ? delivered : undefined);
  if (before.local) {
    if (before.local !== delivered) throw new Error(`本地书签 ${bookmark} 已改指`);
    before.deleteLocal();
  }
  if (remotePresent) {
    // 恢复时本地可能已删。传播删除的依据必须是本次交付的跟踪头，不能借用其他工作区刚 fetch 的新头。
    const deleted = before.local ? bookmarkSnapshot(bookmark, delivered) : before;
    if (deleted.local) throw new Error(`删除后本地书签 ${bookmark} 已重建`);
    deleted.push();
  }
  // 不 abandon 归拢前的提交:其他工作区和书签可能仍在使用它们。
  // 只在远端和本地 master 均更新成功后前移停靠位。
  run(cwd, "git", "fetch");
  run(cwd, "bookmark", "move", "master", "--to", "master@origin");
  const main = mainWorkspace();
  const master = commit(cwd, "master");
  dock(main, master);
  if (main !== cwd) dock(cwd, master, delivered);
}
