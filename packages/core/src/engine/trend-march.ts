import { WORLD_TRENDS, type PublicTrend, type WorldTrend } from "./world-trend";

/** 只在本次行军取值，额外回合沿用当前轮，不写入急行令的累计步数。 */
export function trendMarchBonus(trend: WorldTrend | PublicTrend | null): number {
  return trend !== null && trend.phase === "active" && trend.name === "急行千里"
    ? WORLD_TRENDS.急行千里.bonus
    : 0;
}
