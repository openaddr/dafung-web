import type { BoardPos } from "@dafung/core/engine/board";
import { targetCornerTop } from "@app/components/board/city-plaque-geometry";
import { CITY_ART_BOX, TILE_SCALE } from "@app/components/board/city-scene";
import { anchorPosition, type BoardLayout } from "@app/components/board/board-viewport";
import type { CardLine } from "./city-strike";

/** 动态宿主内的世界坐标绘制盒(ADR-0045):一个逻辑单位仍是一个宿主px。 */
export interface EffectBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 画笔/动画与包络共用的形状参数;CSS由消费点注入变量,不再另藏一份峰值。 */
export const POINT_MOTION = {
  coin: {
    radius: 11,
    haloStroke: 6,
    coreStroke: 1.5,
    fontSize: 13,
    baseline: 4,
    spin: 540,
  },
  pulse: {
    radius: 26,
    stroke: 3,
    shadowBlur: 5,
    startScale: 0.35,
    peakScale: 1.5,
  },
  ink: { radius: 34, startScale: 0.2, peakScale: 1.3 },
  // 落章弧由棋盘与拼点共用,CSS参数单源见fx.css;挂载测量拍读取最大尺度。
  seal: { side: 58, corner: 9, stroke: 3, fontSize: 32, baseline: 11 },
} as const;

export const cashRadius = POINT_MOTION.coin.radius + POINT_MOTION.coin.haloStroke / 2;

/** 中栏已扣安全区，左沿紧邻整列余额。起点、控制点、落点全在内缩矩形中，
 *  二次贝塞尔整段也在其中。贴上沿时向下拱，避免弧顶被削平。 */
export function cashArc(
  from: { x: number; y: number },
  board: { left: number; top: number; right: number; bottom: number },
  cashY: number,
) {
  const left = board.left + cashRadius;
  const top = board.top + cashRadius;
  const withinX = (x: number) => Math.max(left, Math.min(x, board.right - cashRadius));
  const withinY = (y: number) => Math.max(top, Math.min(y, board.bottom - cashRadius));
  const x = withinX(from.x);
  const y = withinY(from.y);
  const endY = withinY(cashY);
  const midY = (y + endY) / 2;
  const lift = Math.min(90, 24 + (x - left) * 0.18);
  const cx = withinX((x + left) / 2 + Math.min(90, Math.abs(y - endY) * 0.35));
  const cy = withinY(midY - top < lift ? midY + lift : midY - lift);
  return { x, y, cx, cy, endX: left, endY };
}

/** 线状画笔与局部包络共用;不改端点、虚线节奏或生产行军轨迹。 */
export const LINE_PAINT = {
  own: { halfLength: 46, y: -39, stroke: 8, dash: 30, gap: 138, dashEnd: -92 },
  jinnang: {
    stroke: 14,
    haloStroke: 25,
    anchorRadius: 7,
    featherStroke: 11,
    feather: [
      { x: -20, y: -17 },
      { x: 7, y: 0 },
      { x: -20, y: 17 },
    ],
  },
  // 路迹按屏幕 CSS 像素定宽，局部盒和笔画一起反算到棋盘。
  flow: { stroke: 2.5, haloStroke: 5 },
  // SVG默认miter连接的最大伸出;折线/箭羽绘制端也显式消费同值。
  miterLimit: 4,
} as const;

export const CITY_RING_RADIUS = 151;
export const JINNANG_FEATHER_D = LINE_PAINT.jinnang.feather
  .map((p, i) => `${i === 0 ? "M" : "L"} ${p.x},${p.y}`)
  .join(" ");

/** 全部烤定点的整段包络;虚线扫掠始终落在同一条路径内,不按当前帧缩盒。 */
export function pathEffectBox(
  points: readonly { x: number; y: number }[],
  padding: number,
): EffectBox {
  let x = points[0].x;
  let y = points[0].y;
  let right = x;
  let bottom = y;
  for (const point of points) {
    x = Math.min(x, point.x);
    y = Math.min(y, point.y);
    right = Math.max(right, point.x);
    bottom = Math.max(bottom, point.y);
  }
  return expandEffectBox({ x, y, width: right - x, height: bottom - y }, padding);
}

interface JinnangRoute {
  from: BoardPos;
  to: BoardPos;
  curve?: { first: BoardPos; last: BoardPos };
}

