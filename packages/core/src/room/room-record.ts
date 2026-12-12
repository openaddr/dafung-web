// 房间记录与水合(#427 单源):RoomRecord 落盘形状 + 「记录 → 引擎」重建纯逻辑,
// 全仓唯一实现(此前 room-persistence.ts 的死拷贝与 room.ts 的本地等价在此收口)。
// 零 node 依赖、零 fs，单机房间可直接使用；
// 地图经 mapProvider 注入、骰子由 config.seed 经 core createDice 构造,无任何默认图/全局兜底:
// 快照存在而缺 mapId 或加载器 = 记录损坏,当场抛(恢复期由 RoomRegistry.restoreAll
// 的「跳过不可恢复房间」接住并告警移除)。房间编排与宿主持久化适配器同源消费本模块。
import { GameEngine } from "../engine/authority";
import type { EngineConfig, SeatConfig } from "../engine/authority";
import type { LoadedMap } from "../engine/board-loader";
import { createDice } from "../engine/dice";
import type { RoomSubmissions } from "./player-submissions";
import type { ReactionDeadline } from "./reaction-deadline";

export interface HostConfig {
  seed?: number;
  target?: number;
}

/** 持久化的座位:去掉运行时的 WebSocket 句柄等不可序列化字段。 */
export interface PersistedSeat {
  kind: "human" | "bot";
  token: string | null;
  /** 最近一次归座的重连身份。null 只表示从未建立过连接。 */
  reconnectId: string | null;
  /** 加入者预设国号(旧记录无此字段 → null);重名前缀在开局时统一分配。 */
  guohao: string | null;
}

/** 落盘的房间记录:RoomSession 的纯数据投影。 */
export interface RoomRecord {
  roomId: string;
  seatCount: number;
  seats: PersistedSeat[];
  hostSeat: number;
  /** 托管座位集(ADR-0028 单一开关);重连不清除,只有本人收回/看门狗代开。 */
  autoPilot: number[];
  /** 各席托管权限的修订号，与开关和提交回执同一笔保存。 */
  autopilotRevisions: number[];
  hostConfig: HostConfig;
  /** 房间所选地图 id;null=未选图。恢复时据此重新加载对应地图。 */
  mapId: string | null;
  submissions: RoomSubmissions;
  snapshot: ReturnType<GameEngine["snapshot"]> | null;
  /** 活窗的权威绝对截止时刻，与局面和提交回执同一笔落盘。 */
  reactionDeadline?: ReactionDeadline;
  /** 选技开窗时刻随候选和回执保存，重启后按本房间的停摆时长继续计时。 */
  skillDecisionTiming?: { key: string; openedAt: number };
}

export function skillDecisionKey(
  snapshot: RoomRecord["snapshot"],
  revision: number,
): string | undefined {
  if (snapshot?.turnPhase === "AwaitingRoundSkillDraft") return `roundDraft/${snapshot.round}`;
  if (snapshot?.turnPhase === "AwaitingSkillSwap") return `skillSwap/${revision}`;
  return undefined;
}

/** 全新引擎(引擎构造三行;调用点恒显式传图,无默认图分支)。 */
export function createEngine(
  config: EngineConfig,
  startSetup: boolean,
  map: LoadedMap,
): GameEngine {
  const engine = new GameEngine(map.board, map.catalog, createDice(config.seed), config);
  if (startSetup) engine.beginCapitalSelection();
  return engine;
}

/** 持久化座位 → 构造座位壳(水合重建引擎用;引擎按快照覆盖,名字仅占位)。 */
function dummySeats(n: number): SeatConfig[] {
  return Array.from({ length: n }, (_, i) => ({ name: `座 ${i + 1}`, isBot: false }));
}

/** RoomRecord 快照 → 引擎(唯一实现)。null = Lobby 态(未开局)。
 *  mapProvider:按 mapId 返回 LoadedMap(恢复时用对应地图重建引擎,而非全局默认图)。
 *  reactionWindowMs(#284):registry 的 env 覆盖值随恢复透传(>0 才生效),重启后
 *  新开的反应窗与重启前同长(已挂起窗的 windowMs 在快照内保真,不经此)。 */
export function engineFromRecord(
  rec: RoomRecord,
  mapProvider?: (mapId: string) => LoadedMap,
  reactionWindowMs?: number,
): GameEngine | null {
  if (!rec.snapshot) return null;
  if (!rec.mapId || !mapProvider)
    throw new Error(`房间 ${rec.roomId}:快照存在但缺地图 id 或加载器(记录损坏)`);
  const map = mapProvider(rec.mapId);
  const engine = createEngine(
    {
      seats: dummySeats(rec.seatCount),
      ...rec.hostConfig,
      mapId: rec.mapId,
      // hostConfig.target 是产品面字段名,引擎侧叫 targetNetWorth——显式映射(startGame 同款);
      // 房主未定制时回退地图顶层目标,自定义地图恢复不再静默回 30000。
      // 起手现金产品面无旋钮,恒随地图顶层(与 startGame 同语义,ADR-0041 引擎无缺省)。
      targetNetWorth: rec.hostConfig.target ?? map.targetNetWorth,
      startingCash: map.startingCash,
      // 起手珍宝(件/人)同上,恒随地图顶层(#1100)。
      startingTreasures: map.startingTreasures,
      // #284:反应窗时长覆盖随恢复透传(缺省走 core 常量表)
      ...(reactionWindowMs != null && reactionWindowMs > 0 ? { reactionWindowMs } : {}),
    },
    false,
    map,
  );
  engine.restoreFromSnapshot(rec.snapshot);
  return engine;
}
