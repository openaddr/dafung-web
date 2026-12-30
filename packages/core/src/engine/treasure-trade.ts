import type { GameEngine } from "./authority";
import { canUpgrade } from "./economy";
import { drawableJinnangCount } from "./jinnang";
import { requireHolding } from "./player";
import { treasureRecordOf } from "./player-record";
import { guidePriceOf, premiumPriceOf } from "./treasures";
import { fairTradeDrawCount } from "./trend-trade";

/** 交涉只记录交易城编号和城主座位。报价与交割再按编号读取城池定义。 */
export interface TreasureVisit {
  propertyId: string;
  ownerIdx: number;
}

export function copyTreasureVisit(visit: TreasureVisit | null): TreasureVisit | null {
  return visit === null ? null : { propertyId: visit.propertyId, ownerIdx: visit.ownerIdx };
}

export function requireTreasureVisit(
  visit: TreasureVisit | null,
  seatCount: number,
): TreasureVisit {
  if (visit === null) throw new Error("珍宝交涉缺少城主记录");
  const { ownerIdx } = visit;
  if (!Number.isSafeInteger(ownerIdx) || ownerIdx < 0 || ownerIdx >= seatCount)
    throw new Error(`珍宝交涉的城主座位无效：${ownerIdx}`);
  return visit;
}

/** 两种出售方式都需要指定珍宝。不交易直接提交。 */
const SALE_LABELS = { fair: "公道买卖", premium: "坐地起价" } as const;
export const TREASURE_TRADE_LABELS = Object.freeze({ skip: "不交易", ...SALE_LABELS });

export type TreasureSaleMode = keyof typeof SALE_LABELS;
export type TreasureTradeMode = keyof typeof TREASURE_TRADE_LABELS;
export type TreasureOwnerAction = { type: "skip" } | { type: TreasureSaleMode; treasureId: string };
export type TreasureOwnerCommand = { type: "resolveTreasureOwner"; action: TreasureOwnerAction };

export function isTreasureSaleMode(mode: unknown): mode is TreasureSaleMode {
  return typeof mode === "string" && Object.hasOwn(SALE_LABELS, mode);
}

/** 授权按提交名先列 skip。引擎选项先列两档报价，末项用诊断编号 decline。 */
export const TREASURE_TRADE_MODES = Object.freeze(
  Object.keys(TREASURE_TRADE_LABELS) as TreasureTradeMode[],
);

export function treasureOwnerChoices() {
  return [
    ...Object.entries(SALE_LABELS).map(([id, label]) => ({ id, label, available: true })),
    { id: "decline", label: TREASURE_TRADE_LABELS.skip, available: true },
  ];
}

export function tradeCityOf(engine: GameEngine, propertyId: string) {
  const def = engine.catalog.get(propertyId);
  if (def === null) throw new Error(`珍宝交涉的城池 ${propertyId} 不在目录中`);
  return def;
}

/** 报价和交割各自按当前局面读取交易城和城主。 */
export function currentTreasureTrade(engine: GameEngine) {
  const { propertyId, ownerIdx } = requireTreasureVisit(
    engine.treasureVisitor,
    engine.players.length,
  );
  const def = tradeCityOf(engine, propertyId);
  return { def, ownerIdx, owner: engine.players[ownerIdx] };
}

/** 城主面板和代打共用报价，只有 quote 里的字段随选项集下发。 */
export function quoteTreasureTrade(engine: GameEngine) {
  const trade = currentTreasureTrade(engine);
  const { def, owner } = trade;
  const holding = requireHolding(owner, def.id);
  const drawLimit = fairTradeDrawCount(engine.trend);
  const choices = engine.choicesFor();
  const quote = {
    modes: TREASURE_TRADE_MODES.filter((mode) =>
      choices.some(({ id, available }) => available && id === (mode === "skip" ? "decline" : mode)),
    ),
    fairUpgradesCity: canUpgrade(holding),
    fairDrawCount: drawLimit === 0 ? null : Math.min(drawLimit, drawableJinnangCount(engine)),
    candidates: owner.treasures.map((treasure) => {
      const guidePrice = guidePriceOf(treasure.level);
      return {
        ...treasureRecordOf(treasure),
        guidePrice,
        premiumPrice: premiumPriceOf(guidePrice, def, holding.level),
      };
    }),
  };
  return { ...trade, holding, quote };
}
