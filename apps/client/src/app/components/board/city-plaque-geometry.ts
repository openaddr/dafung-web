import type { TileVisualState } from "./city-scene";

export const CITY_PLAQUE = {
  y: 12,
  width: 97,
  nameFontSize: 22,
  targetTop: -58,
  height: 25,
  nameY: 24.5,
  barHeight: 11.5,
  readoutY: 61,
  readoutSize: 20,
};

export interface PlaqueProjection {
  readonly scale: number;
  readonly width: number;
}

/** 角框在城匾内缩放，指城弧线在沙盘坐标系里避让它。 */
export function targetCornerTop(scale: number) {
  const { y, targetTop } = CITY_PLAQUE;
  return y + (targetTop - y) * scale;
}

/** 留足薄条下的一整行确数。静态画面、局部攻城演出与驿道避让共用下界。 */
export function plaqueBottom(scale: number) {
  const { y, readoutY, readoutSize } = CITY_PLAQUE;
  return y + (readoutY + readoutSize / 2 - y) * scale;
}

/** 指示线和火烧驿道只让出实际画出的城匾，空城不预留防御条和数字。 */
export function visiblePlaqueBottom(
  scale: number,
  {
    level,
    showDefenseReadout,
    recoveryPreview,
  }: Pick<TileVisualState, "level" | "showDefenseReadout" | "recoveryPreview">,
) {
  const { y, height, barHeight } = CITY_PLAQUE;
  if (level === null) return y + height * scale;
  if (showDefenseReadout || recoveryPreview !== undefined) return plaqueBottom(scale);
  return y + (height + barHeight) * scale;
}

export function cityPlaqueSize(name: string, maxWidth: number, owned: boolean) {
  const nameWidth = [...name].length * CITY_PLAQUE.nameFontSize;
  const width = owned ? maxWidth : Math.min(maxWidth, Math.max(60, nameWidth + 7));
  const gradeWidth = owned ? Math.max(19, Math.min(24, width - nameWidth - 5)) : 0;
  const space = width - gradeWidth - 5;
  return {
    width,
    gradeWidth,
    // 极窄城格只收字间和字面宽度，笔画高度仍与同图其他城名一致。
    textLength: nameWidth > space ? space : undefined,
  };
}

/** 城名与攻城确数按屏幕字级缩放。上沿与城墙底边的距离跟随图稿，换向和显数都不挪楼。 */
export function plaqueTransform(scale: number) {
  return `translate(0 ${CITY_PLAQUE.y * (1 - scale)}) scale(${scale})`;
}
