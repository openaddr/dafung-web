/** 沙盘、城格和叠牌都用同一帧的屏幕投影，单位为 CSS 像素。 */
export type BoardRect = Pick<DOMRect, "left" | "top" | "width" | "height">;

export interface BoardOccupancy {
  bounds: BoardRect;
  cities: ReadonlyMap<number, BoardRect>;
  occupied: readonly BoardRect[];
}

const cityFocus =
  "[data-city-target], [data-city-fire], [data-city-reaction-target], [data-city-seat-location], [data-city-readout]";
const boardControls = ".bv-token-target, .bv-pawn-group-trigger, .bv-city-group, .bv-seat-location";

/** 首次亮牌和链中新增的操作、定位与城防确数共用同一组边界。 */
export function boardTargets(board: Element) {
  return Array.from(board.querySelectorAll(`${cityFocus}, ${boardControls}`));
}

/** 只在布置时测量。保留每个实际圆棋，后续谁会识破尚未公开。 */
export function readBoardOccupancy(board: Element, self: Element): BoardOccupancy {
  const cities = new Map<number, BoardRect>();
  const occupied: BoardRect[] = [];
  for (const tile of board.querySelectorAll<SVGGElement>("#bv-tiles [data-tile]")) {
    const box = tile.getBoundingClientRect();
    cities.set(Number(tile.dataset.tile), box);
    if (tile.matches(`${cityFocus}, [data-pressing]`)) occupied.push(box);
  }
  const marks = board.querySelectorAll(
    `${boardControls}, .bv-pawn, .bv-march-ring, .bv-march-origin, .bv-march-draw, .bv-march-road, .public-card-slot`,
  );
  for (const mark of marks) {
    if (mark === self) continue;
    const start = mark.getAttribute("data-march-start");
    if (start !== null && Number(document.timeline.currentTime) < Number(start)) continue;
    occupied.push(mark.getBoundingClientRect());
  }
  return { bounds: board.getBoundingClientRect(), cities, occupied };
}

/** 台基、城匾、火焰和确数都在城格下半部。普通城楼上半部留给就近的单行读数。 */
export function boardReadouts({ cities }: BoardOccupancy): BoardRect[] {
  return Array.from(cities.values(), ({ left, top, width, height }) => ({
    left,
    width,
    top: top + height / 2,
    height: height / 2,
  }));
}

export function boardObstacles({ cities, occupied }: BoardOccupancy, targets: ReadonlySet<number>) {
  const boxes = [...occupied];
  for (const index of targets) {
    const city = cities.get(index);
    if (!city) throw new Error(`沙盘缺少城格 ${index} 的触区`);
    boxes.push(city);
  }
  return boxes;
}

/** 负值为重叠，零表示贴边。 */
export function boardClearance(rect: BoardRect, boxes: readonly BoardRect[]) {
  let space = Infinity;
  for (const box of boxes) {
    space = Math.min(
      space,
      Math.max(
        box.left - rect.left - rect.width,
        rect.left - box.left - box.width,
        rect.top - box.top - box.height,
        box.top - rect.top - rect.height,
      ),
    );
  }
  return space;
}
