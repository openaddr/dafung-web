import type { BoardLayout } from "@app/components/board/board-viewport";
import { CITY_PLAQUE, visiblePlaqueBottom } from "@app/components/board/city-plaque-geometry";
import { TILE_SCALE, type CityScene } from "@app/components/board/city-scene";

export const CROSS_RADIUS = 58;
export const RING_TOP = 164;

/** 本席抬手时确定的最短驿道，含出发城和点按城。range 是最后一座射程内的城在路上的下标。 */
export interface CityRangeRejection {
  id: number;
  tiles: readonly number[];
  range: number;
}

/** 只画城楼之间露出的驿道。最后半段停在第一格越界处，沿用排版后的城心。 */
export function projectRangeRejection(
  { centers, projection, fit }: BoardLayout,
  { tiles, range }: Pick<CityRangeRejection, "tiles" | "range">,
  cities: readonly CityScene[],
) {
  const roads = tiles.slice(0, range + 1).map((tile, index) => {
    const a = centers[tile];
    const b = centers[tiles[index + 1]];
    const dx = b.x - a.x,
      dy = b.y - a.y;
    const inset = Math.min(0.36, 134 / Math.hypot(dx, dy));
    const along = (t: number) => ({ x: a.x + dx * t, y: a.y + dy * t });
    return { from: along(inset), to: along(index === range ? 0.5 : 1 - inset) };
  });
  const { viewport, plaque } = projection!;
  const bottom = (tile: number) =>
    centers[tile].y + visiblePlaqueBottom(plaque.scale, cities[tile].state) * TILE_SCALE;
  const halfPlaque = (plaque.width * plaque.scale * TILE_SCALE) / 2;
  const { from, to } = roads[range];
  const vertical = Math.abs(from.y - to.y) > Math.abs(from.x - to.x);
  const upper = tiles[from.y < to.y ? range : range + 1];
  // 横向朱叉的下笔触到金线。纵向让开上方城池的城匾和防盾确数。
  const cross = { x: to.x, y: to.y - 40 };
  if (vertical) cross.y = Math.max(to.y, bottom(upper) + CROSS_RADIUS);
  else if (Math.abs(centers[upper].x - to.x) < halfPlaque + CROSS_RADIUS)
    cross.y = Math.min(cross.y, centers[upper].y + CITY_PLAQUE.y * TILE_SCALE - CROSS_RADIUS);
  const tapped = tiles.at(-1)!;
  const target = centers[tapped];
  const excess = tiles.length - 1 - range;
  // 提示随城楼缩放，窄屏仍保留可读字级。贴边向内收，优先放在红圈上方。
  const height = Math.min(23, Math.max(19, 108 * viewport.scale)) / viewport.scale;
  const width = Math.min((excess >= 10 ? 3.8 : 3.4) * height, fit.w / 2 - CROSS_RADIUS);
  const insetX = (x: number) => Math.max(fit.x, Math.min(x, fit.x + fit.w - width));
  let x = insetX(target.x - width / 2);
  const above = target.y - RING_TOP - height;
  const meetsCross = (y: number) =>
    x < cross.x + CROSS_RADIUS &&
    x + width > cross.x - CROSS_RADIUS &&
    y < cross.y + CROSS_RADIUS &&
    y + height > cross.y - CROSS_RADIUS;
  // 紧凑横屏的笔刷横跨相邻城格，取覆盖范围内最低的城匾和防盾确数。
  function rowBottom(through: number) {
    let edge = fit.y;
    for (const [tile, center] of centers.entries()) {
      if (center.y > through) continue;
      if (center.x + halfPlaque > x && center.x - halfPlaque < x + width)
        edge = Math.max(edge, bottom(tile));
    }
    return edge;
  }
  let y = Math.max(rowBottom(target.y - RING_TOP), above);
  const below = rowBottom(target.y + height) + 8;
  const blocked = y + height > target.y || meetsCross(y);
  const useBelow =
    below + height <= fit.y + fit.h && (blocked || (above < y && !meetsCross(below)));
  if (useBelow) y = below;
  if (meetsCross(y)) {
    x = insetX(
      cross.x < fit.x + fit.w / 2 ? cross.x + CROSS_RADIUS : cross.x - CROSS_RADIUS - width,
    );
    y = useBelow
      ? rowBottom(target.y + height) + 8
      : Math.max(rowBottom(target.y - RING_TOP), above);
  }
  return { roads, target, cross, excess, hint: { x, y, width, height } };
}
