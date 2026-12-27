import { expect, it } from "bun:test";
import { handRackGroups } from "@app/screens/game/hand-rack-rows";

it("抬起左邻后，右邻中部至少还能连续点到 40 像素", () => {
  // 取横穿整排牌面的水平线，扣掉左边抬起的牌和右边顺叠的牌，各组逐张核对。
  for (const [width, cardWidth] of [
    [202, 58.58],
    [230.136, 66.74],
    [256, 74],
  ]) {
    for (const total of [12, 10, 8, 4]) {
      for (const row of handRackGroups(total, width, cardWidth).flat()) {
        for (let i = 1; i < row.count; i++) {
          const left = Math.max(i * row.pitch, (i - 1) * row.pitch + cardWidth);
          const right = Math.min(
            i * row.pitch + cardWidth,
            i + 1 < row.count ? (i + 1) * row.pitch : Infinity,
          );
          expect(right - left).toBeGreaterThanOrEqual(40);
        }
      }
    }
  }
});

it("借边后四张仍可直换时保持单排，再窄就分排", () => {
  // 内宽 202 加两侧余量，60 宽的牌恰好留 40 给中间两张。
  expect(handRackGroups(4, 202, 60)[0].map((row) => row.count)).toEqual([4]);
  expect(handRackGroups(4, 201.9, 60)[0].map((row) => row.count)).toEqual([2, 2]);
});

it("空架不占排，独张居中，少牌有空间时互不遮挡", () => {
  expect(handRackGroups(0, 202, 58.58)).toEqual([]);
  expect(handRackGroups(1, 202, 58.58)).toEqual([[{ first: 0, count: 1, pitch: 0 }]]);
  for (const count of [2, 3]) {
    const [row] = handRackGroups(count, 215, 63)[0];
    expect(row.pitch).toBeGreaterThanOrEqual(63);
    expect(row.pitch * (count - 1) + 63).toBeLessThanOrEqual(215);
  }
});

it("密集手牌保持四列，尾组独立分排并接续全架牌位", () => {
  for (const [width, cardWidth] of [
    [158, 40],
    [202, 49.5],
    [230.136, 56.53],
    [256, 63],
  ]) {
    const groups = handRackGroups(12, width, cardWidth);
    expect(groups.map((rows) => rows.map((row) => row.count))).toEqual([[4, 4], [4]]);
    expect(groups.flat().every((row) => row.pitch >= cardWidth)).toBe(true);
  }
  const tail = handRackGroups(13, 230, 56)[1];
  expect(tail.map(({ first, count }) => [first, count])).toEqual([
    [8, 3],
    [11, 2],
  ]);
});
