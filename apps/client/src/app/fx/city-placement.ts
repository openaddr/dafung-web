import {
  boardClearance,
  boardObstacles,
  boardReadouts,
  type BoardOccupancy,
  type BoardRect,
} from "@app/components/board/board-occupancy";

type Size = Pick<BoardRect, "width" | "height">;

interface CityMark {
  tile: number;
  delta: Size | null;
  /** 同一击先前在本城显示的减数。 */
  anchor?: BoardRect;
}

// 候选留两像素，验收只要求完整的一像素，避免坐标缩放的小数误差误判贴边。
const GAP = 2;
const MIN_SPACE = 1;

function available(
  bounds: BoardRect,
  size: Size,
  obstacles: readonly BoardRect[],
  spots: readonly [number, number][],
): BoardRect | null {
  const { width, height } = size;
  for (const [left, top] of spots) {
    if (
      left < bounds.left + MIN_SPACE ||
      top < bounds.top + MIN_SPACE ||
      left + width + MIN_SPACE > bounds.left + bounds.width ||
      top + height + MIN_SPACE > bounds.top + bounds.height
    )
      continue;
    const box = { left, top, width, height };
    if (boardClearance(box, obstacles) >= MIN_SPACE) return box;
  }
  return null;
}

/** 减数、交接和保旗共用本城屋面上方的位置，容不下再向盘内择空。 */
function beside(
  bounds: BoardRect,
  city: BoardRect,
  size: Size,
  obstacles: readonly BoardRect[],
  anchor?: BoardRect,
) {
  const { width, height } = size;
  const x = city.left + city.width / 2;
  const y = city.top + city.height / 2;
  const center = x - width / 2;
  const roof = y - height - GAP;
  const sides = [city.left - width - GAP, city.left + city.width + GAP];
  if (x < bounds.left + bounds.width / 2) sides.reverse();
  const across = [city.top - height - GAP, city.top + city.height + GAP];
  if (y < bounds.top + bounds.height / 2) across.reverse();
  const spots: [number, number][] = [];
  // 能让出整座城楼时，把增减量放在上方，拥挤时照常按本格择空。
  spots.push([center, city.top - height - GAP]);
  spots.push([center, city.top - height / 2], [center, (city.top + roof) / 2], [center, roof]);
  // 棋子压住正中时，先试棋子与上一排城匾之间的空隙，再试本城屋面两侧。
  for (const box of obstacles) {
    if (box.left >= center + width || box.left + box.width <= center) continue;
    // 都城旗与上排城匾之间可能只余一像素出头，旗顶一侧按最小间距再试一次。
    for (const top of [
      box.top - height - GAP,
      box.top - height - MIN_SPACE - 0.1,
      box.top + box.height + GAP,
    ])
      if (top >= city.top - height - GAP && top <= roof) spots.push([center, top]);
  }
  spots.sort((a, b) => a[1] - b[1]);
  for (const left of [city.left, city.left + city.width - width])
    spots.push([left, city.top], [left, roof]);
  for (const side of sides) spots.push([side, roof], [side, y - height / 2]);
  // 屋面和上下沿都可横移避开都城旗或棋子，城心须在特写的左右边之间。
  const left = Math.max(bounds.left + GAP, x - width);
  const right = Math.min(bounds.left + bounds.width - width - GAP, x);
  across.unshift(city.top, roof);
  if (anchor) {
    const top = Math.max(bounds.top + MIN_SPACE, anchor.top + (anchor.height - height) / 2);
    spots.unshift([anchor.left + (anchor.width - width) / 2, top]);
    across.unshift(top);
  }
  for (const top of across) {
    spots.push([Math.max(left, Math.min(center, right)), top]);
    for (const box of obstacles) {
      if (box.top >= top + height + MIN_SPACE || box.top + box.height + MIN_SPACE <= top) continue;
      for (const start of [box.left - width - GAP, box.left + box.width + GAP])
        if (start > left && start < right) spots.push([start, top]);
    }
    spots.push([left, top], [right, top]);
  }
  return available(bounds, size, obstacles, spots);
}

/** 按回执顺序排各城提示。保留放不下整行的城，以 null 指向原城匾，整笔对照转到右栏。 */
export function cityPlacement(
  board: BoardOccupancy,
  marks: readonly CityMark[],
  receipt: Size,
  fireSource?: number,
) {
  const { bounds } = board;
  const targets = new Set(marks.map(({ tile }) => tile));
  if (fireSource !== undefined) targets.add(fireSource);
  const obstacles = [...boardObstacles(board, targets), ...boardReadouts(board)];
  const buildings = [...board.cities.values()];
  const deltas = new Map<number, BoardRect | null>();
  let panel = false;
  for (const { tile, delta, anchor } of marks) {
    const city = board.cities.get(tile)!;
    if (!delta) continue;
    const spot = beside(
      bounds,
      city,
      delta,
      [...obstacles, ...buildings].filter((box) => box !== city),
      anchor,
    );
    deltas.set(tile, spot);
    if (spot) obstacles.push(spot);
    else panel = true;
  }
  const left = bounds.left + 6;
  const right = bounds.left + bounds.width - 6 - receipt.width;
  const top = bounds.top + 4;
  const bottom = bounds.top + bounds.height - 4 - receipt.height;
  return {
    deltas,
    receipt: panel
      ? null
      : available(
          bounds,
          receipt,
          [...obstacles, ...buildings],
          [
            [left, bottom],
            [left, top],
            [right, bottom],
            [right, top],
          ],
        ),
  };
}
