import type { GameEngine } from "./authority";
import { drawJinnangWithEvent } from "./jinnang-draw";
import { publishTrend, pursuitTargetOf, WORLD_TRENDS } from "./world-trend";

/** 只在整次进攻结清后改变目标。命中名单保留每座敌城受击时的城主。 */
export function settlePursuit(g: GameEngine, attacker: number, hitSeats: readonly number[]): void {
  const { trend } = g;
  if (trend === null || hitSeats.length === 0) return;
  const target = pursuitTargetOf(trend);
  if (target === undefined || target === attacker) return;
  publishTrend(g, { ...trend, pursuitTarget: attacker }, target);
  if (target === null || hitSeats.includes(target))
    drawJinnangWithEvent(g, attacker, WORLD_TRENDS.文和乱武.drawCount, "trend-pursuit");
}

/** 认破产才退出追击，清偿与断线都不改变目标。 */
export function clearBankruptTarget(g: GameEngine, seat: number): void {
  const { trend } = g;
  if (trend !== null && pursuitTargetOf(trend) === seat)
    publishTrend(g, { ...trend, pursuitTarget: null });
}
