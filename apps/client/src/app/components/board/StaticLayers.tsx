import { Theme, rgba } from "@dafung/core/engine/theme";
import type { CityCenters } from "./board-viewport";

/** 地形铺满画布，驿道与城楼共用当前世界坐标投影。 */
export function paintRoads(context: CanvasRenderingContext2D, centers: CityCenters) {
  const { roadEdge, road, roadArrow } = Theme.cityArt;
  context.save();
  context.lineCap = "round";
  context.lineJoin = "round";
  context.beginPath();
  context.moveTo(centers[0].x, centers[0].y);
  for (let i = 1; i < centers.length; i++) context.lineTo(centers[i].x, centers[i].y);
  context.closePath();
  context.strokeStyle = rgba(roadEdge);
  context.lineWidth = 34;
  context.stroke();
  context.strokeStyle = rgba(road);
  context.lineWidth = 25;
  context.stroke();

  // 箭头指向下一城，环首段用双箭头。
  context.beginPath();
  for (const [index, a] of centers.entries()) {
    const b = centers[(index + 1) % centers.length];
    context.save();
    context.translate((a.x + b.x) / 2, (a.y + b.y) / 2);
    context.rotate(Math.atan2(b.y - a.y, b.x - a.x));
    arrow(0);
    if (index === 0) arrow(13);
    context.restore();
  }
  context.strokeStyle = rgba(roadArrow);
  context.lineWidth = 5;
  context.stroke();
  context.restore();

  function arrow(x: number) {
    context.moveTo(x - 12, -10);
    context.lineTo(x, 0);
    context.lineTo(x - 12, 10);
  }
}
