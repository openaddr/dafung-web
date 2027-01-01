import { recordFrameWork } from "@app/frameDiag";

/** 沙盘、城格和叠牌都用同一帧的屏幕投影，单位为 CSS 像素。 */
export type BoardRect = Pick<DOMRect, "left" | "top" | "width" | "height">;

export interface BoardOccupancy {
  bounds: BoardRect;
  cities: ReadonlyMap<number, BoardRect>;
  occupied: readonly BoardRect[];
}

const cityFocus =
  "[data-city-target], [data-city-fire], [data-city-reaction-target], [data-city-seat-location], [data-city-readout], [data-tile][data-pressing]";
const boardControls =
  ".bv-token-target, .bv-pawn-group-trigger, .bv-city-group, .bv-seat-location, .bv-location-chevron";
const landmarks = `${boardControls}, .bv-pawn, .bv-march-ring, .bv-march-origin, .bv-march-road, .public-card-slot`;

/** 按沙盘节点归局。预览与卸载后的测量不能记到当前对局。 */
const boardGames = new WeakMap<Element, string>();

export function bindBoardGame(board: Element, gameId: string) {
  boardGames.set(board, gameId);
  return () => {
    boardGames.delete(board);
  };
}

/** 首次亮牌和链中新增的操作、定位与城防确数共用同一组边界。 */
export function boardTargets(board: Element) {
  return Array.from(board.querySelectorAll(`${cityFocus}, ${boardControls}`));
}

/** 只在布置时测量。保留每个实际圆棋，后续谁会识破尚未公开。 */
function measureBoard(board: Element) {
  const start = performance.now();
  const cities = new Map<number, BoardRect>();
  const occupied: BoardRect[] = [];
  for (const tile of board.querySelectorAll<SVGGElement>("#bv-tiles [data-tile]")) {
    const box = tile.getBoundingClientRect();
    cities.set(Number(tile.dataset.tile), box);
    if (tile.matches(cityFocus)) occupied.push(box);
  }
  const marks = new Map<Element, BoardRect>();
  for (const mark of board.querySelectorAll(landmarks)) {
    if (mark.hasAttribute("data-march-pending")) continue;
    marks.set(mark, mark.getBoundingClientRect());
  }
  const bounds = board.getBoundingClientRect();
  recordFrameWork(boardGames.get(board), "boardOccupancy", start);
  return (self?: Element): BoardOccupancy => {
    const boxes = [...occupied];
    for (const [mark, box] of marks) if (mark !== self) boxes.push(box);
    return { bounds, cities, occupied: boxes };
  };
}

export function readBoardOccupancy(board: Element, self?: Element): BoardOccupancy {
  return measureBoard(board)(self);
}

type ReadBoard = ReturnType<typeof measureBoard>;
type Placement = (read: ReadBoard, viewport: boolean, resize: ResizeObserver) => void;
type Layer = "card" | "strike" | "receipt";
const sized = "[data-strike-tile], .bv-capital-flag, .public-card-slot";
const positions = `${landmarks}, .bv-stack, #bv-seat-location, [data-tile], .bv-token, .bv-capital-flag, .fx-city-compact`;
const obstacles = `${positions}, [data-strike-tile]`;

/** 铜钱、碎片等特效和读屏文本不参与占位。受击读数由本轮排布写入，不能再被自己的样式唤醒。 */
function affectsLayout({ type, target, attributeName, addedNodes, removedNodes }: MutationRecord) {
  const node = target as Element;
  if (type === "attributes") {
    if (attributeName === "style" || attributeName === "class" || attributeName === "transform")
      return node.matches(positions);
    return true;
  }
  if (node.closest("#bv-tiles, #bv-seat-location, [data-strike-tile], .fx-city-compact"))
    return true;
  for (const child of [...addedNodes, ...removedNodes]) {
    if (child instanceof Element && (child.matches(obstacles) || child.querySelector(obstacles)))
      return true;
  }
  return false;
}

type Layers = Record<Layer, Set<Placement>>;

