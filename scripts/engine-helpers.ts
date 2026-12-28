// 引擎 CLI：地图加载、状态文件 I/O 与棋盘摘要。
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import guanzhongData from "@dafung/core/maps/guanzhong.json" with { type: "json" };
import { loadMap, type LoadedMap } from "@dafung/core/engine/board-loader";
import type { GameEngine, EngineConfig } from "@dafung/core/engine/authority";
import { findHolding } from "@dafung/core/engine/player";
import { createEngine as createCoreEngine } from "@dafung/core/room/room-record";
import { createBuiltinMapLoader, readMapCatalog } from "../apps/server/src/map-files";

export { statusOf } from "@dafung/core/room/room-status";

/** CLI 场景快捷入口，使用内置关中图。 */
export const MAP: LoadedMap = loadMap(guanzhongData);

const MAPS_DIR = resolve(
  process.env.MAPS_DIR ??
    dirname(fileURLToPath(import.meta.resolve("@dafung/core/maps/index.json"))),
);

export function builtinMapCatalog() {
  return readMapCatalog(MAPS_DIR);
}

export const loadBuiltinMapById = createBuiltinMapLoader(MAPS_DIR);

// ──────────────────────────── CLI 状态文件持久化 ────────────────────────────
// state.json = { snapshot, config }。snapshot 完整可序列化;config 保存构造参数,
// 这样 restoreFromSnapshot 时能用同 config 重建只读字段后再覆盖可变状态。
interface PersistedState {
  snapshot: ReturnType<GameEngine["snapshot"]>;
  config: EngineConfig;
}

/** 在内存中创建引擎，默认用关中图并开始选都。 */
export function createEngine(
  config: EngineConfig,
  startSetup = true,
  map: LoadedMap = MAP,
): GameEngine {
  return createCoreEngine(config, startSetup, map);
}

export function loadEngineAt(path: string): { engine: GameEngine; config: EngineConfig } {
  if (!existsSync(path)) {
    throw new Error(`state 文件不存在:${path}(先 new 开新局)`);
  }
  const raw = JSON.parse(readFileSync(path, "utf-8")) as PersistedState;
  // 按落盘 mapId 重建引擎(readonly 字段就位 + 同一张地图),再覆盖可变状态;
  // 旧格式 state 无 mapId → 显式抛错重开(无兼容负担,零兜底);
  // 起手现金/目标/起手珍宝缺任一同样拒载(旧格式在必配化之前落盘)。
  if (!raw.config.mapId) throw new Error("state 文件缺 mapId(旧格式):请 new 重开");
  if (raw.config.startingCash == null || raw.config.targetNetWorth == null)
    throw new Error("state 文件缺起手现金或目标线(旧格式):请 new 重开");
  if (raw.config.startingTreasures == null)
    throw new Error("state 文件缺 startingTreasures(旧格式):请 new 重开");
  const engine = createEngine(raw.config, false, loadBuiltinMapById(raw.config.mapId));
  engine.restoreFromSnapshot(raw.snapshot);
  return { engine, config: raw.config };
}

export function saveEngineAt(path: string, engine: GameEngine, config: EngineConfig): void {
  mkdirSync(dirname(path), { recursive: true }); // I/O 卫生:父目录不存在则建
  const state: PersistedState = { snapshot: engine.snapshot(), config };
  writeFileSync(path, JSON.stringify(state, null, 2), "utf-8");
}

/** 逐席完成选都。电脑走引擎策略，真人选首个候选，失败立即报告席位和原因。 */
export function autoSetup(e: GameEngine): void {
  while (e.phase === "Setup") {
    const idx = e.currentSetupPlayerIndex;
    if (idx < 0) throw new Error("自动选都失败，当前没有待选座位");
    if (e.players[idx].isBot) {
      if (!e.aiSetupStep()) throw new Error(`电脑座位 ${idx} 无法推进选都`);
      continue;
    }
    const result = e.pickCapital(idx, e.firstAvailableCapitalIndex());
    if (!result.ok) throw new Error(`座位 ${idx} 自动选都失败，${result.reason}`);
  }
}

export function boardOf(e: GameEngine) {
  const tiles = e.board.tiles.map(({ index, propertyId, name }) => {
    const def = e.catalog.get(propertyId)!;
    const owner = e.findOwner(propertyId);
    return {
      index,
      id: propertyId,
      name,
      type: "Property" as const,
      group: def.group,
      owner: owner?.guohao ?? null,
      level: owner === null ? 0 : findHolding(owner, propertyId)!.level,
    };
  });
  return {
    tiles,
  };
}
