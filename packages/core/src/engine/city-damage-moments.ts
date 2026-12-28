import type { GameEngine } from "./authority";
import { awardCityReward } from "./city-damage";
import type { CityDamageOutcome, CityDamageSettlement } from "./defense";
import { emitGameEvent } from "./game-events";
import { formatMoney } from "./money";
import { rewardExpansion } from "./trend-expansion";

/** 先结失去银子，再逐笔结清奖励，最后派发当前城的城损时机。 */
export function settleCityDamageMoments(
  g: GameEngine,
  originalOwnerSeat: number,
  settlement: CityDamageSettlement,
): void {
  const { outcome, rewards, capitalCashLoss } = settlement;
  const { propertyId, tileIndex } = outcome;
  if (capitalCashLoss !== null) {
    settleCapitalCashLoss(g, originalOwnerSeat, outcome, capitalCashLoss);
    g.dispatchMoment("CashLost", { subject: originalOwnerSeat, amount: capitalCashLoss.amount });
  }
  const cityReward = { propertyId };
  for (const reward of rewards) {
    awardCityReward(g, reward.seat, propertyId, reward, { cityReward });
  }
  if (outcome.kind === "lost" && outcome.toSeat !== null)
    rewardExpansion(g, outcome.toSeat, propertyId);
  if (outcome.kind !== "absorbed") {
    g.dispatchMoment(outcome.kind === "demolished" ? "PropertyDemolished" : "PropertyLost", {
      subject: originalOwnerSeat,
      propertyId,
      tileIndex,
    });
  }
}

function settleCapitalCashLoss(
  g: GameEngine,
  ownerSeat: number,
  { propertyId, tileIndex }: CityDamageOutcome,
  { amount, toTreasury }: NonNullable<CityDamageSettlement["capitalCashLoss"]>,
): void {
  const owner = g.players[ownerSeat];
  owner.cash -= amount;
  emitGameEvent(g, ownerSeat, {
    kind: "cashChanged",
    reason: "capital-conquest-loss",
    delta: -amount,
    cityCashLoss: { propertyId, toTreasury, cashAfter: owner.cash },
  });
  g.logEvent(
    "system",
    owner.guohao,
    `${owner.guohao} 的都城「${g.board.at(tileIndex).name}」被攻陷，失去 ${formatMoney(amount)}${toTreasury ? "，归国库" : ""}`,
    `capitalConquestLoss player=${owner.id} property=${propertyId} amount=${amount} toTreasury=${toTreasury}`,
    -amount,
  );
}
