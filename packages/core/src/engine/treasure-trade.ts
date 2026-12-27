import type { GameEngine } from "./authority";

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

/** 报价、提交校验和交割各自按当前局面读取交易城和城主。 */
export function currentTreasureTrade(engine: GameEngine) {
  const { def, ownerIdx } = engine.treasureVisitor!;
  return { def, ownerIdx, owner: engine.players[ownerIdx] };
}