/** 起止位置始终取公告，墨线让开棋面和城匾。同格两棋之间留出一小段可辨方向的笔画。 */
export function jinnangRoute(
  { centers, fit, projection }: BoardLayout,
  anchors: CardLine,
  start: number,
  end: number,
): JinnangRoute {
  const a = anchorPosition(centers, anchors.from);
  const b = anchorPosition(centers, anchors.to);
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  // 同排指城从棋肩起笔，绕到城顶。控制点内收半笔，整段曲线也在沙盘内。
  // 斜跨和选人仍按两端连线裁切，避免把多目标线挤到同一排。
  const origin = centers[anchors.from.tileIndex];
  if (anchors.to.offset === undefined && origin.y === b.y && origin.x !== b.x) {
    // 小屏城匾相对城楼放大，按实际角框上沿收笔，箭羽和两角之间留出一笔墨宽。
    const stroke = LINE_PAINT.jinnang.haloStroke;
    const top = fit.y + stroke;
    const tip =
      projection === null
        ? b.y - end
        : b.y + targetCornerTop(projection.plaque.scale) * TILE_SCALE - stroke;
    const to = { x: b.x, y: Math.max(top, Math.min(b.y - end, tip)) };
    const lift = Math.min(140, Math.max(68, Math.abs(dx) * 0.1));
    const roof = Math.max(fit.y + stroke / 2, to.y - lift);
    const from = { x: a.x + (Math.sign(dx) * start) / 2, y: a.y - (start * Math.sqrt(3)) / 2 };
    const inset = (to.x - from.x) / 4;
    const approach = Math.sign(inset) * Math.min(Math.abs(inset), end / 2);
    return {
      from,
      to,
      curve: { first: { x: from.x + inset, y: roof }, last: { x: to.x - approach, y: roof } },
    };
  }
  const length = Math.hypot(dx, dy);
  const from = Math.min(start / length, 0.32);
  const to = Math.min(end / length, 0.32);
  return {
    from: { x: a.x + dx * from, y: a.y + dy * from },
    to: { x: b.x - dx * to, y: b.y - dy * to },
  };
}

/** 用同一条路径给箭羽定向、给笔画留出包络。曲线始终落在四点的凸包内。 */
export function jinnangStroke({ from, to, curve }: JinnangRoute) {
  const shape = LINE_PAINT.jinnang;
  const tail = curve ? curve.last : from;
  const angle = Math.atan2(to.y - tail.y, to.x - tail.x);
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const feather = shape.feather.map((p) => ({
    x: to.x + p.x * cos - p.y * sin,
    y: to.y + p.x * sin + p.y * cos,
  }));
  const points = curve ? [from, curve.first, curve.last, to] : [from, to];
  const box = unionEffectBoxes(
    pathEffectBox(points, Math.max(shape.haloStroke / 2, shape.anchorRadius)),
    pathEffectBox(feather, (shape.featherStroke / 2) * LINE_PAINT.miterLimit),
  );
  const draw = curve ? `C${curve.first.x} ${curve.first.y} ${curve.last.x} ${curve.last.y}` : "L";
  return { box, angle: (angle * 180) / Math.PI, d: `M${from.x} ${from.y}${draw} ${to.x} ${to.y}` };
}

export function expandEffectBox(box: EffectBox, padding: number): EffectBox {
  return {
    x: box.x - padding,
    y: box.y - padding,
    width: box.width + padding * 2,
    height: box.height + padding * 2,
  };
}

export function unionEffectBoxes(first: EffectBox, ...rest: EffectBox[]): EffectBox {
  const boxes = [first, ...rest];
  const x = Math.min(...boxes.map((b) => b.x));
  const y = Math.min(...boxes.map((b) => b.y));
  return {
    x,
    y,
    width: Math.max(...boxes.map((b) => b.x + b.width)) - x,
    height: Math.max(...boxes.map((b) => b.y + b.height)) - y,
  };
}

/** 任意旋转的外接圆保守界,含整个落章缩放弧,不读动画当前帧。 */
export function rotatingScaleBox(box: EffectBox, maxScale: number): EffectBox {
  const radius = (Math.hypot(box.width, box.height) * maxScale) / 2;
  return {
    x: box.x + box.width / 2 - radius,
    y: box.y + box.height / 2 - radius,
    width: radius * 2,
    height: radius * 2,
  };
}

/** React/命令式共用同一组属性,内容继续画在世界坐标,不用再换算一遍。 */
export function effectViewport(box: EffectBox) {
  return {
    width: box.width,
    height: box.height,
    viewBox: `${box.x} ${box.y} ${box.width} ${box.height}`,
    style: { left: box.x, top: box.y, width: box.width, height: box.height },
  };
}

/** 一格驿道一只沿路旋转的局部盒。墨线两侧与圆帽各留半笔，随宿主缩放重算。
 *  朝下的城边让出整块城匾与确数。保留让出的距离，揭线时仍跟随原程进度。 */
export function marchRoad([from, to]: readonly BoardPos[]) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const length = Math.hypot(dx, dy);
  const halfWidth = (CITY_ART_BOX.w / 2) * TILE_SCALE;
  const bottom = (CITY_ART_BOX.y + CITY_ART_BOX.h) * TILE_SCALE;
  const edge = length / Math.max(Math.abs(dx) / halfWidth, Math.abs(dy) / bottom);
  const start = dy > 0 ? edge : 0;
  const end = dy < 0 ? edge : 0;
  const visible = length - start - end;
  const { stroke, haloStroke } = LINE_PAINT.flow;
  return {
    d: `M0 0 H${visible}`,
    revealFrom: start / length,
    revealTo: 1 - end / length,
    style: {
      left: `${from.x + (dx * start) / length}px`,
      top: `${from.y + (dy * start) / length}px`,
      rotate: `${Math.atan2(dy, dx)}rad`,
      width: `calc(${visible}px + var(--fx-flow-halo-stroke))`,
      "--fx-flow-stroke": `calc(${stroke}px / var(--bv-world-scale))`,
      "--fx-flow-halo-stroke": `calc(${haloStroke}px / var(--bv-world-scale))`,
    },
  };
}
