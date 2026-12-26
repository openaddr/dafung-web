import { expect, it } from "bun:test";
import { boardClearance } from "@app/components/board/board-occupancy";
import { cityPlacement } from "@app/fx/city-placement";

// 844×390 横屏的局部投影。目标城在最右一列，上方和左侧各有一座邻城。
const bounds = { left: 0, top: 52, width: 560, height: 338 };
const cities = new Map([
  [4, { left: 479, top: 115, width: 66, height: 68 }],
  [5, { left: 479, top: 180, width: 66, height: 68 }],
  [24, { left: 402, top: 180, width: 66, height: 68 }],
]);
const receipt = { width: 172, height: 40 };
const delta = { width: 36, height: 16 };
// 取景缩放后会有亚像素。不能因为浮点误差把恰好留边的特写送回右栏。
const target = { tile: 5, delta, closeup: { width: 166.1, height: 22.2 } };

it("火烧转过街角时，实扣有空间就放在对应城楼上方，让出三处火焰", () => {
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

it("投石目标城的特写贴城朝内放，避开左邻城读数。左邻城也受击时原城保留实扣，对照交给右栏", () => {
  const board = {
    bounds,
    cities,
    occupied: [
      { left: 386, top: 56, width: 168, height: 92 }, // 公开牌
      { left: 476, top: 250, width: 40, height: 40 }, // 圆棋入口
    ],
  };
  const { closeup } = cityPlacement(board, [target], receipt);
  expect(closeup).not.toBeNull();
  expect(closeup!.left + closeup!.width).toBeLessThan(479);
  expect(closeup!.top + closeup!.height).toBeLessThan(214);

  // 左边再出现一枚棋子时，切换紧凑特写仍能在目标城旁读到原值与新等级。
  board.occupied.push({ left: 324, top: 182, width: 28, height: 28 });
  const compact = { width: 124, height: 18 };
  const tight = cityPlacement(board, [{ ...target, compact }], receipt);
  expect(tight.closeup?.width).toBe(compact.width);
  expect(tight.closeup!.left).toBeGreaterThan(352);

  const group = cityPlacement(
    board,
    [
      { ...target, compact },
      { tile: 24, delta },
    ],
    receipt,
  );
  expect(group.closeup).toBeNull();
  expect(group.receipt).toBeNull();
  expect(group.deltas.size).toBe(2);
});
