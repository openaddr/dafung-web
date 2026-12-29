import type { CityShield } from "./model";

export const CITY_SHIELD_ROUNDS = 3;

/** 城契无盾时省略字段，事件用 null 表示全部清除。 */
export function shieldPointsOf(shield: CityShield | undefined | null): number {
  return shield == null ? 0 : shield.reduce((total, batch) => total + batch.points, 0);
}

/** 同轮布防共用到期点，跨轮布防保留旧盾的期限。 */
export function shieldAfterFortification(
  previous: CityShield | undefined,
  amount: number,
  round: number,
): CityShield {
  const expiresRound = round + CITY_SHIELD_ROUNDS;
  const next = { points: amount, expiresRound };
  if (previous === undefined) return [next];
  const last = previous.at(-1)!;
  if (last.expiresRound !== expiresRound) return [...previous, next];
  return [...previous.slice(0, -1), { points: last.points + amount, expiresRound }];
}

/** 先扣最早到期的一批。新数组保留此前事件与存档里的原值。 */
export function shieldAfterDamage(shield: CityShield, loss: number): CityShield | undefined {
  for (const [index, batch] of shield.entries()) {
    if (loss < batch.points)
      return [{ ...batch, points: batch.points - loss }, ...shield.slice(index + 1)];
    loss -= batch.points;
  }
  return undefined;
}
