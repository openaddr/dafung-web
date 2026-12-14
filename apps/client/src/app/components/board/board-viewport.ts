import type { Board, BoardPos } from "@dafung/core/engine/board";
import { CITY_ART_BOX, TILE_SCALE } from "./city-scene";

export interface ViewBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 显示城心按环序索引，与地图和座位副本分开。 */
export type CityCenters = readonly Readonly<BoardPos>[];

export interface BoardLayout {
  readonly fit: ViewBox;
  readonly centers: CityCenters;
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
export const BOARD_ASPECT_RATIO = "xMidYMin meet";

/** 首次量到沙盘前按地图与图稿范围总览。关中图只拉开显示城心，保留原取景边距。 */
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
  if (area === undefined || area.mapId !== "guanzhong") return { fit, centers };

  // 等比取景后把空余像素换回地图单位。两端城心各外移一半，等距各列、各行随之均分。
  const { scale } = fitBoardViewport(fit, area.width, area.height);
  const extraX = area.width / scale - w;
  const extraY = area.height / scale - h;
  for (const center of centers) {
    center.x += ((center.x - minX) / (maxX - minX) - 0.5) * extraX;
    center.y += ((center.y - minY) / (maxY - minY) - 0.5) * extraY;
  }
  return {
    fit: { x: fit.x - extraX / 2, y: fit.y - extraY / 2, w: w + extraX, h: h + extraY },
    centers,
  };
}

export function fitBoardViewport(view: ViewBox, width: number, height: number, topInset = 0) {
  const scale = Math.min(width / view.w, (height - topInset) / view.h);
  return {
    width,
    height,
    scale,
    x: (width - view.w * scale) / 2 - view.x * scale,
    y: topInset - view.y * scale,
  };
}

/** 沙盘留位改变时先变尺寸，排布提交时才可能换 viewBox；两次通知读到同一版就只更新一次。 */
export function observeBoardViewport(svg: Element, update: () => void): () => void {
  const current = () => [svg.clientWidth, svg.clientHeight, svg.getAttribute("viewBox")].join("/");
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

export function readBoardViewport(svg: SVGSVGElement) {
  const viewBox = svg.getAttribute("viewBox");
  if (viewBox === null || svg.clientWidth <= 0 || svg.clientHeight <= 0) return null;
  const [x, y, w, h] = viewBox.split(/[\s,]+/).map(Number);
  if (!(w > 0 && h > 0 && Number.isFinite(x) && Number.isFinite(y)))
    throw new Error("棋盘取景盒无效");
  return fitBoardViewport({ x, y, w, h }, svg.clientWidth, svg.clientHeight);
}
