import type { GameEngine } from "./authority";
import { emitGameEvent } from "./game-events";
import { matchesReactionWindow, PINDIAN_BONUS_CARD } from "./jinnang";
import { openReactionWindow } from "./reaction-window";
import { skillDieFaces } from "./skills";
import type { TreasureDef } from "./treasures";
import { treasureRecordOf, type TreasureRecord } from "./player-record";

export interface PindianRoll {
  seat: number;
  roll: number;
  bonus?: number;
}

export type Pindian = { rolls: PindianRoll[] } & (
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
  | { kind: "victory" }
  | { kind: "treasure"; tileIndex: number; treasure: TreasureRecord }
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
    .filter((seat) =>
      g.players[seat].jinnangHand.some((id) => matchesReactionWindow(id, "pindian")),
    );
  if (queriedBySeat.length === 0) return false;
  const preview: PindianPreview =
    kind === "treasure"
      ? { kind, rolls, tileIndex: pindian.tileIndex, treasure: treasureRecordOf(pindian.treasure) }
      : { kind, rolls };
  const userSeat = kind === "treasure" ? rolls[0].seat : g.activeIndex;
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
