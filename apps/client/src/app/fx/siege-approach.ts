import { anchorPosition, type CityCenters } from "@app/components/board/board-viewport";
import type { CityStrike } from "./city-strike";

/** 宣布时锁住棋子槽位与目标城。飞行与碰撞共用落点和来向，换屏只重算坐标。 */
export function siegeApproach(strike: CityStrike, centers: CityCenters) {
  const from = anchorPosition(centers, strike.from);
  const to = centers[strike.tileIndex];
  const gate = { x: to.x, y: to.y - 60 };
  const distance = Math.hypot(gate.x - from.x, gate.y - from.y);
  const dx = (gate.x - from.x) / distance;
  const dy = (gate.y - from.y) / distance;
  const { nearby } = strike;

  if (strike.cardId === "冲车") {
    // 纵道先从盘内转弯，再沿门前短直道推进。抬高轮轴，尾轮避开城匾。
    const vertical = Math.abs(dx) < 0.45;
    const side = (vertical ? gate.x : dx) < 0 ? -1 : 1;
    const tilt = Math.max(-0.065, Math.min(0.2, dy));
    return {
      weapon: "冲车" as const,
      point: { x: gate.x, y: gate.y - 42 },
      incoming: { x: side * Math.cos(tilt), y: Math.sin(tilt) },
      side,
      tilt,
      turn: vertical ? Math.sign(dy) : 0,
      travel: Math.min(distance * 0.54, nearby ? 91 : 185),
    };
  }

  // 下投缩短距离，仰攻提前抬升，纵投向侧面抛出。受力沿二次曲线末端切线。
  const run = Math.min(distance * 0.82, nearby ? 268 : 339 - Math.abs(dy) * 75);
  const up = Math.max(0, -dy);
  const start = { x: gate.x - dx * run, y: gate.y - dy * run - 23 - up * run * 0.83 };
  const lift = (nearby ? 79 : 105) + up * 12;
  const control = {
    x: (start.x + gate.x) / 2 + dy * Math.abs(dy) * 153,
    y: (start.y + gate.y) / 2 - 2 * lift,
  };
  const x = gate.x - control.x;
  const y = gate.y - control.y;
  const length = Math.hypot(x, y);
  return {
    weapon: "投石" as const,
    point: gate,
    incoming: { x: x / length, y: y / length },
    start,
    control,
    roll: dx < 0 ? -144 : 144,
  };
}

export type SiegeApproach = ReturnType<typeof siegeApproach>;
