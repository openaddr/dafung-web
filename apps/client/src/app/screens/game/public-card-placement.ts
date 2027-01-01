import type { BoardRect } from "@app/components/board/board-occupancy";
import type { PublicCardTable, PublicExploration } from "@app/fx/public-cards";

const pitch = (count: number) => 0.29 + 0.42 / count;
const stamp = 0.37;
const stackWidth = (count: number) => (count === 1 ? 1 : 1 + stamp + (count - 1) * pitch(count));

/** 只量已亮出的牌，整叠增长时仍以中心对齐。 */
export function publicCardStack(count: number, previous = false) {
  if (count === 0) return { width: 1, pitch: 0, stamp };
  return { width: stackWidth(count) + Number(previous), pitch: pitch(count), stamp };
}

interface CardPlacement {
  edge: "top" | "bottom";
  left: number;
  top: number;
  scale: number;
}

type CardLocation =
  | PublicCardTable
  | Pick<PublicExploration, "kind" | "tileIndex">
  | { kind: "trade"; tileIndex: number };

/** 一次亮牌只认原行动。连营让出火源，单一目标让出落点，其余让出出手城。 */
export function cardAnchor(table: CardLocation) {
  if ("tileIndex" in table) return table.tileIndex;
  const { targets } = table;
  if (targets.kind === "city" && targets.fireWall) return targets.fireWall.sourceTileIndex;
  const tiles = targets.kind === "city" ? targets.ids : targets.tileIndices;
  return tiles.length === 1 ? tiles[0] : table.sourceTileIndex;
}

export function publicCardPlacement(
  size: Pick<BoardRect, "width" | "height">,
  bounds: BoardRect,
  city: BoardRect,
): CardPlacement {
  const scale = Math.min(
    size.width > bounds.width ? bounds.width / size.width : 1,
    size.height > bounds.height ? bounds.height / size.height : 1,
  );
  const edge = city.top + city.height / 2 < bounds.top + bounds.height / 2 ? "bottom" : "top";
  const left = Math.max(0, bounds.width - size.width * scale) / 2;
  const room = Math.max(0, bounds.height - size.height * scale);
  const gap = Math.min(4, room / 2);
  return { edge, left, top: edge === "top" ? gap : room - gap, scale };
}
