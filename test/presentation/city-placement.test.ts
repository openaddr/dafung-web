import { expect, it } from "bun:test";
import { boardClearance } from "@app/components/board/board-occupancy";
import { cityPlacement } from "@app/fx/city-placement";

const receipt = { width: 172, height: 40 };
const delta = { width: 36, height: 16 };

it("晋阳退印与交接共用一整行，中心仍对准实扣，不能移到幽州屋面", () => {
  const jinyang = { left: 70, top: 45, width: 60, height: 68 };
  const youzhou = { left: 136, top: 45, width: 60, height: 68 };
  const board = {
    bounds: { left: 0, top: 0, width: 300, height: 210 },
    cities: new Map([
      [2, jinyang],
      [3, youzhou],
    ]),
    occupied: [],
  };
  const hit = cityPlacement(board, [{ tile: 2, delta }], receipt).deltas.get(2)!;
  const mark = { tile: 2, delta: { width: 59, height: 20 }, anchor: hit };
  const row = cityPlacement(board, [mark], receipt).deltas.get(2)!;
  expect(row.left + row.width / 2).toBe(hit.left + hit.width / 2);
  expect(row.top + row.height / 2).toBe(hit.top + hit.height / 2);
  expect(boardClearance(row, [youzhou])).toBeGreaterThan(0);
});

it("成都保旗的长金额先在旗顶居中，拥挤时改用原城匾，空位恢复后仍只有一处结果", () => {
  const chengdu = { left: 16, top: 292, width: 70, height: 85 };
  const jiange = { ...chengdu, top: 199 };
  const jiangzhou = { ...chengdu, left: 95 };
  const flag = { left: 68, top: 302, width: 20, height: 39 };
  const board = {
    bounds: { left: 0, top: 0, width: 495, height: 390 },
    cities: new Map([
      [21, chengdu],
      [22, jiange],
      [20, jiangzhou],
    ]),
    occupied: [flag],
  };
  const hit = cityPlacement(board, [{ tile: 21, delta: { width: 24, height: 15.7 } }], receipt);
  const mark = { tile: 21, delta: { width: 76, height: 15.55 }, anchor: hit.deltas.get(21)! };
  const row = cityPlacement(board, [mark], receipt).deltas.get(21)!;
  expect(row.left + row.width / 2).toBe(51);
  expect(row.top + row.height).toBeLessThan(flag.top);
  expect(boardClearance(row, [flag, jiange, jiangzhou])).toBeGreaterThanOrEqual(1);
  board.occupied.push({ left: 0, top: 284, width: 95, height: 50 });
  const crowded = cityPlacement(board, [mark], receipt);
  expect(crowded.deltas.get(21)).toBeNull();
  expect(crowded.receipt).toBeNull();
  board.occupied.pop();
  expect(cityPlacement(board, [mark], receipt).deltas).toEqual(new Map([[21, row]]));
});

it("成都保旗扣款与旗顶相撞时，整行可向左让开旗，仍对着成都", () => {
  const chengdu = { left: 16, top: 269, width: 66, height: 80 };
  const jiange = { ...chengdu, top: 183 };
  const jiangzhou = { ...chengdu, left: 90 };
  const flag = { left: 65, top: 278, width: 19, height: 37 };
  const board = {
    bounds: { left: 0, top: 0, width: 469, height: 360 },
    cities: new Map([
      [21, chengdu],
      [22, jiange],
      [20, jiangzhou],
    ]),
    occupied: [flag],
  };
  const hit = cityPlacement(board, [{ tile: 21, delta: { width: 22, height: 15 } }], receipt);
  const mark = { tile: 21, delta: { width: 57, height: 15 }, anchor: hit.deltas.get(21)! };
  const row = cityPlacement(board, [mark], receipt).deltas.get(21)!;
  expect(row).toBeDefined();
  expect(row.left + row.width).toBeGreaterThanOrEqual(49);
  expect(row.left + row.width).toBeLessThan(flag.left);
  expect(row.top + row.height).toBeLessThan(309);
  expect(boardClearance(row, [flag, jiange, jiangzhou])).toBeGreaterThanOrEqual(1);
});

it("火烧转过街角时，实扣有空间就放在对应城楼上方，让出三处火焰", () => {
  const bounds = { left: 0, top: 52, width: 560, height: 338 };
  const cities = new Map([
    [14, { left: 130, top: 100, width: 60, height: 60 }],
    [15, { left: 208, top: 100, width: 60, height: 60 }],
    [16, { left: 208, top: 190, width: 60, height: 60 }],
  ]);
  const marks = [...cities.keys()].map((tile) => ({ tile, delta }));
  const { deltas } = cityPlacement({ bounds, cities, occupied: [] }, marks, receipt, 14);
  for (const [tile, city] of cities) {
    const spot = deltas.get(tile)!;
    expect(spot.top + spot.height).toBeLessThan(city.top);
    expect(spot.left + spot.width / 2).toBe(city.left + city.width / 2);
  }
});

it("洛阳有棋时布防增量让开函谷关城楼，四角都有城时回执移到右栏", () => {
  const tile = (left: number, top: number) => ({ left, top, width: 66, height: 68 });
  const neighbors = [
    tile(84, 80),
    tile(224, 80),
    tile(0, 20),
    tile(242, 20),
    tile(0, 168),
    tile(242, 168),
  ];
  const pawn = { left: 165, top: 65, width: 44, height: 48 };
  const board = {
    bounds: { left: 0, top: 0, width: 308, height: 236 },
    cities: new Map([tile(154, 80), ...neighbors].map((city, i) => [i, city])),
    occupied: [pawn],
  };
  const placement = cityPlacement(board, [{ tile: 0, delta }], receipt);
  expect(boardClearance(placement.deltas.get(0)!, [...neighbors, pawn])).toBeGreaterThan(0);
  expect(placement.receipt).toBeNull();
});
