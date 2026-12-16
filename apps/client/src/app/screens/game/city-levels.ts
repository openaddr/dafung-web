import { capitalSupplyAmountOf, cityIncomeOf } from "@dafung/core/engine/city-income";
import { INITIAL_CITY_LEVEL } from "@dafung/core/engine/constants";
import { fullDefenseOf } from "@dafung/core/engine/defense";
import { cityTradeTermsOf, sellValueOf, type PropertyDef } from "@dafung/core/engine/economy";

/** 坐地起价相对指导价的变动，表格金额统一为两。 */
export function tradePremiumText({ multiplier, addition }: ReturnType<typeof cityTradeTermsOf>) {
  if (multiplier === 1) return addition === 0 ? "指导价" : `+${addition}`;
  return addition === 0 ? `×${multiplier}` : `×${multiplier} +${addition}`;
}

export function cityLevelsOf(property: PropertyDef) {
  return Array.from({ length: property.maxLevel }, (_, index) => {
    const level = INITIAL_CITY_LEVEL + index;
    return {
      level,
      defense: fullDefenseOf(level),
      trade: tradePremiumText(cityTradeTermsOf(property, level)),
      supply: capitalSupplyAmountOf(property, level),
      income: cityIncomeOf(property, level),
      sale: sellValueOf(property, level),
    };
  });
}
