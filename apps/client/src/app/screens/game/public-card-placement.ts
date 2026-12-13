import { JINNANG_CARDS } from "@dafung/core/engine/jinnang";
import {
  boardClearance,
  boardObstacles,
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

/** 按公开目录预留整链。间距以牌宽为单位，第一张另留作废印的位置。 */
export function publicCardStack(table: PublicCardTable, count: number) {
  const capacity =
    table.kind === "jinnang" && table.rootSeq !== null ? Math.max(count, 1 + counterCount) : count;
  return {
    width: capacity === 1 ? 1 : 1 + stamp + (capacity - 1) * pitch(capacity),
    pitch: pitch(count),
    stamp,
  };
}

interface CardPlacement {
  edge: "top" | "bottom";
  left: number;
  top: number;
}

/** 按整链预留宽度寻找沙盘空位。上下两沿均无解时交给右栏。 */
export function publicCardPlacement(
  table: PublicCardTable | PublicExploration,
  { width, height }: Pick<BoardRect, "width" | "height">,
  board: BoardOccupancy,
): CardPlacement | null {
  const targets = new Set<number>();
  if (table.kind !== "treasure") targets.add(table.sourceTileIndex);
  if (table.kind === "inspection" || table.kind === "treasure") targets.add(table.tileIndex);
  else if (table.targets.kind === "city") {
    for (const tile of table.targets.ids) targets.add(tile);
    if (table.targets.fireWall) targets.add(table.targets.fireWall.sourceTileIndex);
  } else {
    for (const tile of table.targets.tileIndices) targets.add(tile);
  }

  const { bounds } = board;
  const boxes = boardObstacles(board, targets);
  const center = (bounds.width - width) / 2;
  const gap = Math.min(4, center, (bounds.height - height) / 2);
  if (gap < 0) return null;
  // 每个可用区间必有一端挨着边界或障碍，按这些端点找空位即可。
  const right = bounds.width - width - gap;
  const candidates = new Set([center, gap, right]);
  for (const box of boxes) {
    candidates.add(box.left - bounds.left - width - gap);
    candidates.add(box.left - bounds.left + box.width + gap);
  }
  let best: CardPlacement | null = null;
  let space = gap;
  for (const edge of ["top", "bottom"] as const) {
    const top = edge === "top" ? gap : bounds.height - height - gap;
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