function watchBoard(board: Element, layers: Layers) {
  const notify = (viewport: boolean, initial?: Placement | Layer, changed = true) => {
    // 只在本次同步通知内共享。亮牌没有新冲突时无需测全盘，下一次提交必须重新读盒。
    let measured: ReadBoard | undefined;
    const read: ReadBoard = (self) => (measured ??= measureBoard(board))(self);
    const strike =
      initial === "strike" || (typeof initial === "function" && layers.strike.has(initial));
    for (const key of ["card", "strike", "receipt"] as const) {
      for (const place of layers[key]) {
        // 换拍的受击读数可能只改了位置。即使未增删节点，屏外收支也要当场避开它。
        const requested = initial === place || initial === key;
        if (changed || requested || (key === "receipt" && strike))
          place(read, viewport || requested, resize);
      }
    }
  };
  const map = board.querySelector("#board");
  const location = board.querySelector("#bv-seat-location");
  if (!map || !location) throw new Error("沙盘缺少城格投影或席位定位回执");
  const size = () => {
    const { width, height } = map.getBoundingClientRect();
    return [width, height, map.getAttribute("viewBox")].join("/");
  };
  let projection = size();
  const resize = new ResizeObserver(() => {
    const next = size();
    const viewport = projection !== next;
    projection = next;
    notify(viewport);
  });
  resize.observe(board);
  resize.observe(map);
  resize.observe(location);
  let watching = new Set<Element>();
  const watchSizes = () => {
    const next = new Set(board.querySelectorAll(sized));
    for (const node of watching) if (!next.has(node)) resize.unobserve(node);
    for (const node of next) if (!watching.has(node)) resize.observe(node);
    watching = next;
  };
  watchSizes();
  const update = (records: MutationRecord[], initial?: Placement | Layer) => {
    const viewport = records.some(
      ({ target, attributeName }) => target === map && attributeName === "viewBox",
    );
    const changed = viewport || records.some(affectsLayout);
    if (!changed && !initial) return;
    if (viewport) projection = size();
    if (changed && records.some(({ type }) => type === "childList")) watchSizes();
    notify(viewport, initial, changed);
  };
  const changes = new MutationObserver((records) => update(records));
  changes.observe(board, {
    subtree: true,
    attributes: true,
    childList: true,
    attributeFilter: [
      "style",
      "class",
      "transform",
      "data-edge",
      "data-pressing",
      "data-city-target",
      "data-city-readout",
      "data-city-fire",
      "data-city-seat-location",
      "data-city-reaction-target",
      "data-march-pending",
      "data-traversed",
      "data-march-lifted",
    ],
  });
  // 只认城格投影的 viewBox。特效内的局部 SVG 各自变换，无需全盘重排。
  changes.observe(map, { attributes: true });
  return {
    commit: (initial?: Placement | Layer) => update(changes.takeRecords(), initial),
    stop: () => {
      changes.disconnect();
      resize.disconnect();
    },
  };
}

/** Portal 空着时保留订阅。只要亮牌或攻城已在测量，首次出现的收支也能赶上同一拍。 */
function boardSubscriptions(board: Element) {
  const layers: Layers = { card: new Set(), strike: new Set(), receipt: new Set() };
  const active = new Map<Placement, () => boolean>();
  let observer: ReturnType<typeof watchBoard> | null = null;
  const sync = () => {
    if (
      layers.card.size ||
      layers.strike.size ||
      [...active.values()].some((hasNotes) => hasNotes())
    )
      observer ??= watchBoard(board, layers);
    else if (observer) {
      observer.stop();
      observer = null;
    }
  };
  return {
    layers,
    active,
    sync,
    commit(initial?: Placement | Layer) {
      sync();
      if (observer) observer.commit(initial);
    },
  };
}

const watchers = new WeakMap<Element, ReturnType<typeof boardSubscriptions>>();

/** 初次同步就位。后续按亮牌、城况、屏外收支的顺序让位。 */
export function observeBoardOccupancy(
  board: Element,
  layer: Layer,
  place: Placement,
  hasNotes = () => true,
) {
  let watcher = watchers.get(board);
  if (!watcher) {
    watcher = boardSubscriptions(board);
    watchers.set(board, watcher);
  }
  const { layers, active, sync } = watcher;
  if (layer === "receipt") active.set(place, hasNotes);
  layers[layer].add(place);
  watcher.commit(place);
  return () => {
    layers[layer].delete(place);
    active.delete(place);
    sync();
    if (layers.card.size || layers.strike.size || layers.receipt.size) return;
    watchers.delete(board);
  };
}

/** React 已经提交新触区，直接处理积累的变动，不等下一次观察回调。 */
export function commitBoardOccupancy(board: Element, layer?: Layer) {
  const watcher = watchers.get(board);
  if (!watcher) throw new Error("提交沙盘占位时缺少观察器");
  watcher.commit(layer);
}

/** 城匾、火焰和确数都在城格下半部。普通城楼上半部留给就近的单行读数。 */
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
