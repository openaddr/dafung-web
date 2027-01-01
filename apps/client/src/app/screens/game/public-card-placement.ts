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
export function publicCardStack(table: PublicCardTable, count: number, previous = false) {
  // 拦检尚未出牌，沙盘上只留上一次识破的原牌。
  if (count === 0) return { width: 1, pitch: 0, stamp };
  const capacity =
    table.kind === "jinnang" && table.rootSeq !== null ? Math.max(count, 1 + counterCount) : count;
  return {
    width: previous ? Math.max(stackWidth(capacity), stackWidth(count) + 1) : stackWidth(capacity),
    pitch: pitch(count),
    stamp,
  };
}

interface CardPlacement {
  edge: "top" | "bottom" | "inside";
  left: number;
  top: number;
  scale: number;
}

/** 按牌带上下界截取指向经过的横段。原牌入场时连线还没画出。 */
function aimAcrossBand(
  from: BoardRect,
  to: BoardRect,
  top: number,
  height: number,
): BoardRect | null {
  const [a, b] = from.top < to.top ? [from, to] : [to, from];
  const dy = b.top - a.top;
  const start = top - a.top - Math.max(a.height, b.height);
  const end = top + height - a.top;
  if (start > dy || end < 0) return null;
  const dx = b.left - a.left;
  const x1 = a.left + dx * (dy === 0 ? 0 : Math.max(0, start / dy));
  const x2 = a.left + dx * (dy === 0 ? 1 : Math.min(1, end / dy));
  return {
    top,
    height,
    left: Math.min(x1, x2),
    width: Math.abs(x2 - x1) + Math.max(a.width, b.width),
  };
}

function coveredArea(rect: BoardRect, boxes: readonly BoardRect[]) {
  let area = 0;
  for (const box of boxes) {
    const width =
      Math.min(rect.left + rect.width, box.left + box.width) - Math.max(rect.left, box.left);
    const height =
      Math.min(rect.top + rect.height, box.top + box.height) - Math.max(rect.top, box.top);
    if (width > 0 && height > 0) area += width * height;
  }
  return area;
}

/** 交涉卡固定在交易城对沿，其他亮牌按整链找空位，先两沿再盘内。 */
export function publicCardPlacement(
  table:
    | PublicCardTable
    | Pick<PublicExploration, "kind" | "tileIndex">
    | { kind: "trade"; tileIndex: number },
  size: Pick<BoardRect, "width" | "height">,
  board: BoardOccupancy,
): CardPlacement {
  const { bounds } = board;
  const fit = Math.min(
    size.width > bounds.width ? bounds.width / size.width : 1,
    size.height > bounds.height ? bounds.height / size.height : 1,
  );
  if (table.kind === "trade") {
    const city = board.cities.get(table.tileIndex)!;
    const edge = city.top + city.height / 2 < bounds.top + bounds.height / 2 ? "bottom" : "top";
    const left = Math.max(0, bounds.width - size.width * fit) / 2;
    const room = Math.max(0, bounds.height - size.height * fit);
    const gap = Math.min(4, room / 2);
    return { edge, left, top: edge === "top" ? gap : room - gap, scale: fit };
  }

  const targets = new Set<number>();
  let destinations: readonly number[] = [];
  if (table.kind !== "treasure") targets.add(table.sourceTileIndex);
  if (table.kind === "inspection" || table.kind === "treasure") {
    targets.add(table.tileIndex);
    if (table.kind === "inspection") destinations = [table.tileIndex];
  } else if (table.targets.kind === "city") {
    for (const tile of table.targets.ids) targets.add(tile);
    if (table.targets.fireWall) targets.add(table.targets.fireWall.sourceTileIndex);
    destinations = table.targets.fireWall
      ? [table.targets.fireWall.sourceTileIndex]
      : table.targets.ids;
  } else {
    for (const tile of table.targets.tileIndices) targets.add(tile);
    destinations = table.targets.tileIndices;
  }

  const important = boardObstacles(board, targets);
  const obstacles = [...important, ...boardReadouts(board)];
  let crowded: CardPlacement | null = null;
  let covered = Infinity;
  let total = Infinity;
  for (const scale of new Set([fit, Math.min(fit, 0.8)])) {
    const width = Math.min(bounds.width, size.width * scale);
    const height = Math.min(bounds.height, size.height * scale);
    const center = (bounds.width - width) / 2;
    const middle = (bounds.height - height) / 2;
    const gap = Math.min(4, center, middle);
    const right = bounds.width - width - gap;
    const bottom = bounds.height - height - gap;
    // 每个空档都有一端紧邻边界或障碍。盘内也只检查这些端点和中线。
    const rows = new Set([gap, bottom, middle]);
    for (const box of obstacles) {
      rows.add(box.top - bounds.top - height - gap);
      rows.add(box.top - bounds.top + box.height + gap);
    }
    let best: CardPlacement | null = null;
    let space = gap;
    for (const top of rows) {
      if (top < gap || top > bottom) continue;
      const edge = top === gap ? "top" : top === bottom ? "bottom" : "inside";
      if (edge === "inside" && best && best.edge !== "inside") return best;
      const y = top + bounds.top;
      const boxes = obstacles.filter(
        (box) => box.top <= y + height + gap && box.top + box.height >= y - gap,
      );
      if (table.kind !== "treasure") {
        const from = board.cities.get(table.sourceTileIndex)!;
        for (const tile of destinations) {
          const path = aimAcrossBand(from, board.cities.get(tile)!, y, height);
          if (path) boxes.push(path);
        }
      }
      const columns = new Set([center, gap, right]);
      for (const box of boxes) {
        columns.add(box.left - bounds.left - width - gap);
        columns.add(box.left - bounds.left + box.width + gap);
      }
      for (const left of columns) {
        if (left < gap || left > right) continue;
        const rect = { left: bounds.left + left, top: y, width, height };
        const clearance = boardClearance(rect, boxes);
        if (clearance >= space) {
          if (
            clearance === space &&
            best &&
            Math.abs(left - center) >= Math.abs(best.left - center)
          )
            continue;
          space = clearance;
          best = { edge, left, top, scale };
        } else if (!best) {
          const overlap = coveredArea(rect, important);
          if (overlap > covered) continue;
          const area = coveredArea(rect, boxes);
          if (overlap === covered && area >= total) continue;
          covered = overlap;
          total = area;
          crowded = { edge, left, top, scale };
        }
      }
    }
    if (best) return best;
  }
  return crowded!;
}
