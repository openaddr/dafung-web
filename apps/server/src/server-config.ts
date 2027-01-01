import { join, resolve } from "node:path";
import { BOT_STEP_MS } from "@dafung/core/engine/timings";

export const DAY_MS = 86_400_000;
const MAX_LOG_TTL_DAYS = Math.floor(Number.MAX_SAFE_INTEGER / DAY_MS);
const MAX_TIMER_MS = 2_147_483_647; // setTimeout 的有符号 32 位上限

export function readServerConfig(env: Record<string, string | undefined>, contentDir: string) {
  function text(key: string, defaultValue: string): string {
    const raw = env[key];
    if (raw === undefined) return defaultValue;
    if (raw.trim() === "") throw new Error(`${key} 不能为空`);
    return raw;
  }

  function integer(key: string, defaultValue: number, min: number, max: number): number {
    const raw = env[key];
    if (raw === undefined) return defaultValue;
    const value = Number(raw);
    if (!/^\d+$/.test(raw) || value < min || value > max) {
      throw new Error(`${key} 须为 ${min} 到 ${max} 的十进制整数，收到 ${JSON.stringify(raw)}`);
    }
    return value;
  }

  return {
    HOST: text("HOST", "0.0.0.0"),
    ROOMS_DIR: resolve(text("ROOMS_DIR", "./data/rooms")),
    LOGS_DIR: resolve(text("LOGS_DIR", "./data/logs")),
    MAPS_DIR: resolve(text("MAPS_DIR", join(contentDir, "maps"))),
    EXTENSIONS_DIR: resolve(text("EXTENSIONS_DIR", join(contentDir, "extensions"))),
    PORT: integer("PORT", 3000, 0, 65_535),
    LOG_TTL_DAYS: integer("LOG_TTL_DAYS", 30, 1, MAX_LOG_TTL_DAYS),
    ROOM_OPTIONS: {
      // 只在电脑或手动托管的决策驱动出错、无法推进时作废对局。
      stallAbortMs: 120_000,
      reactionWindowMs: integer("E2E_REACTION_MS", 0, 0, MAX_TIMER_MS),
      botStepMs: integer("E2E_BOT_STEP_MS", BOT_STEP_MS, 0, MAX_TIMER_MS),
    },
  };
}
