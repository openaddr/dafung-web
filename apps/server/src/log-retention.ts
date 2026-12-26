import { lstatSync, readdirSync, unlinkSync } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { isRoomCode } from "@dafung/core/room/room";

const ARCHIVE_SUFFIX = ".jsonl";
const EVENTS_SUFFIX = ".events.jsonl";

/** 文件名可能与其他 JSONL 重合。只读取已过期候选文件的局头核对归属。 */
async function hasGameHeader(path: string, gameId: string): Promise<boolean> {
  const file = await open(path);
  try {
    for await (const line of file.readLines()) {
      const entry = JSON.parse(line);
      if (entry?.category !== "header" || typeof entry.detail !== "string") return false;
      const header = JSON.parse(entry.detail);
      return header?.type === "header" && header.gameId === gameId;
    }
    return false;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    console.warn(`[server] 局头无法识别，保留文件 ${path}`, error);
    return false;
  } finally {
    await file.close();
  }
}

export async function cleanOldLogs(
  { LOGS_DIR, ROOMS_DIR }: { LOGS_DIR: string; ROOMS_DIR: string },
  cutoff: number,
): Promise<number> {
  let removed = 0;
  for (const dir of new Set([LOGS_DIR, ROOMS_DIR])) {
    // 只检查当前目录。即使存档损坏、恢复失败，也要保留该房间的事件流水。
    const names = new Set(readdirSync(dir));
    for (const name of names) {
      // 共目录时，事件流水永远不作为对局归档检查。
      const events = name.endsWith(EVENTS_SUFFIX);
      if (events) {
        const code = name.slice(0, -EVENTS_SUFFIX.length);
        if (dir !== ROOMS_DIR || !isRoomCode(code) || names.has(`${code}.json`)) continue;
      } else if (dir !== LOGS_DIR || !name.endsWith(ARCHIVE_SUFFIX) || name === ARCHIVE_SUFFIX) {
        continue;
      }

      const path = join(dir, name);
      const file = lstatSync(path);
      if (!file.isFile() || file.mtimeMs >= cutoff) continue;
      if (!events && !(await hasGameHeader(path, name.slice(0, -ARCHIVE_SUFFIX.length)))) continue;
      unlinkSync(path);
      removed++;
    }
  }
  return removed;
}
