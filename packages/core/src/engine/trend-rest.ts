import type { GameEngine } from "./authority";
import { drawableJinnangCount } from "./jinnang";
import { drawJinnangWithEvent } from "./jinnang-draw";
import { restAttackersOf, WORLD_TRENDS } from "./world-trend";

/** 守城收益全部结清后按可摸总数均分，余牌仍留在原堆，发牌沿用正常洗回和得牌时机。 */
export function settleTrendRest(g: GameEngine): void {
  const { trend } = g;
  if (trend === null) return;
  const restAttackers = restAttackersOf(trend);
  if (restAttackers === null) return;
  const seats = g.players.flatMap((p, seat) =>
    p.isBankrupt || restAttackers.includes(seat) ? [] : [seat],
  );
  if (seats.length === 0) return;
  const available = drawableJinnangCount(g);
  const count = Math.min(WORLD_TRENDS.休养生息.drawCount, Math.floor(available / seats.length));
  if (count === 0) {
    g.logEvent(
      "system",
      null,
      `「休养生息」共 ${seats.length} 人可领，仅余 ${available} 张锦囊，本轮不发补给`,
      `trendRest eligible=${seats.length} available=${available} count=0`,
    );
    return;
  }
  for (const seat of seats) drawJinnangWithEvent(g, seat, count, "trend-rest");
}
