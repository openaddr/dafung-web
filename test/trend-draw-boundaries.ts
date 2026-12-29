/** 按场景列出的候选，分别取每个等宽区间的左端和紧邻右端的区间内值。 */
export function trendDrawBoundaries<Name extends string>(candidates: readonly Name[]) {
  return candidates.map((name, index) => ({
    name,
    draws: [index / candidates.length, (index + 1) / candidates.length - Number.EPSILON],
  }));
}
