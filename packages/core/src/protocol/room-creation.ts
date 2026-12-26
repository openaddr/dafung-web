import { MAX_SEAT_COUNT, MIN_SEAT_COUNT } from "../engine/constants";

export function isSeatCount(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= MIN_SEAT_COUNT &&
    value <= MAX_SEAT_COUNT
  );
}

/** 命令行参数须整段匹配，避免截断或取整改变开局。 */
export function parseDecimalInteger(raw: string, label: string): number {
  if (!/^-?\d+$/.test(raw)) throw new Error(`${label} 必须为整数，收到 ${raw}`);
  const value = Number(raw);
  if (!Number.isSafeInteger(value)) throw new Error(`${label} 超出安全整数范围，收到 ${raw}`);
  return value;
}

export function isCustomTarget(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

/** 空列表表示全真人。任一座位无效时拒绝整份列表。 */
export function readBotSeats(
  bot: unknown,
  seatCount: number,
  firstAllowed: 0 | 1,
): Set<number> | null {
  const seats = new Set<number>();
  if (bot === undefined || bot === "") return seats;
  if (typeof bot !== "string") return null;
  for (const part of bot.split(",")) {
    const text = part.trim();
    if (!/^\d+$/.test(text)) return null;
    const seat = Number(text);
    if (seat < firstAllowed || seat >= seatCount) return null;
    seats.add(seat);
  }
  return seats;
}
