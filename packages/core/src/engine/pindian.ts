import type { GameEngine } from "./authority";
import { emitGameEvent } from "./game-events";
import { matchesReactionWindow, PINDIAN_BONUS_CARD } from "./jinnang";
import { openReactionWindow } from "./reaction-window";
import { skillDieFaces } from "./skills";
import type { TrendContest } from "./trend-contest";
import type { TreasureDef } from "./treasures";
import { treasureRecordOf, type TreasureRecord } from "./player-record";

export interface PindianRoll {
  seat: number;
  roll: number;
  bonus?: number;
}

type Duel = { kind: "victory" } | { kind: "contest"; name: TrendContest["name"] };

export type Pindian = { rolls: PindianRoll[] } & (
  | Duel
  | {
      kind: "treasure";
      tileIndex: number;
      treasure: TreasureDef;
      sourceName: string;
      resumeJinnang: boolean;
    }
);

export type PindianPreview = { rolls: PindianRoll[] } & (
  | Duel
  | { kind: "treasure"; tileIndex: number; treasure: TreasureRecord }
);

export function pindianValue(roll: number, bonus = 0): number {
  return roll + bonus;
}

function rollDuelSides(g: GameEngine, seats: readonly number[]): PindianRoll[] {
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
      : pindian;
  const userSeat = kind === "treasure" ? rolls[0].seat : g.activeIndex;
  openReactionWindow(
    g,
    { kind: "pindian", userSeat, cardId: PINDIAN_BONUS_CARD, preview, queriedBySeat },
    { kind: "pindian", pindian },
  );
  return true;
}

export function settleDuelRolls(g: GameEngine, sides: PindianRoll[], duel: Duel) {
  const highest = Math.max(...sides.map(({ roll, bonus }) => pindianValue(roll, bonus)));
  const leadingSeats = sides
    .filter(({ roll, bonus }) => pindianValue(roll, bonus) === highest)
    .map(({ seat }) => seat);
  const winnerSeat = leadingSeats.length === 1 ? leadingSeats[0] : null;
  const contest = duel.kind === "contest" ? duel.name : null;
  emitGameEvent(g, null, { kind: "duelResolved", contest, sides, winnerSeat });
  return leadingSeats;
}

/** 两种拼点共用掷骰、应答与重掷。开窗后由应答结算接续本次拼点。 */
export function playDuel(g: GameEngine, duel: Duel, contenders: readonly number[]): number | null {
  while (contenders.length > 1) {
    const rolls = rollDuelSides(g, contenders);
    if (openPindianWindow(g, { ...duel, rolls })) return null;
    contenders = settleDuelRolls(g, rolls, duel);
  }
  return contenders[0];
}
