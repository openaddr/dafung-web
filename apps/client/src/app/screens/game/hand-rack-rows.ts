// 木边内两侧各借 4 像素。牌架只量实际牌宽，分排不受草选和牌文影响。
const RACK_BLEED = 8;
const MIN_TOUCH = 40;
const MAX_COLUMNS = 4;

/** first 是全架陈列序号，pitch 是同排相邻左沿的布局像素差。 */
export function handRackGroups(count: number, width: number, cardWidth: number) {
  const span = width + RACK_BLEED - cardWidth;
  // 左邻抬起盖住一侧，右边的下一张仍压着另一侧。中间可点宽度为 2 × pitch − 牌宽。
  const minPitch = (cardWidth + MIN_TOUCH) / 2;
  const columns = Math.min(MAX_COLUMNS, 1 + Math.floor(span / minPitch));
  const capacity = columns * 2;
  const row = (first: number, count: number) => ({
    first,
    count,
    pitch: count === 1 ? 0 : Math.min(cardWidth + 5, span / (count - 1)),
  });
  return Array.from({ length: Math.ceil(count / capacity) }, (_, index) => {
    const first = index * capacity;
    const length = Math.min(count - first, capacity);
    if (length <= columns) return [row(first, length)];
    const upper = Math.ceil(length / 2);
    return [row(first, upper), row(first + upper, length - upper)];
  });
}
