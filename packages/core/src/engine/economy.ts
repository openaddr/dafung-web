// 城池购入、升级、估价及确认破产后的资产处置。付款与清算流程见 bankruptcy.ts。
import type { Player, PropertyHolding } from "./model";
import { createPropertyHolding, defenseAfterUpgrade } from "./defense";
import { findHolding } from "./player";
import { INITIAL_CITY_LEVEL } from "./constants";

/** 城池档位(ADR-0034 四档城制;ADR-0042 决策 3 数据面显式化):单字中文口径,
 *  地图 JSON 逐城必配(`"tier": "名"`),loadMap 白名单校验,零兜底。
 *  两字显示名(县城/郡城/奇城/名城)唯一源 = theme.ts cityTierNames。 */
export type CityTier = "县" | "郡" | "奇" | "名";

/** CityTier 全集(loadMap 合法值白名单的唯一事实源)。 */
export const CITY_TIERS = ["县", "郡", "奇", "名"] as const;

/** 地产定义。
 *  本作无过路费/升级费:自己到达己城可选免费扩军;他人落城不升级,
 *  仅当城主对该访客的珍宝交涉选择公道买卖且成交时 +1 级(满级封顶)。 */
export interface PropertyDef {
  id: string;
  group: string; // 'a'..'h'
  tier: CityTier; // 城池档位(县/郡/奇/名):逐城必配,loadMap 校验;购价与坐地起价曲线形状随档走
  purchasePrice: number;
  maxLevel: number; // 最高等级(地图逐图必配,loadMap 校验;持有等级 1..maxLevel,购入/建都即 Lv.1)
  valueByLevel: number[]; // 各等级变卖价(#671 正名,旧称「城池价值」),长度 = maxLevel，从 1 级起按等级排
  buildCost: number;
  resupply: number; // 地图基础补给（两/次），实际银两按都城等级折算
  /** 坐地起价加价值(per-level,两;按 1..maxLevel 顺序):premiumPriceOf = 指导价×乘数 + 加值。地图逐城必配,长度由 loadMap 校验。 */
  tradeAdd: number[];
  /** 坐地起价乘数(per-level;按 1..maxLevel 顺序):同上公式。地图逐城必配,长度由 loadMap 校验。 */
  tradeMult: number[];
}

/** 成交和已满级时返回实际等级，城防升级成功后按该等级记录战报。 */
export type TransactionResult =
  | { status: "Ok"; newLevel: number }
  | { status: "InsufficientFunds" }
  | { status: "NotOwned" }
  | { status: "AlreadyMaxLevel"; newLevel: number };

export const canUpgrade = (h: PropertyHolding): boolean => h.level < h.maxLevel;

/** 购买无主地产(购入即为 Lv.1,防御=满值——购入即易主,#1386)。现金不足拒绝。 */
export function buy(buyer: Player, def: PropertyDef): TransactionResult {
  if (buyer.cash < def.purchasePrice) return { status: "InsufficientFunds" };
  buyer.cash -= def.purchasePrice;
  buyer.properties.push(createPropertyHolding(def, INITIAL_CITY_LEVEL));
  return { status: "Ok", newLevel: INITIAL_CITY_LEVEL };
}

export type BeforeUpgrade = Pick<PropertyHolding, "level" | "defense" | "burning">;

/** 免费升级自有城池，满级或未持有时拒绝。 */
export function upgrade(
  owner: Player,
  def: PropertyDef,
):
  | { status: "Ok"; newLevel: number; previous: BeforeUpgrade }
  | Exclude<TransactionResult, { status: "Ok" }> {
  const h = findHolding(owner, def.id);
  if (!h) return { status: "NotOwned" };
  const previous = tryUpgradeHolding(h);
  if (previous === null) return { status: "AlreadyMaxLevel", newLevel: h.level };
  return { status: "Ok", newLevel: h.level, previous };
}

/** 城防升级与公道买卖共用。实际升级才清除燃烧，护盾和伤害排行保留。 */
export function tryUpgradeHolding(h: PropertyHolding): BeforeUpgrade | null {
  if (!canUpgrade(h)) return null;
  const previous = { level: h.level, defense: h.defense, burning: h.burning };
  h.level += 1;
  h.defense = defenseAfterUpgrade(h.defense, h.level).defense;
  h.burning = null;
  return previous;
}

/** 变卖价由地图的 valueByLevel 按 1..maxLevel 逐级定义。 */
export function sellValueOf(def: Pick<PropertyDef, "valueByLevel">, level: number): number {
  return def.valueByLevel[level - INITIAL_CITY_LEVEL];
}

/** 城池当前等级的珍宝议价乘数与加值。 */
export function cityTradeTermsOf(
  def: Pick<PropertyDef, "tradeAdd" | "tradeMult">,
  level: number,
): { multiplier: number; addition: number } {
  const index = level - INITIAL_CITY_LEVEL;
  return { multiplier: def.tradeMult[index], addition: def.tradeAdd[index] };
}

/** 破产时解除所有城池的持有。债主取得余银和珍宝，无债主时余银归银行、珍宝销毁。 */
export function seizeBankruptAssets(
  player: Player,
  creditor: Player | null,
): Pick<Player, "properties" | "treasures"> {
  const seized = { properties: player.properties, treasures: player.treasures };
  if (creditor) {
    creditor.cash += player.cash;
    creditor.treasures.push(...player.treasures);
  }
  player.cash = 0;
  player.properties = [];
  player.treasures = [];
  player.isBankrupt = true;
  return seized;
}
