import { JINNANG_CARDS } from "@dafung/core/engine/jinnang";
import {
  boardClearance,
  boardObstacles,
  boardReadouts,
  type BoardOccupancy,
  type BoardRect,
} from "@app/components/board/board-occupancy";
import type { PublicCardTable, PublicExploration } from "@app/fx/public-cards";

const counterCount = JINNANG_CARDS.reduce(
  (sum, card) => (card.effect.kind === "counter" ? sum + card.copies : sum),
  0,
);
const pitch = (count: number) => 0.29 + 0.42 / count;
const stamp = 0.37;
const stackWidth = (count: number) => (count === 1 ? 1 : 1 + stamp + (count - 1) * pitch(count));

/** 按公开目录预留整链。间距以牌宽为单位，第一张另留作废印的位置。 */
export function publicCardStack(table: PublicCardTable, count: number) {
  const capacity =
    table.kind === "jinnang" && table.rootSeq !== null ? Math.max(count, 1 + counterCount) : count;
  return {
    width: stackWidth(capacity),
    visibleWidth: stackWidth(count),
    pitch: pitch(count),
    stamp,
  };
}

interface CardPlacement {
  edge: "top" | "bottom";
  left: number;
  top: number;
}

/** 首张入叠时指示线还未画出。预留起止格之间落在牌带内的那一段，斜线另一侧仍能摆牌。 */
function aimAcrossEdge(
  from: BoardRect,
  to: BoardRect,
  edge: CardPlacement["edge"],
  top: number,
  height: number,
): BoardRect | null {
  const distance = (tile: BoardRect) =>
    edge === "top" ? tile.top - top - height : top - tile.top - tile.height;
  const [near, far] = distance(from) < distance(to) ? [from, to] : [to, from];
  if (distance(near) > 0) return null;
  const share = distance(far) <= 0 ? 1 : -distance(near) / (distance(far) - distance(near));
  const left = near.left + Math.min(0, far.left - near.left) * share;
  const right = near.left + near.width;
  const end = right + Math.max(0, far.left + far.width - right) * share;
  return { top, height, left, width: end - left };
}

/** 按整链预留宽度寻找沙盘空位。上下两沿均无解时交给右栏。 */
export function publicCardPlacement(
  table: PublicCardTable | PublicExploration,
  { width, height }: Pick<BoardRect, "width" | "height">,
  board: BoardOccupancy,
): CardPlacement | null {
  const targets = new Set<number>();
  let destinations: readonly number[] = [];
  if (table.kind !== "treasure") targets.add(table.sourceTileIndex);
  if (table.kind === "inspection" || table.kind === "treasure") targets.add(table.tileIndex);
  else if (table.targets.kind === "city") {
    for (const tile of table.targets.ids) targets.add(tile);
    if (table.targets.fireWall) targets.add(table.targets.fireWall.sourceTileIndex);
    destinations = table.targets.fireWall
      ? [table.targets.fireWall.sourceTileIndex]
      : table.targets.ids;
  } else {
    for (const tile of table.targets.tileIndices) targets.add(tile);
    destinations = table.targets.tileIndices;
  }

  const { bounds } = board;
  const obstacles = [...boardObstacles(board, targets), ...boardReadouts(board)];
  const center = (bounds.width - width) / 2;
  const gap = Math.min(4, center, (bounds.height - height) / 2);
  if (gap < 0) return null;
  // 每个可用区间必有一端挨着边界或障碍，按这些端点找空位即可。
  const right = bounds.width - width - gap;
  let best: CardPlacement | null = null;
  let space = gap;
  for (const edge of ["top", "bottom"] as const) {
    const top = edge === "top" ? gap : bounds.height - height - gap;
    const boxes = [...obstacles];
    if (table.kind !== "treasure") {
      const from = board.cities.get(table.sourceTileIndex)!;
      for (const tile of destinations) {
        const path = aimAcrossEdge(from, board.cities.get(tile)!, edge, bounds.top + top, height);
        if (path) boxes.push(path);
      }
    }
    const candidates = new Set([center, gap, right]);
    for (const box of boxes) {
      candidates.add(box.left - bounds.left - width - gap);
      candidates.add(box.left - bounds.left + box.width + gap);
    }
    for (const left of candidates) {
      if (left < gap || left > right) continue;
      const box = { left: bounds.left + left, top: bounds.top + top, width, height };
      const clearance = boardClearance(box, boxes);
      if (clearance < space) continue;
      if (clearance === space && best && Math.abs(left - center) >= Math.abs(best.left - center))
        continue;
      space = clearance;
      best = { edge, left, top };
    }
  }
  return best;
}
