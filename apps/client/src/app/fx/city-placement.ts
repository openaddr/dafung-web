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
  closeup?: Size;
  compact?: Size;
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

/** 特写贴着城格朝盘内摆，最远也不过本格边。轻提示另可落在自己的城楼上沿。 */
function beside(
  bounds: BoardRect,
  city: BoardRect,
  size: Size,
  obstacles: readonly BoardRect[],
  allowRoof: boolean,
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
  if (allowRoof) {
    // 能让出整座城楼时，把增减量放在上方，拥挤时照常按本格择空。
    spots.push([center, city.top - height - GAP]);
    spots.push([center, city.top - height / 2], [center, (city.top + roof) / 2], [center, roof]);
    // 棋子压住正中时，先试棋子与上一排城匾之间的空隙，再试本城屋面两侧。
    for (const box of obstacles) {
      if (box.left >= center + width || box.left + box.width <= center) continue;
      for (const top of [box.top - height - GAP, box.top + box.height + GAP])
        if (top >= city.top - height - GAP && top <= roof) spots.push([center, top]);
    }
    spots.sort((a, b) => a[1] - b[1]);
    for (const left of [city.left, city.left + city.width - width])
      spots.push([left, city.top], [left, roof]);
  }
  for (const side of sides) spots.push([side, roof], [side, y - height / 2]);
  // 上下沿被棋子或别城实扣占了一端时，仍可贴本城横向让出这段。城心须在特写边内。
  const left = Math.max(bounds.left + GAP, x - width);
  const right = Math.min(bounds.left + bounds.width - width - GAP, x);
  for (const top of across) {
    spots.push([Math.max(left, Math.min(center, right)), top], [left, top], [right, top]);
    for (const box of obstacles) {
      for (const start of [box.left - width - GAP, box.left + box.width + GAP])
        if (start > left && start < right) spots.push([start, top]);
    }
  }
  return available(bounds, size, obstacles, spots);
}

/** 一次排完同拍实扣，再给唯一的重大变化让位。任一项放不下，整笔对照转到右栏。 */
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
  let closeup: BoardRect | null = null;
  let compact = false;
  const deltas = new Map<number, BoardRect>();
  let panel = false;
  for (const { tile, delta, closeup: detail, compact: text } of marks) {
    const city = board.cities.get(tile)!;
    if (detail) {
      closeup = beside(bounds, city, detail, obstacles, false);
      if (!closeup && text) {
        closeup = beside(bounds, city, text, obstacles, false);
        compact = closeup !== null;
      }
      if (closeup) {
        obstacles.push(closeup);
        continue;
      }
      panel = true;
    }
    if (!delta) continue;
    const spot = beside(
      bounds,
      city,
      delta,
      [...obstacles, ...buildings].filter((box) => box !== city),
      true,
    );
    if (spot) {
      deltas.set(tile, spot);
      obstacles.push(spot);
    } else panel = true;
  }
  const left = bounds.left + 6;
  const right = bounds.left + bounds.width - 6 - receipt.width;
  const top = bounds.top + 4;
  const bottom = bounds.top + bounds.height - 4 - receipt.height;
  return {
    closeup,
    compact,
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
