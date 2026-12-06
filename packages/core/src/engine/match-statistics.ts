import type { GameEngine } from "./authority";
import type { CityDamageImpact } from "./city-damage";
import type { GameEvent } from "./game-events";
import { JINNANG_CARDS } from "./jinnang";

function emptySeatStatistics() {
  return {
    turns: 0,
    economy: { earned: 0, spent: 0, city: 0, supply: 0, trade: 0, siege: 0, other: 0 },
    city: {
      dealt: 0,
      taken: 0,
      repaired: 0,
      blocked: 0,
      downgraded: 0,
      breached: 0,
      captured: 0,
      bought: 0,
      lost: 0,
    },
    stamina: {
      dealt: 0,
      taken: 0,
      exhaustedEnemies: 0,
      exhausted: 0,
      recovered: 0,
      cards: 0,
      skills: 0,
      capital: 0,
      rest: 0,
    },
    cards: {
      drawn: 0,
      cityDraws: 0,
      played: 0,
      voided: 0,
      countered: 0,
      intercepted: 0,
      missedDraw: 0,
      missedTurn: 0,
    },
  };
}

type SeatStatistics = ReturnType<typeof emptySeatStatistics>;
export type FinalSeatStatistics = SeatStatistics & {
  economy: { startingCash: number; cash: number };
};

export interface MatchStatistics {
  mapId: string;
  targetCash: number;
  round: number;
  /** 只记录每种牌的张数，座位统计也不含私有牌面。 */
  deck: { cardId: string; copies: number }[];
  /** 按原座次，保留所有破产席。 */
  seats: FinalSeatStatistics[];
}

export interface MatchStatisticsState {
  seats: SeatStatistics[];
  finished: MatchStatistics | null;
}

export function createMatchStatistics(seatCount: number): MatchStatisticsState {
  return { seats: Array.from({ length: seatCount }, emptySeatStatistics), finished: null };
}

export function finalizeMatchStatistics(game: GameEngine): MatchStatistics {
  const finished: MatchStatistics = {
    mapId: game.mapId,
    targetCash: game.targetNetWorth,
    round: game.round,
    deck: JINNANG_CARDS.map(({ id, copies }) => ({ cardId: id, copies })),
    seats: structuredClone(game.matchStatistics.seats).map((entry, seat) => ({
      ...entry,
      economy: { ...entry.economy, startingCash: game.startingCash, cash: game.players[seat].cash },
    })),
  };
  game.matchStatistics.finished = finished;
  return finished;
}

function seatStatistics(game: GameEngine, seat: number | null): SeatStatistics {
  if (seat === null || game.matchStatistics.seats[seat] === undefined) {
    throw new Error("对局统计缺少结算座位");
  }
  return game.matchStatistics.seats[seat];
}

type IncomeSource = "city" | "supply" | "trade" | "siege" | "other";

export function recordMatchCash(
  game: GameEngine,
  seat: number | null,
  delta: number,
  source: IncomeSource = "other",
): void {
  const { economy } = seatStatistics(game, seat);
  if (delta < 0) {
    economy.spent -= delta;
  } else {
    economy.earned += delta;
    economy[source] += delta;
  }
}

export function recordMatchStaminaAttack(
  game: GameEngine,
  targetSeat: number,
  sourceSeat: number | null,
  amount: number,
): void {
  if (sourceSeat !== null && sourceSeat !== targetSeat) {
    seatStatistics(game, sourceSeat).stamina.dealt += amount;
  }
}

/** 只累计实际吸收的护盾点数。 */
export function recordMatchCityBlock(game: GameEngine, seat: number, amount: number): void {
  seatStatistics(game, seat).city.blocked += amount;
}

export function recordMatchCityAttack(
  game: GameEngine,
  ownerSeat: number,
  attackerSeat: number | null,
  amount: number,
  impact: CityDamageImpact,
): void {
  seatStatistics(game, ownerSeat).city.taken += amount;
  if (attackerSeat === null || attackerSeat === ownerSeat) return;
  const { city } = seatStatistics(game, attackerSeat);
  city.dealt += amount;
  if (impact === "demolished") city.downgraded += 1;
  if (impact === "conquest" || impact === "capitalBreached") city.breached += 1;
}

