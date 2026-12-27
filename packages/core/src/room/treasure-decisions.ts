import type { GameEngine } from "../engine/authority";
import { canUpgrade } from "../engine/economy";
import { requireHolding } from "../engine/player";
import { treasureRecordOf, type TreasureRecord } from "../engine/player-record";
import { guidePriceOf, premiumPriceOf } from "../engine/treasures";
import {
  currentTreasureTrade,
  TREASURE_TRADE_MODES,
  type TreasureTradeMode,
} from "../engine/treasure-trade";

export type TreasureTradeIntent =
  | { type: "chooseTreasureMode"; mode: TreasureTradeMode }
  | { type: "selectTreasure"; treasureId: string };

export interface TreasureTradeCandidate extends TreasureRecord {
  guidePrice: number;
  premiumPrice: number;
}

export interface TreasureDecision {
  kind: "treasureOwner";
  tileIndex: number;
  visitorSeat: number;
  modes: readonly TreasureTradeMode[];
  fairUpgradesCity: boolean;
  candidates: readonly TreasureTradeCandidate[];
}

/** 城主的候选与报价沿用交割、升级规则。报价随选项集仅投给城主。 */
export function treasureDecisionOf(engine: GameEngine): TreasureDecision {
  const { def, owner } = currentTreasureTrade(engine);
  const holding = requireHolding(owner, def.id);
  return {
    kind: "treasureOwner",
    tileIndex: engine.tileIndexOfProperty(def.id),
    visitorSeat: engine.activeIndex,
    modes: TREASURE_TRADE_MODES,
    fairUpgradesCity: canUpgrade(holding),
    candidates: owner.treasures.map((treasure) => {
      const guidePrice = guidePriceOf(treasure.level);
      return {
        ...treasureRecordOf(treasure),
        guidePrice,
        premiumPrice: premiumPriceOf(guidePrice, def, holding.level),
      };
    }),
  };
}
