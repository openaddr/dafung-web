import type { BoardPos } from "@dafung/core/engine/board";
import { CITY_ART_BOX, TILE_SCALE } from "./city-scene";

export interface ViewBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

const BREATH = 1.04;
export const BOARD_ASPECT_RATIO = "xMidYMin meet";

/** 由地图坐标和城池图稿范围推导固定总览视口（ADR-0027）。 */
export function computeFitView(tiles: readonly { position: BoardPos }[]): ViewBox {
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const { position: p } of tiles) {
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
  return { x: (x0 + x1) / 2 - w / 2, y: (y0 + y1) / 2 - h / 2, w, h };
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

export function readBoardViewport(svg: SVGSVGElement) {
  const viewBox = svg.getAttribute("viewBox");
  if (viewBox === null || svg.clientWidth <= 0 || svg.clientHeight <= 0) return null;
  const [x, y, w, h] = viewBox.split(/[\s,]+/).map(Number);
  if (!(w > 0 && h > 0 && Number.isFinite(x) && Number.isFinite(y)))
    throw new Error("棋盘取景盒无效");
  return fitBoardViewport({ x, y, w, h }, svg.clientWidth, svg.clientHeight);
}
