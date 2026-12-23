export const CITY_PLAQUE = {
  y: 12,
  width: 97,
  nameFontSize: 22,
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

/** 留足薄条下的一整行确数。静态画面、局部攻城演出与驿道避让共用下界。 */
export function plaqueBottom(scale: number) {
  const { y, readoutY, readoutSize } = CITY_PLAQUE;
  return y + (readoutY + readoutSize / 2 - y) * scale;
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
