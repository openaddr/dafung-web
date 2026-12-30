import type { GameEngine } from "./authority";
import { tileIndexOfProperty } from "./board";
import { awardCityReward } from "./city-damage";
import {
  expansionOf,
  publishTrend,
  WORLD_TRENDS,
  type PublicTrend,
  type WorldTrend,
} from "./world-trend";

/** 购地报价与实际接城共用同一席的活动资格，预览不占用领奖次数。 */
export function expansionRewardOf<T extends WorldTrend | PublicTrend>(
  trend: T | null,
  seat: number,
  propertyId: string,
) {
  if (trend === null) return null;
  const progressBySeat = expansionOf(trend);
  if (progressBySeat === null) return null;
  const progress = progressBySeat[seat];
  if (progress.rewardedCity !== null || progress.openingCities.includes(propertyId)) return null;
  return { amount: WORLD_TRENDS.开疆拓土.cash, trend, progressBySeat };
}

/** 购城付清后和攻陷交接后，按实际接手的座位结算。 */
export function rewardExpansion(g: GameEngine, seat: number, propertyId: string): void {
  const reward = expansionRewardOf(g.trend, seat, propertyId);
  if (reward === null) return;
  const { amount, trend, progressBySeat } = reward;
  const expansion = [...progressBySeat];
  expansion[seat] = { ...expansion[seat], rewardedCity: propertyId };
  publishTrend(g, { ...trend, expansion });
  const city = g.board.at(tileIndexOfProperty(g.board, propertyId));
  awardCityReward(
    g,
    seat,
    propertyId,
    {
      amount,
      reason: "trend-expansion",
      description: `取得「${city.name}」，获「开疆拓土」奖励`,
      audit: "trendExpansion",
    },
    { cityReward: { propertyId } },
  );
}
