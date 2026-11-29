// 地图加载器:把 MapData(JSON)校验并构建为运行时对象(Board + catalog + 属性)。
// 主路 = tiles 数组顺序闭合环。校验失败抛可读错误。
// 地图 schema 类型随域走(#326 types.ts 解散,ADR-0019):地图 JSON 契约由本文件拥有
// (loadMap 是它唯一的解释者)。
import { createBoard, TILE_EVENTS } from "./board";
import type { Board, BoardPos, TileDef } from "./board";
import type { CityTier, PropertyDef } from "./economy";
import { CITY_TIERS } from "./economy";
import { INITIAL_CITY_LEVEL, MAX_CITY_LEVEL, MIN_TILE_DIST } from "./constants";
import { findTooClosePairs } from "./geometry";

// ── 地图 JSON schema(内置图与目录装载)──
export interface MapData {
  version: number;
  targetNetWorth: number;
  startingCash: number;
  /** 起手珍宝(件/人,必配;0=不发,#1100 起手珍宝)。 */
  startingTreasures: number;
  /** 等级上限(逐图必配,loadMap 校验 1..4 整数;城池持有等级 1..maxLevel)。 */
  maxLevel: number;
  /** 都城补给(两/次)的地图级固定值(必配,loadMap 校验);不随城池等级变化。 */
  resupply: number;
  tiles: MapTile[];
}

export interface MapTile {
  id: string;
  name: string;
  pos: number[]; // [x, y]，均须为有限数
  type?: "Property"; // 可省略。配置时唯一合法格型为 "Property"。
  group?: string; // 区域分组字母(Theme.groupNames a–h):城池格必配,loadMap 校验
  /** 城池档位(县/郡/奇/名,单字中文,ADR-0034 四档城制;ADR-0042 决策 3 数据面显式化):
   *  城池格必配,loadMap 白名单校验;两字显示名见 Theme.cityTierNames。 */
  tier: CityTier;
  price: number; // 购价(两):有限非负数,免费城显式写 0
  buildCost: number; // 建城费(两):有限非负数
  /** 各等级变卖价(#671 正名,旧称「城池价值」),长度 = maxLevel，按 1..maxLevel 顺序。 */
  valueByLevel?: number[];
  /** 坐地起价加价值(per-level,两):与 PropertyDef 同义。城池格必配,长度 = maxLevel。 */
  tradeAdd: number[];
  /** 坐地起价乘数(per-level):与 PropertyDef 同义。城池格必配,长度 = maxLevel。 */
  tradeMult: number[];
  /** 特殊城池固定事件(可选)：招贤、商市或珍宝。无此字段为普通城。 */
  event?: string;
}

const SUPPORTED_VERSION = 1;

export interface MapCatalog {
  get(id: string | null): PropertyDef | null;
  groupMembers(group: string): string[];
}

export interface LoadedMap {
  board: Board;
  properties: PropertyDef[];
  tiles: TileDef[];
  catalog: MapCatalog;
  targetNetWorth: number;
  startingCash: number;
  startingTreasures: number;
}

function fail(msg: string): never {
  throw new Error(`地图校验失败:${msg}`);
}

/**
 * 把已解析的地图 JSON 校验并构建为运行时对象。
 * 入参用 unknown:JSON import 推断的字面量类型(如 consequence.kind: string)
 * 与判别联合不兼容,内部统一 cast 成 MapData 再校验。
 * (曾设 opts.lenient 宽松档与 migrate() 版本迁移脚手架,均服务已退役的编辑器/
 * 自建地图通路,零生产消费随裁决删除;将来真出 v2 schema 时再在此加转换。)
 */
