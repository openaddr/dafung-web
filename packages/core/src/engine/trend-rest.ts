import type { GameEngine } from "./authority";
import { emitGameEvent } from "./game-events";
import { drawableJinnangCount } from "./jinnang";
import { drawJinnangWithEvent } from "./jinnang-draw";
import { restAttackersOf, WORLD_TRENDS, type WorldTrend, type PublicTrend } from "./world-trend";

/** 实时资格和轮末发牌只看公开出手记录及在场状态。 */
export function restSeatsOf(
  trend: WorldTrend | PublicTrend,
  players: readonly { isBankrupt: boolean }[],
) {
  const attackers = restAttackersOf(trend);
  if (attackers === null) return null;
  return players.flatMap((p, seat) => (p.isBankrupt || attackers.includes(seat) ? [] : [seat]));
}

/** 守城收益全部结清后按可摸总数均分，余牌仍留在原堆，发牌沿用正常洗回和得牌时机。 */
export function settleTrendRest(g: GameEngine): void {
  if (g.trend === null) return;
  const seats = restSeatsOf(g.trend, g.players);
  if (seats === null || seats.length === 0) return;
  const available = drawableJinnangCount(g);
  const count = Math.min(WORLD_TRENDS.休养生息.drawCount, Math.floor(available / seats.length));
  if (count === 0) {
    g.logEvent(
      "system",
      null,
      `「休养生息」共 ${seats.length} 人可领，仅余 ${available} 张锦囊，本轮不发补给`,
      `trendRest eligible=${seats.length} available=${available} count=0`,
    );
    emitGameEvent(g, null, { kind: "trendRestUnpaid", seats });
    return;
  }
  for (const seat of seats) drawJinnangWithEvent(g, seat, count, "trend-rest");
}
