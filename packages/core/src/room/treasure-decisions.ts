import type { GameEngine } from "../engine/authority";
import { canUpgrade } from "../engine/economy";
import { drawableJinnangCount } from "../engine/jinnang";
import { requireHolding } from "../engine/player";
import { treasureRecordOf, type TreasureRecord } from "../engine/player-record";
import { guidePriceOf, premiumPriceOf } from "../engine/treasures";
import {
  currentTreasureTrade,
  TREASURE_TRADE_MODES,
  type TreasureTradeMode,
} from "../engine/treasure-trade";
import { fairTradeDrawCount } from "../engine/trend-trade";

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
  /** 未生效时为 null，生效但两堆均空时为 0。 */
  fairDrawCount: number | null;
  candidates: readonly TreasureTradeCandidate[];
}

/** 城主的候选与报价沿用交割、升级规则。报价随选项集仅投给城主。 */
export function treasureDecisionOf(engine: GameEngine): TreasureDecision {
  const { def, owner } = currentTreasureTrade(engine);
  const holding = requireHolding(owner, def.id);
  const drawLimit = fairTradeDrawCount(engine.trend);
  return {
    kind: "treasureOwner",
    tileIndex: engine.tileIndexOfProperty(def.id),
    visitorSeat: engine.activeIndex,
    modes: TREASURE_TRADE_MODES,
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
}
