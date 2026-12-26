// 两排在木边内各借 4 像素，翻组和实际排牌共用同一宽度。
const TWO_ROW_BLEED = 8;

/** first 是本组陈列序号，pitch 是同排相邻左沿的布局像素差。 */
export function handRackRows(count: number, width: number, cardWidth: number) {
  if (count === 0) return [];
  if (count === 1) return [{ first: 0, count, pitch: 0 }];

  const exposed = (width - cardWidth) / (count - 1);
  // 单排至多压住四分之一张牌。牌名随整张牌叠放，不参与分排。
  if (exposed >= 40 && exposed >= cardWidth * 0.75) {
    return [{ first: 0, count, pitch: Math.min(exposed, cardWidth + 5) }];
  }

  const upper = Math.ceil(count / 2);
  return [upper, count - upper].map((length, index) => ({
    first: index * upper,
    count: length,
    // 两侧各借 4 像素，只有一张时由整排居中。
    pitch:
      length === 1
        ? 0
        : Math.min(cardWidth + 5, (width + TWO_ROW_BLEED - cardWidth) / (length - 1)),
  }));
}

/** 按最挤的一排决定整组容量。尾组独立分排，first 始终指向全架陈列序号。 */
export function handRackGroups(count: number, width: number, cardWidth: number) {
  const minimum = Math.max(30, cardWidth / 2);
  const perRow = 1 + Math.floor((width + TWO_ROW_BLEED - cardWidth) / minimum);
  const capacity = 2 * perRow;
  return Array.from({ length: Math.ceil(count / capacity) }, (_, index) => {
    const start = index * capacity;
    return handRackRows(Math.min(count - start, capacity), width, cardWidth).map((row) => ({
      ...row,
      first: start + row.first,
    }));
  });
}