export function loadMap(data: unknown): LoadedMap {
  const d = data as MapData;
  if (d.version !== SUPPORTED_VERSION) {
    fail(`不支持的地图版本 ${d.version}(当前支持 v${SUPPORTED_VERSION})`);
  }
  if (!Array.isArray(d.tiles) || d.tiles.length === 0) fail("tiles 为空");

  if (
    !Number.isInteger(d.maxLevel) ||
    d.maxLevel < INITIAL_CITY_LEVEL ||
    d.maxLevel > MAX_CITY_LEVEL
  ) {
    fail(
      `maxLevel 必配且须为 ${INITIAL_CITY_LEVEL}..${MAX_CITY_LEVEL} 的整数(当前:${String(d.maxLevel)})`,
    );
  }
  const maxLevel = d.maxLevel;
  if (typeof d.resupply !== "number") {
    fail("缺顶层 resupply(都城补给,两/次,固定值)");
  }
  const resupply = d.resupply;
  if (typeof d.targetNetWorth !== "number") {
    fail("缺顶层 targetNetWorth(胜利线,纯现金口径)");
  }
  if (typeof d.startingCash !== "number") {
    fail("缺顶层 startingCash(起手现金)");
  }
  if (typeof d.startingTreasures !== "number") {
    fail("缺顶层 startingTreasures(起手珍宝,件/人;0=不发)");
  }
  if (!Number.isInteger(d.startingTreasures) || d.startingTreasures < 0) {
    fail(`startingTreasures 必配且须为 ≥0 的整数(当前:${String(d.startingTreasures)})`);
  }

  // tiles + 坐标
  const idToIdx = new Map<string, number>();
  const positions: BoardPos[] = [];
  const tiles: TileDef[] = d.tiles.map((t, i) => {
    if (typeof t.id !== "string" || t.id.length === 0) {
      fail(`第 ${i + 1} 格 id 须为非空字符串`);
    }
    if (idToIdx.has(t.id)) fail(`重复的 tile id:${t.id}`);
    idToIdx.set(t.id, i);
    if (!Array.isArray(t.pos) || t.pos.length !== 2) fail(`第 ${i + 1} 格 pos 格式错误`);
    const [x, y] = t.pos;
    if (!Number.isFinite(x)) fail(`第 ${i + 1} 格 pos[0] 须为有限数`);
    if (!Number.isFinite(y)) fail(`第 ${i + 1} 格 pos[1] 须为有限数`);
    const pos: BoardPos = { x, y };
    positions.push(pos);
    if (t.type !== undefined && t.type !== "Property") {
      fail(`第 ${i + 1} 格 type 值非法(唯一合法格型 "Property";特殊城池行为改由 event 字段承载)`);
    }
    // 特殊城池 event 字段(#824,ADR-0037):值合法性响亮校验。
    let event: TileDef["event"];
    if (t.event != null) {
      if (!(TILE_EVENTS as readonly string[]).includes(t.event)) {
        fail(`第 ${i + 1} 格 event 非法值「${t.event}」(合法:${TILE_EVENTS.join("/")})`);
      }
      event = t.event as TileDef["event"]; // 合法性已由上方白名单校验,此处收窄为联合
    }
    return {
      index: i,
      name: t.name,
      position: pos,
      propertyId: t.id,
      ...(event != null ? { event } : {}),
    };
  });

  // 坐标不重叠:最小间距(含完全重合),防止城池 UI 互相压盖。阈值 = MIN_TILE_DIST。
  const tooClose = findTooClosePairs(positions, MIN_TILE_DIST);
  if (tooClose.length) {
    const [i, j] = tooClose[0];
    fail(`第 ${i + 1} 格与第 ${j + 1} 格距离过近,UI 会重叠(需 ≥ ${MIN_TILE_DIST})`);
  }

  // properties(全城池制 #826:每格都是城池、全部入册;普城/事件城同口径,ADR-0024/#825)
  const properties: PropertyDef[] = [];
  d.tiles.forEach((t, i) => {
    const values = t.valueByLevel;
    if (!Array.isArray(values) || values.length !== maxLevel) {
      fail(`第 ${i + 1} 城 valueByLevel 长度必须等于等级数 ${maxLevel}(Lv1..Lv${maxLevel})`);
    }
    if (!Array.isArray(t.tradeAdd) || t.tradeAdd.length !== maxLevel) {
      fail(`第 ${i + 1} 城 tradeAdd 必配且长度必须等于等级数 ${maxLevel}(Lv1..Lv${maxLevel})`);
    }
    if (!Array.isArray(t.tradeMult) || t.tradeMult.length !== maxLevel) {
      fail(`第 ${i + 1} 城 tradeMult 必配且长度必须等于等级数 ${maxLevel}(Lv1..Lv${maxLevel})`);
    }
    if (!Number.isFinite(t.price) || t.price < 0) {
      fail(`第 ${i + 1} 城 price 必配且须为有限非负数(免费城显式写 0)`);
    }
    if (!Number.isFinite(t.buildCost) || t.buildCost < 0) {
      fail(`第 ${i + 1} 城 buildCost 必配且须为有限非负数`);
    }
    if (!t.group) {
      fail(`第 ${i + 1} 城 group 必配(区域分组字母,Theme.groupNames a–h)`);
    }
    // 城池档位(ADR-0042 决策 3):逐城必配 + 白名单校验,零兜底——
    // 配置即唯一事实源,不搞「按数值形状反推档位」的分类函数(第二事实源)。
    if (!(CITY_TIERS as readonly string[]).includes(t.tier)) {
      fail(`第 ${i + 1} 城 tier 必配且须为 ${CITY_TIERS.join("/")}(当前:${String(t.tier)})`);
    }
    properties.push({
      id: t.id,
      group: t.group,
      tier: t.tier,
      purchasePrice: t.price,
      maxLevel,
      valueByLevel: values,
      buildCost: t.buildCost,
      resupply, // 地图顶层固定值注入,城侧不逐城配置
      tradeAdd: t.tradeAdd,
      tradeMult: t.tradeMult,
    });
  });

  // catalog(按 id / 按 group 查询)
  const byId = new Map(properties.map((p) => [p.id, p]));
  const byGroup = properties.reduce<Map<string, string[]>>((m, p) => {
    const arr = m.get(p.group) ?? [];
    arr.push(p.id);
    m.set(p.group, arr);
    return m;
  }, new Map());
  const catalog: MapCatalog = {
    get(id) {
      return id ? (byId.get(id) ?? null) : null;
    },
    groupMembers(group) {
      return byGroup.get(group) ?? [];
    },
  };

  const board = createBoard(tiles);
  return {
    board,
    properties,
    tiles,
    catalog,
    targetNetWorth: d.targetNetWorth,
    startingCash: d.startingCash,
    startingTreasures: d.startingTreasures,
  };
}
