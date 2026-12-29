import { WORLD_TRENDS, type WorldTrend } from "./world-trend";

/** 牌面、选城预览和最终结算共用恢复量，城池防御上限另行截断。 */
export function recoveryAmount(
  base: number,
  trend: Pick<WorldTrend, "name" | "phase"> | null,
): number {
  return trend !== null && trend.phase === "active" && trend.name === "坚壁清野"
    ? base * WORLD_TRENDS.坚壁清野.multiplier
    : base;
}
