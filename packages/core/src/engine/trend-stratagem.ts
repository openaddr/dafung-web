import type { Dice } from "./dice";
import type { PublicTrend, WorldTrend } from "./world-trend";

/** 轮首按名称等概率抽取，不看牌库张数或当前能否使用。 */
export const STRATAGEM_CARDS = [
  "投石",
  "冲车",
  "布防",
  "增援",
  "急行令",
  "寻宝",
  "火烧连营",
  "挟天子以令诸侯",
] as const;

export interface Stratagem {
  readonly cardId: (typeof STRATAGEM_CARDS)[number];
  readonly usedSeats: readonly number[];
}

export function drawStratagem(dice: Dice): Stratagem {
  const cardId = STRATAGEM_CARDS[Math.floor(dice.nextFloat() * STRATAGEM_CARDS.length)];
  return { cardId, usedSeats: [] };
}

export function validateStratagem(trend: WorldTrend, seatCount: number): void {
  const { stratagem } = trend;
  if (trend.name !== "锦囊妙计" || trend.phase !== "active") {
    if (stratagem !== undefined) throw new Error("快照在锦囊妙计生效前公开了牌名");
    return;
  }
  if (
    stratagem == null ||
    !STRATAGEM_CARDS.includes(stratagem.cardId) ||
    !Array.isArray(stratagem.usedSeats) ||
    new Set(stratagem.usedSeats).size !== stratagem.usedSeats.length ||
    stratagem.usedSeats.some((seat) => !Number.isSafeInteger(seat) || seat < 0 || seat >= seatCount)
  )
    throw new Error("快照缺少有效的妙计牌名或用计记录");
}

/** 额外回合沿用本轮的公布名称和用计记录。 */
export function availableStratagem(trend: WorldTrend | PublicTrend | null, seat: number) {
  if (trend === null || trend.name !== "锦囊妙计" || trend.phase !== "active") return null;
  const { stratagem } = trend;
  if (stratagem === undefined) throw new Error("锦囊妙计未公布本轮牌名");
  return stratagem.usedSeats.includes(seat) ? null : stratagem.cardId;
}

/** 权威与座位都在宣布出牌时记账，避免再次揭晓活动。 */
export function spendStratagem<T extends WorldTrend | PublicTrend>(
  trend: T | null,
  seat: number,
  cardId: string,
): T {
  if (trend === null || trend.stratagem === undefined || availableStratagem(trend, seat) !== cardId)
    throw new Error(`座位 ${seat} 本轮不能使用妙计【${cardId}】`);
  const { stratagem } = trend;
  return { ...trend, stratagem: { ...stratagem, usedSeats: [...stratagem.usedSeats, seat] } };
}
