// 地产交易:购买、升级、破产裁决(本作无过路费/升级费:自己到达己城可选免费扩军,
// 他人落城走珍宝交涉——公道买卖成交才升级;收入全靠卖珍宝与都城补给)。
// 地产类型随域走(#326 types.ts 解散,ADR-0019):地产定义/交易结果/坐地起价公式由本文件拥有。
import type { Player, PropertyHolding } from "./model";
import { createPropertyHolding, resetToFull, resetTransferredHolding } from "./defense";
import { findHolding } from "./player";
import { INITIAL_CITY_LEVEL } from "./constants";

/** 城池档位(ADR-0034 四档城制;ADR-0042 决策 3 数据面显式化):单字中文口径,
 *  地图 JSON 逐城必配(`"tier": "名"`),loadMap 白名单校验,零兜底。
 *  两字显示名(县城/郡城/奇城/名城)唯一源 = theme.ts cityTierNames。 */
export type CityTier = "县" | "郡" | "奇" | "名";

/** CityTier 全集(loadMap 合法值白名单的唯一事实源)。 */
export const CITY_TIERS = ["县", "郡", "奇", "名"] as const;

/** 地产定义。BuildCost=选都建城费;Resupply=都城补给(固定值,不随等级)。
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
  resupply: number; // 都城补给(两/次,固定;地图顶层 resupply 注入,城侧不逐城配置)
  /** 坐地起价加价值(per-level,两;按 1..maxLevel 顺序):premiumPriceOf = 指导价×乘数 + 加值。地图逐城必配,长度由 loadMap 校验。 */
  tradeAdd: number[];
  /** 坐地起价乘数(per-level;按 1..maxLevel 顺序):同上公式。地图逐城必配,长度由 loadMap 校验。 */
  tradeMult: number[];
}

/** 交易结果(判别联合):Ok/AlreadyMaxLevel 恒带 newLevel(等级口径唯一出处),
 *  其余失败态不带——ADR-0015 城池宣告读 newLevel 时由 status 窄化保证,无需兜底。 */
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

/** 升级自有地产(L+1,免费——自己到达己城可选扩军,本作无升级费)。满级/未持有拒绝。
 *  升级=等级变动,防御重置新等级满值(升级回满=奖励,#1386)。 */
export function upgrade(owner: Player, def: PropertyDef): TransactionResult {
  const h = findHolding(owner, def.id);
  if (!h) return { status: "NotOwned" };
  if (!canUpgrade(h)) return { status: "AlreadyMaxLevel", newLevel: h.level };
  h.level += 1;
  resetToFull(h);
  return { status: "Ok", newLevel: h.level };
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

/**
 * 破产裁决:玩家无法清偿债务时淘汰,资产(含都城地产)转移给债主(无债主归银行/销毁)。
 * 返回是否触发破产。都城补给为正收入,不走此路径。
 */
export function settleDebt(player: Player, creditor: Player | null, amount: number): boolean {
  if (player.cash >= amount) {
    player.cash -= amount;
    if (creditor) creditor.cash += amount;
    return false;
  }
  seizeBankruptAssets(player, creditor);
  return true;
}

/** 实际破产的资产处置:余现金整扫债主,城池与珍宝转债主;无债主则归银行/销毁。
 *  清算中明确认破产也使用此口,不受玩家现金是否足额影响。玩家离场由清算域善后。 */
export function seizeBankruptAssets(
  player: Player,
  creditor: Player | null,
): Pick<Player, "properties" | "treasures"> {
  const seized = { properties: player.properties, treasures: player.treasures };
  if (creditor) creditor.cash += player.cash;
  player.cash = 0;
  if (creditor) {
    for (const h of player.properties) resetTransferredHolding(h);
    creditor.properties.push(...player.properties);
    creditor.treasures.push(...player.treasures);
  }
  player.properties = [];
  player.treasures = [];
  player.isBankrupt = true;
  return seized;
}
