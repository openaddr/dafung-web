import { expect, it } from "bun:test";
import { handRackGroups, handRackRows } from "@app/screens/game/hand-rack-rows";

it("单排至少露出 40 像素且不小于四分之三牌宽，任一不足即均分两排", () => {
  expect(handRackRows(5, 212, 52)).toEqual([{ first: 0, count: 5, pitch: 40 }]);
  expect(handRackRows(5, 211.9, 52).map((row) => row.count)).toEqual([3, 2]);
  expect(handRackRows(5, 256, 64)).toEqual([{ first: 0, count: 5, pitch: 48 }]);
  expect(handRackRows(5, 255.9, 64).map((row) => row.count)).toEqual([3, 2]);
});

it("有足够横向空间时两三张锦囊均露出完整牌名", () => {
  for (const count of [2, 3]) {
    const [row] = handRackRows(count, 215, 63);
    expect(row.pitch).toBeGreaterThanOrEqual(63);
    expect(row.pitch * (count - 1) + 63).toBeLessThanOrEqual(215);
  }
});

it("空架不占排，独张独占一排，窄栏十一张在第七张处接排", () => {
  expect(handRackRows(0, 202, 58.58)).toEqual([]);
  expect(handRackRows(1, 202, 58.58)).toEqual([{ first: 0, count: 1, pitch: 0 }]);
  const groups = handRackGroups(11, 202, 58.58);
  expect(groups).toHaveLength(1);
  const [rows] = groups;
  expect(rows.map(({ first, count }) => [first, count])).toEqual([
    [0, 6],
    [6, 5],
  ]);
  expect(rows[0].pitch).toBeCloseTo(30.3, 1);
});

it("按半张和 30 像素两项上限翻组，整组连续，尾组从自己的第一张均分", () => {
  const layout = (count: number, width: number, cardWidth: number) =>
    handRackGroups(count, width, cardWidth).map((rows) => rows.map((row) => row.count));
  expect(layout(13, 200, 58)).toEqual([[6, 6], [1]]);
  expect(layout(13, 199.9, 58)).toEqual([[5, 5], [3]]);
  expect(layout(17, 237, 70)).toEqual([
    [6, 6],
    [3, 2],
  ]);
  expect(layout(13, 236.9, 70)).toEqual([[5, 5], [3]]);
});
