import type { GameEngine } from "./authority";
import type { CityBurningContinuation } from "./city-burning";
import { awardCityReward } from "./city-damage";
import type { CityDamageOutcome, CityDamageSettlement } from "./defense";
import type { FireWallContinuation } from "./jinnang-execution";
import { emitGameEvent } from "./game-events";
import { formatMoney } from "./money";
import type { ExhaustionCityDamageContinuation } from "./stamina-damage";

type CityDamageSuccessor =
  | CityBurningContinuation
  | ExhaustionCityDamageContinuation
  | FireWallContinuation
  | { kind: "jinnangExit" };

/** 已完成扣防、归属及失去银子的落账，从下一笔奖励接着处理。 */
export interface CityDamageContinuation {
  kind: "cityDamage";
  originalOwnerSeat: number;
  settlement: CityDamageSettlement;
  after: CityDamageSuccessor;
  nextReward: number;
}

/** 先结失去银子，再逐笔结清奖励，最后派发当前城的城损时机。 */
export function settleCityDamageMoments(
  g: GameEngine,
  originalOwnerSeat: number,
  settlement: CityDamageSettlement,
  after: CityDamageSuccessor,
  nextReward?: number,
): boolean {
  const { outcome, rewards, capitalCashLoss } = settlement;
  const continuation = { kind: "cityDamage" as const, originalOwnerSeat, settlement, after };
  if (nextReward === undefined && capitalCashLoss !== null) {
    settleCapitalCashLoss(g, originalOwnerSeat, outcome, capitalCashLoss);
    g.dispatchMoment(
      "CashLost",
      { subject: originalOwnerSeat, amount: capitalCashLoss.amount },
      { ...continuation, nextReward: 0 },
    );
    if (g.pendingMoment !== null) return true;
  }
  for (let i = nextReward ?? 0; i < rewards.length; i++) {
    const reward = rewards[i];
    awardCityReward(g, reward.seat, outcome.propertyId, reward, {
      ...continuation,
      nextReward: i + 1,
    });
    if (g.pendingMoment !== null) return true;
  }
  return dispatchCityDamageMoment(g, originalOwnerSeat, outcome, after);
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
    cityCashLoss: { propertyId, toTreasury },
  });
  g.logEvent(
    "system",
    owner.guohao,
    `${owner.guohao} 的都城「${g.board.at(tileIndex).name}」被攻陷，失去 ${formatMoney(amount)}${toTreasury ? "，归国库" : ""}`,
    `capitalConquestLoss player=${owner.id} property=${propertyId} amount=${amount} toTreasury=${toTreasury}`,
    -amount,
  );
}

/** 以这一击的原城主为主体。返回当前城的时机是否仍待决。 */
function dispatchCityDamageMoment(
  g: GameEngine,
  originalOwnerSeat: number,
  outcome: CityDamageOutcome,
  continuation: CityDamageSuccessor,
): boolean {
  if (outcome.kind === "absorbed") return false;
  g.dispatchMoment(
    outcome.kind === "demolished" ? "PropertyDemolished" : "PropertyLost",
    {
      subject: originalOwnerSeat,
      propertyId: outcome.propertyId,
      tileIndex: outcome.tileIndex,
    },
    continuation,
  );
  return g.pendingMoment !== null;
}
