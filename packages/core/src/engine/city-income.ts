import type { GameEngine } from "./authority";
import { tileIndexOfProperty } from "./board";
import { awardCityReward } from "./city-damage";
import { INITIAL_CITY_LEVEL } from "./constants";
import type { PropertyDef } from "./economy";

/** 从 1 级起，分别折算地图购入价和基础补给。 */
const CITY_INCOME_BY_LEVEL = [
  { incomePercent: 5, supplyPercent: 100 },
  { incomePercent: 7, supplyPercent: 120 },
  { incomePercent: 10, supplyPercent: 140 },
  { incomePercent: 15, supplyPercent: 160 },
] as const;

function cityIncomeRatesOf(level: number) {
  const rates = CITY_INCOME_BY_LEVEL[level - INITIAL_CITY_LEVEL];
  if (rates === undefined) throw new Error(`城池等级 ${level} 没有对应的收入规则`);
  return rates;
}

/** 先乘整数百分比以保留半点取整。中间乘积接近上限时，先换算比例。 */
function roundedIncomeShare(amount: number, percent: number): number {
  const share =
    amount < Number.MAX_VALUE / percent ? (amount * percent) / 100 : amount * (percent / 100);
  return Math.round(share);
}

export function cityIncomeOf(property: PropertyDef, level: number): number {
  return roundedIncomeShare(property.purchasePrice, cityIncomeRatesOf(level).incomePercent);
}

export function capitalSupplyAmountOf(
  property: Pick<PropertyDef, "resupply">,
  level: number,
): number {
  return roundedIncomeShare(property.resupply, cityIncomeRatesOf(level).supplyPercent);
}

interface CityIncome {
  seat: number;
  propertyId: string;
  tileIndex: number;
  amount: number;
}

/** 在轮末各阶段完成后，按此刻归属和等级确定本轮收入清单。 */
export function planCityIncome(g: GameEngine): CityIncome[] {
  const payments: CityIncome[] = [];
  for (const [seat, player] of g.players.entries()) {
    if (player.isBankrupt) continue;
    for (const holding of player.properties) {
      const { propertyId, level } = holding;
      const tileIndex = tileIndexOfProperty(g.board, propertyId);
      if (tileIndex === player.capitalIndex) continue;
      const property = g.catalog.get(propertyId);
      if (property == null) throw new Error(`守城收益:城 ${propertyId} 不在目录`);
      payments.push({ seat, propertyId, tileIndex, amount: cityIncomeOf(property, level) });
    }
  }
  return payments;
}

export function awardCityIncome(
  g: GameEngine,
  { seat, propertyId, tileIndex, amount }: CityIncome,
  lastCityIncome: boolean,
): void {
  awardCityReward(
    g,
    seat,
    propertyId,
    {
      amount,
      reason: "city-income",
      description: `得「${g.board.at(tileIndex).name}」守城收益`,
      audit: "cityIncome",
    },
    { cityIncomePropertyId: propertyId, lastCityIncome },
  );
}
