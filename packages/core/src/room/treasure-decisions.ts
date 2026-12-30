import type { GameEngine } from "../engine/authority";
import type { TreasureRecord } from "../engine/player-record";
import { quoteTreasureTrade, type TreasureTradeMode } from "../engine/treasure-trade";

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
  const { def, quote } = quoteTreasureTrade(engine);
  return {
    kind: "treasureOwner",
    tileIndex: engine.tileIndexOfProperty(def.id),
    visitorSeat: engine.activeIndex,
    ...quote,
  };
}
