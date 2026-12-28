import { WORLD_TRENDS, type WorldTrend } from "./world-trend";

/** 城主报价预览与实际交割共用。预告轮仍按平时规则成交。 */
export function fairTradeDrawCount(trend: WorldTrend | null): number {
  return trend !== null && trend.phase === "active" && trend.name === "百业兴旺"
    ? WORLD_TRENDS.百业兴旺.drawCount
    : 0;
}