function cashSource(reason: string): IncomeSource {
  switch (reason) {
    case "city-income":
      return "city";
    case "supply":
      return "supply";
    case "city-damage":
    case "city-conquest":
    case "city-conquest-pool":
      return "siege";
    default:
      return "other";
  }
}

function recordStamina(stamina: SeatStatistics["stamina"], delta: number, reason: string): void {
  if (delta < 0) {
    stamina.taken -= delta;
    return;
  }
  if (delta === 0) return;
  stamina.recovered += delta;
  switch (reason) {
    case "jinnang":
      stamina.cards += delta;
      break;
    case "skill":
    case "skillRelief":
      stamina.skills += delta;
      break;
    case "supply":
      stamina.capital += delta;
      break;
    case "rest":
      stamina.rest += delta;
      break;
    default:
      throw new Error(`未知回体来源 ${reason}`);
  }
}

export function recordMatchEvent(game: GameEngine, event: GameEvent): void {
  if (game.matchStatistics.finished !== null) return;
  const seat = event.seat;
  switch (event.kind) {
    case "turnStarted":
      seatStatistics(game, seat).turns += 1;
      break;
    case "cashChanged":
      recordMatchCash(game, seat, event.delta, cashSource(event.reason));
      break;
    case "capitalSelected":
      recordMatchCash(game, seat, -event.cost);
      break;
    case "propertyBought":
      recordMatchCash(game, seat, -event.price);
      seatStatistics(game, seat).city.bought += 1;
      break;
    case "treasureTraded":
      recordMatchCash(game, event.buyerSeat, -event.price);
      recordMatchCash(game, event.sellerSeat, event.price, "trade");
      break;
    case "skillActivated":
      if (event.skillKind === "relief") recordMatchCash(game, seat, -event.cost);
      break;
    case "assetLiquidated":
      recordMatchCash(game, seat, event.amount);
      if (event.asset.kind === "property") seatStatistics(game, seat).city.lost += 1;
      break;
    case "assetTransferred":
      seatStatistics(game, seat).city.lost += 1;
      if (event.toSeat !== null && event.conquest !== undefined)
        seatStatistics(game, event.toSeat).city.captured += 1;
      break;
    case "propertyDefenseRestored":
      seatStatistics(game, seat).city.repaired += event.delta;
      break;
    case "staminaChanged":
      recordStamina(seatStatistics(game, seat).stamina, event.delta, event.reason);
      break;
    case "exhaustionResolved":
      seatStatistics(game, seat).stamina.exhausted += 1;
      if (event.sourceSeat !== null && event.sourceSeat !== seat)
        seatStatistics(game, event.sourceSeat).stamina.exhaustedEnemies += 1;
      break;
    case "jinnangDrawn": {
      const { cards } = seatStatistics(game, seat);
      cards.drawn += event.count;
      if (event.reason !== "turnStart") cards.cityDraws += event.count;
      break;
    }
    case "jinnangAnnounced":
      if (event.reaction !== true) seatStatistics(game, seat).cards.played += 1;
      break;
    case "reactionAnswered":
      if (event.spentCards !== undefined) {
        for (const card of event.spentCards) seatStatistics(game, card.seat).cards.played += 1;
      }
      break;
    case "jinnangVoided":
      if (event.result.kind === "whole") {
        seatStatistics(game, seat).cards.countered += 1;
        seatStatistics(game, event.result.userSeat).cards.voided += 1;
      }
      break;
    case "marchArrived":
      if (event.interceptedBy !== undefined)
        seatStatistics(game, event.interceptedBy.seat).cards.intercepted += 1;
      break;
    case "turnDrawSkipped":
      seatStatistics(game, seat).cards.missedDraw += 1;
      break;
    case "turnSkipped":
      seatStatistics(game, seat).cards.missedTurn += 1;
      break;
  }
}
