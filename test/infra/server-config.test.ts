import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cleanOldLogs } from "../../apps/server/src/log-retention";
import { readServerConfig } from "../../apps/server/src/server-config";

test("启动拒绝不完整或超出配置项范围的数字，并指出出错项", () => {
  for (const [key, value] of [
    ["PORT", "0x50"],
    ["PORT", "65536"],
    ["DECISION_TIMEOUT_MS", ""],
    ["DECISION_TIMEOUT_MS", "abc"],
    ["RETENTION_WINDOW_MS", "-1"],
    ["E2E_REACTION_MS", "123ms"],
    ["E2E_BOT_STEP_MS", "2147483648"],
    ["LOG_TTL_DAYS", "0"],
    ["LOG_TTL_DAYS", "-1"],
    ["LOG_TTL_DAYS", "1.5"],
    ["LOG_TTL_DAYS", "104249992"], // 换算为毫秒后超过安全整数
  ]) {
    expect(() => readServerConfig({ [key]: value }, import.meta.dir)).toThrow(key);
  }
});

test("显式给空地址或空目录时拒绝启动，避免清扫工作目录", () => {
  for (const key of ["ROOMS_DIR", "LOGS_DIR", "MAPS_DIR", "EXTENSIONS_DIR", "HOST"]) {
    for (const value of ["", " \t"]) {
      expect(() => readServerConfig({ [key]: value }, import.meta.dir)).toThrow(key);
    }
  }
});

test("分目录与共目录均只清扫过期对局归档和无存档的过期房间流水", async () => {
  const cutoff = new Date("2026-12-01T00:00:00Z");
  const old = new Date("2026-11-30T00:00:00Z");
  function seed(dir: string, name: string, mtime = old, content = "{}") {
    const path = join(dir, name);
    writeFileSync(path, content + "\n");
    utimesSync(path, mtime, mtime);
    return path;
  }
  function archive(logs: string, name: string, mtime: Date, gameId = name) {
    const detail = JSON.stringify({ type: "header", gameId });
    return seed(logs, `${name}.jsonl`, mtime, JSON.stringify({ category: "header", detail }));
  }

  for (const shared of [false, true]) {
    const root = mkdtempSync(join(tmpdir(), "dafung-log-retention-"));
    try {
      const rooms = join(root, "rooms");
      const logs = shared ? rooms : join(root, "logs");
      mkdirSync(rooms);
      if (!shared) mkdirSync(logs);
      const expired = [archive(logs, "mwu787dc-aaaaaa", old), seed(rooms, "PKMN.events.jsonl")];
      const kept = [
        archive(logs, "mwu787dc-bbbbbb", cutoff),
        seed(rooms, "ZXCV.events.jsonl", cutoff),
        seed(rooms, "ABCD.json"),
        seed(rooms, "ABCD.events.jsonl"),
        seed(logs, "unrelated.jsonl"),
        seed(logs, "archived-backup.jsonl"),
        archive(logs, "mwu787dc-cccccc", old, "other"),
        seed(rooms, "ABCI.events.jsonl"),
        seed(rooms, "other.events.jsonl"),
      ];

      await cleanOldLogs({ LOGS_DIR: logs, ROOMS_DIR: rooms }, cutoff.getTime());
      expect(expired.filter(existsSync)).toEqual([]);
      expect(kept.filter(existsSync)).toEqual(kept);
    } finally {
      rmSync(root, { recursive: true });
    }
  }
});
