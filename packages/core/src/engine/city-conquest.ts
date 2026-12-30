import type { GameEngine } from "./authority";
import type { CityDamageEntry, CityReward } from "./city-damage";
import type { Player } from "./model";
import { moneyShare, roundedMoneyPercent } from "./money";

const CONQUEST_REWARD_PERCENT = 5;
const CONQUEST_POOL_PERCENT = 10;

export type CitySuccession = "highestDamage" | "firstToReach" | "unowned";

export interface CapitalCashLoss {
  amount: number;
  toTreasury: boolean;
}

interface ConquestReward {
  seat: number;
  amount: number;
  kind: "last-hit" | "pool";
}

export interface ConquestBoard extends Pick<GameEngine, "activeIndex" | "board" | "catalog"> {
  players: readonly Pick<Player, "cash" | "capitalIndex" | "isBankrupt">[];
}

/** 先按榜上顺序定接城人，分奖时才把合资格的副本按座次重排。 */
export function cityConquestStanding(
  players: readonly Pick<Player, "isBankrupt">[],
  ownerSeat: number,
  ranking: readonly CityDamageEntry[],
) {
  const eligible = ranking.filter(({ seat }) => seat !== ownerSeat && !players[seat].isBankrupt);
  const winner = eligible.at(0);
  const succession: CitySuccession =
    winner === undefined
      ? "unowned"
      : eligible.at(1)?.damage === winner.damage
        ? "firstToReach"
        : "highestDamage";
  return { eligible, winner, succession };
}

function seatOrderFromActor({ activeIndex, players }: ConquestBoard) {
  const count = players.length;
  const distance = (seat: number) => (seat - activeIndex + count) % count;
  return (a: { seat: number }, b: { seat: number }) => distance(a.seat) - distance(b.seat);
}

/** 都城保留原城主，分池金额取攻陷当时实际失去的现金。 */
export function planCapitalConquest(
  g: ConquestBoard,
  ownerSeat: number,
  ranking: readonly CityDamageEntry[],
  tileIndex: number,
): { cashLoss: CapitalCashLoss | null; rewards: CityReward[] } {
  const amount = Math.floor(g.players[ownerSeat].cash / 2);
  if (amount === 0) return { cashLoss: null, rewards: [] };

  const { eligible } = cityConquestStanding(g.players, ownerSeat, ranking);
  if (eligible.length === 0) return { cashLoss: { amount, toTreasury: true }, rewards: [] };

  eligible.sort(seatOrderFromActor(g));
  return {
    cashLoss: { amount, toTreasury: false },
    rewards: describeConquestRewards(g, tileIndex, splitConquestPool(amount, eligible)),
  };
}

/** 伤害榜决定接城人，座位环序决定分池次序与取整余差。 */
export function planCityConquest(
  g: ConquestBoard,
  ownerSeat: number,
  ranking: readonly CityDamageEntry[],
  attackerSeat: number | null,
  tileIndex: number,
): { toSeat: number | null; succession: CitySuccession; rewards: CityReward[] } {
  const { eligible, winner, succession } = cityConquestStanding(g.players, ownerSeat, ranking);
  if (winner === undefined) return { toSeat: null, succession: "unowned", rewards: [] };

  const { propertyId } = g.board.at(tileIndex);
  const property = g.catalog.get(propertyId);
  if (property === null) throw new Error(`攻陷奖励:城 ${propertyId} 不在目录`);
  const compareSeats = seatOrderFromActor(g);
  eligible.sort(compareSeats);

  const rewards: ConquestReward[] = [];
  if (attackerSeat !== null) {
    rewards.push({
      seat: attackerSeat,
      amount: roundedMoneyPercent(property.purchasePrice, CONQUEST_REWARD_PERCENT),
      kind: "last-hit",
    });
  }
  const pool = roundedMoneyPercent(property.purchasePrice, CONQUEST_POOL_PERCENT);
  rewards.push(...splitConquestPool(pool, eligible));
  rewards.sort(compareSeats);
  return {
    toSeat: winner.seat,
    succession,
    rewards: describeConquestRewards(g, tileIndex, rewards),
  };
}

function splitConquestPool(pool: number, eligible: CityDamageEntry[]): ConquestReward[] {
  const totalDamage = eligible.reduce((total, entry) => total + entry.damage, 0);
  const shares = eligible.map(({ seat, damage }) => {
    const share = moneyShare(pool, damage, totalDamage);
    const amount = Math.round(share);
    return { seat, amount, rounding: amount - share };
  });
  const difference = pool - shares.reduce((total, share) => total + share.amount, 0);
  if (difference > 0) {
    for (const share of shares.filter(({ rounding }) => rounding < 0).slice(0, difference))
      share.amount += 1;
  } else if (difference < 0) {
    for (const share of shares.filter(({ rounding }) => rounding > 0).slice(difference))
      share.amount -= 1;
  }
  return shares.map(({ seat, amount }) => ({ seat, amount, kind: "pool" }));
}

function describeConquestRewards(
  g: ConquestBoard,
  tileIndex: number,
  rewards: ConquestReward[],
): CityReward[] {
  const cityName = g.board.at(tileIndex).name;
  return rewards.map(({ seat, amount, kind }) => {
    const lastHit = kind === "last-hit";
    return {
      seat,
      amount,
      reason: lastHit ? "city-conquest" : "city-conquest-pool",
      description: `得「${cityName}」${lastHit ? "攻陷奖励" : "结算奖励"}`,
      audit: lastHit ? "cityConquestReward" : "cityConquestPoolReward",
    };
  });
}
