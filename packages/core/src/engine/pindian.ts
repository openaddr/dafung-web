import type { GameEngine } from "./authority";
import { emitGameEvent } from "./game-events";
import { jinnangCardOf, PINDIAN_BONUS_CARD } from "./jinnang";
import { finishJinnangDuel } from "./jinnang-execution";
import { openReactionWindow, type ReactionCardSpend } from "./reaction-window";
import { skillDieFaces } from "./skills";
import { finishTreasureExploration } from "./treasure-flow";
import type { TreasureDef } from "./treasures";
import { continueVictoryDuel } from "./victory";
import { seatTreasureOf, type SeatTreasure } from "../protocol/seat-record";

export interface PindianRoll {
  seat: number;
  roll: number;
  bonus?: number;
}

export type Pindian = { rolls: PindianRoll[] } & (
  | { kind: "duel"; userSeat: number; cardId: string }
  | { kind: "victory" }
  | {
      kind: "treasure";
      tileIndex: number;
      treasure: TreasureDef;
      sourceName: string;
      resumeJinnang: boolean;
    }
);

export type PindianPreview = { rolls: PindianRoll[] } & (
  | { kind: "duel" | "victory" }
  | { kind: "treasure"; tileIndex: number; treasure: SeatTreasure }
);

export function pindianValue(roll: number, bonus = 0): number {
  return roll + bonus;
}

export function rollDuelSides(g: GameEngine, seats: readonly number[]): PindianRoll[] {
  return seats.map((seat) => ({ seat, roll: g.dice.rollDie(skillDieFaces(g, seat)) }));
}

export function openPindianWindow(g: GameEngine, pindian: Pindian): boolean {
  const { kind, rolls } = pindian;
  const queriedBySeat = rolls
    .map(({ seat }) => seat)
    .filter((seat) => g.players[seat].jinnangHand.includes(PINDIAN_BONUS_CARD));
  if (queriedBySeat.length === 0) return false;
  const preview: PindianPreview =
    kind === "treasure"
      ? { kind, rolls, tileIndex: pindian.tileIndex, treasure: seatTreasureOf(pindian.treasure) }
      : { kind, rolls };
  const userSeat =
    kind === "duel" ? pindian.userSeat : kind === "treasure" ? rolls[0].seat : g.activeIndex;
  openReactionWindow(
    g,
    { kind: "pindian", userSeat, cardId: PINDIAN_BONUS_CARD, preview, queriedBySeat },
    { kind: "pindian", pindian },
  );
  return true;
}

export function settleDuelRolls(g: GameEngine, sides: PindianRoll[], initiator: number | null) {
  const highest = Math.max(...sides.map(({ roll, bonus }) => pindianValue(roll, bonus)));
  const leadingSeats = sides
    .filter(({ roll, bonus }) => pindianValue(roll, bonus) === highest)
    .map(({ seat }) => seat);
  const winnerSeat = leadingSeats.length === 1 ? leadingSeats[0] : null;
  emitGameEvent(g, initiator, { kind: "duelResolved", sides, winnerSeat });
  return { leadingSeats, winnerSeat };
}

export function settlePindian(
  g: GameEngine,
  pindian: Pindian,
  spentCards: ReactionCardSpend[],
): void {
  const bonuses = new Map<number, number>();
  for (const { seat, cardId } of spentCards) {
    const effect = jinnangCardOf(cardId).effect;
    if (effect.kind !== "pindianBonus") throw new Error(`拼点用牌效果不符：${cardId}`);
    bonuses.set(seat, effect.amount);
    const player = g.players[seat];
    g.dispatchMoment("JinnangAnnounced", {
      subject: seat,
      cardId,
      reaction: true,
      targetSeats: [seat],
    });
    g.logEvent(
      "system",
      player.guohao,
      `${player.guohao} 打出「${cardId}」，拼点值 +${effect.amount}`,
      `pindianBonus player=${player.id} card=${cardId} amount=${effect.amount}`,
    );
  }
  const sides = pindian.rolls.map((roll) => {
    const bonus = bonuses.get(roll.seat);
    return bonus === undefined ? roll : { ...roll, bonus };
  });
  if (pindian.kind === "treasure") {
    finishTreasureExploration(g, pindian, sides[0]);
    return;
  }
  const result = settleDuelRolls(g, sides, pindian.kind === "duel" ? sides[0].seat : null);
  if (pindian.kind === "duel") {
    finishJinnangDuel(g, pindian, sides, result.winnerSeat);
  } else {
    continueVictoryDuel(g, result.leadingSeats);
  }
}
