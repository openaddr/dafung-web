import type { GameEngine } from "./authority";
import { emitGameEvent, type PropertyShieldChangedBody } from "./game-events";
import { shieldPointsOf } from "./city-shield";
import { cashAfterGain, formatMoney } from "./money";
import type { PropertyHolding } from "./model";

/** 国库为实际扣除的每点敌城防御值发放的即时奖励，单位为两。 */
export const CITY_IMMEDIATE_REWARD_PER_POINT = 5;

export type CityDamageImpact = "hit" | "capitalBreached" | "demolished" | "conquest";
export type CityDamageOrigin = "normal" | "jinnang" | "fireBlast" | "fireWall" | "burning";

export const CITY_DAMAGE_SEVERITY = {
  hit: 0,
  capitalBreached: 1,
  demolished: 1,
  conquest: 2,
} satisfies Record<CityDamageImpact, number>;

export interface CityRewardReceipt {
  /** 本笔实收后、派发得银时机前的现金。 */
  cashAfter: number;
  propertyId: string;
}

export interface CityDamageEntry {
  readonly seat: number;
  readonly damage: number;
}

export function formatCityDamageLoss({
  shieldLoss,
  defenseLoss,
}: {
  shieldLoss: number;
  defenseLoss: number;
}): string {
  const defense = `扣防 ${defenseLoss} 点`;
  return shieldLoss > 0 ? `扣盾 ${shieldLoss} 点，${defense}` : defense;
}

export function formatCityShieldChange(change: PropertyShieldChangedBody): string {
  switch (change.reason) {
    case "granted": {
      const total = shieldPointsOf(change.shield);
      return `获得 ${change.amount} 点护盾` + (total === change.amount ? "" : `，现有 ${total} 点`);
    }
    case "expired":
      return (
        `护盾到期，清除 ${change.amount} 点` +
        (change.shield === null ? "" : `，剩余 ${shieldPointsOf(change.shield)} 点`)
      );
    case "ownershipChanged":
      return `归属变更，清除 ${change.amount} 点护盾`;
  }
}

/** 替换整份排行榜，保留相同累计伤害的到达顺序。 */
export function recordCityDamage(holding: PropertyHolding, seat: number, damage: number): void {
  const previous = holding.damageRanking.find((entry) => entry.seat === seat);
  const next = holding.damageRanking.filter((entry) => entry.seat !== seat);
  next.push({ seat, damage: previous === undefined ? damage : previous.damage + damage });
  next.sort((a, b) => b.damage - a.damage);
  holding.damageRanking = next;
}

export interface CityReward {
  seat: number;
  amount: number;
  reason: string;
  description: string;
  audit: string;
}

export function planCityDamageReward(
  g: GameEngine,
  seat: number,
  tileIndex: number,
  defenseLoss: number,
): CityReward {
  return {
    seat,
    amount: CITY_IMMEDIATE_REWARD_PER_POINT * defenseLoss,
    reason: "city-damage",
    description: `对「${g.board.at(tileIndex).name}」实扣 ${defenseLoss} 点防御值，得即时奖励`,
    audit: `cityDamageReward damage=${defenseLoss}`,
  };
}

/** 城池奖励先到账，再派发得银时机。 */
export function awardCityReward(
  g: GameEngine,
  seat: number,
  propertyId: string,
  reward: Omit<CityReward, "seat">,
  receipt:
    | { cityReward: Omit<CityRewardReceipt, "cashAfter"> }
    | { cityIncomePropertyId: string; cityIncomeLevel: number; lastCityIncome: boolean },
): void {
  const { amount, reason, description, audit } = reward;
  if (amount === 0) return;
  const player = g.players[seat];
  player.cash = cashAfterGain(player.cash, amount, description);
  emitGameEvent(g, seat, {
    kind: "cashChanged",
    delta: amount,
    reason,
    ...("cityReward" in receipt
      ? { cityReward: { ...receipt.cityReward, cashAfter: player.cash } }
      : { ...receipt, cashAfter: player.cash }),
  });
  g.logEvent(
    "system",
    player.guohao,
    `${player.guohao} ${description} ${formatMoney(amount)}`,
    `${audit} player=${player.id} property=${propertyId} amount=${amount}`,
    amount,
  );
  g.dispatchMoment("CashGained", { subject: seat, amount });
}
