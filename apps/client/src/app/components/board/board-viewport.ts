import type { Board, BoardPos } from "@dafung/core/engine/board";
import { CITY_ART_BOX, TILE_SCALE } from "./city-scene";
import { CITY_PLAQUE, plaqueBottom, type PlaqueProjection } from "./city-plaque-geometry";

export interface ViewBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 显示城心按环序索引，与地图和座位副本分开。 */
export type CityCenters = readonly Readonly<BoardPos>[];

interface BoardMeasurement {
  width: number;
  height: number;
}

export interface CityTargetGroup {
  left: number;
  top: number;
  width: number;
  height: number;
  tiles: number[];
}

interface BoardProjection {
  readonly groups: readonly CityTargetGroup[];
  readonly viewport: ReturnType<typeof fitBoardViewport>;
  readonly targets: readonly { x: number; y: number; width: number; height: number }[];
  /** 城名、等级、薄条、确数和候选印同用本次投影。 */
  readonly plaque: PlaqueProjection;
}

export interface BoardLayout {
  readonly fit: ViewBox;
  readonly centers: CityCenters;
  readonly projection: BoardProjection | null;
}

/** 驻留、行军落位与锦囊指向共用城心，槽位偏移保留图稿单位。 */
export function pawnPosition(centers: CityCenters, tile: number, offset: BoardPos): BoardPos {
  const center = centers[tile];
  return { x: center.x + offset.x, y: center.y + offset.y };
}

/** 演出在提取时定格城格和槽位。只有棋子锚点带偏移，驿道、城池直接用城心。 */
export interface BoardAnchor {
  readonly tileIndex: number;
  readonly offset?: BoardPos;
}

export function anchorPosition(centers: CityCenters, { tileIndex, offset }: BoardAnchor): BoardPos {
  return offset === undefined ? centers[tileIndex] : pawnPosition(centers, tileIndex, offset);
}

const BREATH = 1.04;
export const BOARD_TOUCH_SIZE = 40;
export const BOARD_ASPECT_RATIO = "xMidYMid meet";

/** 地图坐标只读。关中按行列利用安全区内的中栏，中原保留地图本身的环路比例。 */
export function computeBoardLayout(
  board: Board,
  area?: { mapId: string | null; width: number; height: number },
): BoardLayout {
  const centers = board.tiles.map(({ position }) => ({ ...position }));
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const p of centers) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  const x0 = minX + CITY_ART_BOX.x * TILE_SCALE,
    y0 = minY + CITY_ART_BOX.y * TILE_SCALE,
    x1 = maxX + (CITY_ART_BOX.x + CITY_ART_BOX.w) * TILE_SCALE,
    y1 = maxY + (CITY_ART_BOX.y + CITY_ART_BOX.h) * TILE_SCALE;
  const w = (x1 - x0) * BREATH,
    h = (y1 - y0) * BREATH;
  const fit = { x: (x0 + x1) / 2 - w / 2, y: (y0 + y1) / 2 - h / 2, w, h };
  if (area === undefined) return { fit, centers, projection: null };
  if (area.mapId === "guanzhong") {
    // P17 两侧各留 6px，窄屏先收留白。余量均分给五段列距、三段行距。
    const columns = new Set(centers.map(({ x }) => x)).size;
    const rows = new Set(centers.map(({ y }) => y)).size;
    const dx = (area.width - (area.width < 300 ? 4 : 12)) / (columns + 0.15);
    const dy = (area.height - 10) / (rows + 0.08);
    const spanX = dx * (columns - 1),
      spanY = dy * (rows - 1);
    const scale = Math.min(spanX / (maxX - minX), dy / (CITY_ART_BOX.h * TILE_SCALE));
    const midX = (minX + maxX) / 2,
      midY = (minY + maxY) / 2;
    for (const center of centers) {
      center.x = midX + (((center.x - midX) / (maxX - minX)) * spanX) / scale;
      center.y = midY + (((center.y - midY) / (maxY - minY)) * spanY) / scale;
    }
    fit.w = area.width / scale;
    fit.h = area.height / scale;
    fit.x = midX - fit.w / 2;
    fit.y = midY - fit.h / 2;
  }
  return { fit, centers, projection: projectBoard(fit, centers, area) };
}

export function fitBoardViewport(view: ViewBox, width: number, height: number) {
  const scale = Math.min(width / view.w, height / view.h);
  return {
    width,
    height,
    scale,
    x: (width - view.w * scale) / 2 - view.x * scale,
    y: (height - view.h * scale) / 2 - view.y * scale,
  };
}

/** 同一城格只设一个触区。每对城按间距较大的轴平分边界，在驿道中点留出空隙。
 *  矩形保留世界坐标，输入层与公开牌避让读取同一个实际边界。 */
