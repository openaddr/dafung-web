import type { GameEngine } from "./authority";
import { lapsToTarget, roundsPerLap } from "./bot-city-outlook";
import { cityIncomeOf, planCityIncome } from "./city-income";
import { INITIAL_CITY_LEVEL } from "./constants";
import type { PropertyDef } from "./economy";
import { guidePriceOf, premiumPriceOf } from "./treasures";
import { expansionRewardOf } from "./trend-expansion";

/** 按在场对手每轮各一次落点估算到访次数，最多卖完现有珍宝。 */
function estimateGrowth(engine: GameEngine, city: PropertyDef, rounds: number, lap: number) {
  const { treasures } = engine.activePlayer;
  const visitors = ((engine.alivePlayers().length - 1) * rounds) / engine.board.count;
  const trades = Math.min(visitors, treasures.length);
  // 珍宝原本就能按指导价变卖，坐地起价只计加价。
  const markup = treasures.reduce((sum, { level }) => {
    const guide = guidePriceOf(level);
    return sum + premiumPriceOf(guide, city, INITIAL_CITY_LEVEL) - guide;
  }, 0);
  const premium = trades === 0 ? 0 : (markup / treasures.length) * trades;
  const limit = city.maxLevel - INITIAL_CITY_LEVEL;
  if (limit === 0) return premium;
  // 本席绕行一圈才有机会再到达。按余下时间中点升级，公道升级和加价不能兼得。
  const returns = Math.max(0, rounds - lap) / engine.board.count;
  const growth =
    cityIncomeOf(city, INITIAL_CITY_LEVEL + 1) - cityIncomeOf(city, INITIAL_CITY_LEVEL);
  if (growth === 0) return premium;
  const perUpgrade = (growth * rounds) / 2;
  return Math.max(
    premium + Math.min(limit, returns) * perUpgrade,
    Math.min(limit, returns + trades) * perUpgrade,
  );
}

export function shouldBuyProperty(engine: GameEngine): boolean {
  const city = engine.pendingLandDef();
  const { activeIndex, activePlayer, targetNetWorth } = engine;
  const reward = expansionRewardOf(engine.trend, activeIndex, city.id);
  const cost = city.purchasePrice - (reward === null ? 0 : reward.amount);
  if (cost <= 0) return true;
  if (activePlayer.cash >= targetNetWorth) return false;

  const income = cityIncomeOf(city, INITIAL_CITY_LEVEL);
  const ifSkipped = planCityIncome(engine).reduce(
    (cash, entry) => (entry.seat === activeIndex ? cash + entry.amount : cash),
    activePlayer.cash,
  );
  const ifBought = ifSkipped - cost + income;
  if (ifBought >= ifSkipped) return true;
  if (ifSkipped >= targetNetWorth) return false;
  // 购后连同本轮守城收益保留半座城价周转，回本期从本轮算起。
  if (ifBought <= city.purchasePrice / 2) return false;
  const lap = roundsPerLap(engine, activeIndex);
  const rounds = Math.ceil(lapsToTarget(engine) * lap);
  if (rounds === 0) return false;
  const revenue = income === 0 ? 0 : rounds * income;
  return revenue + estimateGrowth(engine, city, rounds - 1, lap) >= cost;
}