export function projectBoard(
  fit: ViewBox,
  centers: CityCenters,
  area: BoardMeasurement,
): BoardProjection {
  const viewport = fitBoardViewport(fit, area.width, area.height);
  const { scale } = viewport;
  const unit = scale * TILE_SCALE;
  const nameSize = Math.min(14, Math.max(area.width < 300 ? 11 : 12, unit * 25));
  const desired = nameSize / (CITY_PLAQUE.nameFontSize * unit);
  const widthWithEdge = (CITY_PLAQUE.width + 5) * desired * TILE_SCALE;
  const readoutBottom = plaqueBottom(desired) * TILE_SCALE;
  const gap = 4 / scale;
  const targets = centers.map((center) => {
    let width = Math.max(BOARD_TOUCH_SIZE / scale, 130 * TILE_SCALE, widthWithEdge);
    const screenY = viewport.y + center.y * scale;
    const verticalRoom = (Math.min(screenY, viewport.height - screenY) - 0.5) / scale;
    let height = Math.max(
      BOARD_TOUCH_SIZE / scale,
      152 * TILE_SCALE,
      2 * Math.min(readoutBottom, verticalRoom),
    );
    for (const other of centers) {
      if (other === center) continue;
      const x = Math.abs(center.x - other.x),
        y = Math.abs(center.y - other.y);
      if (x >= y) width = Math.min(width, x - gap);
      else height = Math.min(height, y - gap);
    }
    return { x: center.x - width / 2, y: center.y - height / 2, width, height };
  });
  // 先分配互斥触区，再按最窄、最矮城格统一排字。换主、增减盾与开关确数均不参与取景。
  const halfHeight = Math.min(...targets.map((hit) => hit.height)) / (2 * TILE_SCALE);
  const labelScale = Math.min(
    desired,
    (halfHeight - CITY_PLAQUE.y) / (plaqueBottom(1) - CITY_PLAQUE.y),
  );
  const width = Math.min(...targets.map((hit) => hit.width)) / (TILE_SCALE * labelScale) - 5;
  const plaque = { scale: labelScale, width: Math.min(CITY_PLAQUE.width, width) };
  const crowded = targets.some(
    ({ width, height }) => Math.min(width, height) < BOARD_TOUCH_SIZE / scale,
  );
  const groups = crowded ? groupCityTargets(targets, viewport) : [];
  return { viewport, targets, groups, plaque };
}

/** 触区放大到一指后相交，合并为整组入口。组内的选择另用完整按钮。 */
function groupCityTargets(targets: BoardProjection["targets"], view: BoardProjection["viewport"]) {
  const groups: CityTargetGroup[] = [];
  for (const [tile, box] of targets.entries()) {
    const width = Math.max(BOARD_TOUCH_SIZE, box.width * view.scale);
    const height = Math.max(BOARD_TOUCH_SIZE, box.height * view.scale);
    let left = Math.max(
      0,
      Math.min(view.width - width, view.x + (box.x + box.width / 2) * view.scale - width / 2),
    );
    let top = Math.max(
      0,
      Math.min(view.height - height, view.y + (box.y + box.height / 2) * view.scale - height / 2),
    );
    let right = left + width,
      bottom = top + height;
    const tiles = [tile];
    for (let i = 0; i < groups.length;) {
      const other = groups[i];
      if (
        left >= other.left + other.width + 1 ||
        top >= other.top + other.height + 1 ||
        right + 1 <= other.left ||
        bottom + 1 <= other.top
      ) {
        i++;
        continue;
      }
      groups.splice(i, 1);
      tiles.push(...other.tiles);
      left = Math.min(left, other.left);
      top = Math.min(top, other.top);
      right = Math.max(right, other.left + other.width);
      bottom = Math.max(bottom, other.top + other.height);
      i = 0;
    }
    groups.push({ left, top, width: right - left, height: bottom - top, tiles });
  }
  return groups.filter((group) => group.tiles.length > 1);
}

/** 沙盘留位改变时先变尺寸，排布提交时才可能换 viewBox；两次通知读到同一版就只更新一次。 */
export function observeBoardViewport(svg: Element, update: () => void): () => void {
  const current = () => {
    const { width, height } = svg.getBoundingClientRect();
    return [width, height, svg.getAttribute("viewBox")].join("/");
  };
  let displayed = current();
  const sync = () => {
    const next = current();
    if (displayed === next) return;
    displayed = next;
    update();
  };
  const resize = new ResizeObserver(sync);
  resize.observe(svg);
  const projection = new MutationObserver(sync);
  projection.observe(svg, { attributes: true, attributeFilter: ["viewBox"] });
  return () => {
    resize.disconnect();
    projection.disconnect();
  };
}
