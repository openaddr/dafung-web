import { expect, it } from "bun:test";
import { boardClearance } from "@app/components/board/board-occupancy";
import type { JinnangPublicCards } from "@app/fx/public-cards";
import { publicCardPlacement, publicCardStack } from "@app/screens/game/public-card-placement";

// 中原争霸 667×375 横屏。原片 (198,129) 位于洛阳，宛城在下沿。
const bounds = { left: 0, top: 52, width: 421, height: 323 };
const cities = new Map([
  [0, { left: 183, top: 112, width: 55, height: 57 }],
  [4, { left: 183, top: 311, width: 55, height: 57 }],
  [5, { left: 123, top: 295, width: 55, height: 57 }],
  [6, { left: 90, top: 225, width: 55, height: 57 }],
]);
const table: JinnangPublicCards = {
  kind: "jinnang",
  root: { seat: 0, cardId: "火烧连营" },
  sourceTileIndex: 0,
  rootSeq: 1,
  responses: [],
  stage: "waiting",
  negatesRoot: false,
  targets: {
    kind: "city",
    ids: [5, 6],
    fireWall: { sourceTileIndex: 4, ownerSeats: [1, 2], ownTiles: [] },
  },
};

it("交涉卡按交易城定边，宝匣换成收付明细仍贴边居中，小沙盘内等比收窄", () => {
  const trade = { kind: "trade", tileIndex: 0 } as const;
  const board = { bounds, cities, occupied: [...cities.values()] };
  const receipt = { width: 210, height: 96 };
  const waiting = publicCardPlacement(trade, { width: 120, height: 48 }, board);
  const paid = publicCardPlacement(trade, receipt, board);
  expect(waiting).toEqual({ edge: "bottom", left: 150.5, top: 271, scale: 1 });
  expect(paid).toEqual({ edge: "bottom", left: 105.5, top: 223, scale: 1 });
  expect(publicCardPlacement({ ...trade, tileIndex: 4 }, receipt, board)).toEqual({
    edge: "top",
    left: 105.5,
    top: 4,
    scale: 1,
  });

  const small = {
    bounds: { left: 74, top: 20, width: 126, height: 171 },
    cities: new Map([[0, { left: 100, top: 85, width: 40, height: 41 }]]),
    occupied: [],
  };
  expect(publicCardPlacement(trade, receipt, small)).toEqual({
    edge: "top",
    left: 0,
    top: 4,
    scale: 0.6,
  });
});

it("洛阳出手、宛城为无主火源时，首张即为全链让出魏棋和火源，避开右侧触区", () => {
  const occupied = [
    { left: 320, top: 63, width: 40, height: 40 },
    { left: 320, top: 310, width: 40, height: 40 },
  ];
  const stack = { width: publicCardStack(table, 1).width * 54, height: 84 };
  const spot = publicCardPlacement(table, stack, { bounds, cities, occupied });
  expect(spot).toMatchObject({ edge: "top" });
  expect(spot.left).toBeGreaterThanOrEqual(0);
  expect(spot.left + stack.width).toBeLessThan(183);
  for (const count of [2, 3, 6]) {
    const width = publicCardStack(table, count).width * 54;
    expect(publicCardPlacement(table, { ...stack, width }, { bounds, cities, occupied })).toEqual(
      spot,
    );
  }
});

it("新窗先借整链留白放上一计，连续反识破填满牌叠后旧印仍避让火源与受击城", () => {
  const reserved = publicCardStack(table, 1).width;
  expect(publicCardStack(table, 1, true).width).toBe(reserved);
  const size = { width: publicCardStack(table, 6, true).width * 54, height: 106 };
  const spot = publicCardPlacement(table, size, { bounds, cities, occupied: [] });
  const rect = {
    left: spot.left,
    top: bounds.top + spot.top,
    width: size.width * spot.scale,
    height: size.height * spot.scale,
  };
  expect(rect.width).toBeGreaterThanOrEqual((reserved + 1) * 54 * spot.scale);
  expect(boardClearance(rect, [...cities.values()])).toBeGreaterThanOrEqual(0);
});

it("640 横屏上沿有跨城投石指向，下沿被棋子占住时整链移入盘内", () => {
  const shot: JinnangPublicCards = {
    ...table,
    root: { seat: 0, cardId: "投石" },
    targets: { kind: "city", ids: [5] },
  };
  const board = {
    bounds: { left: 82, top: 0, width: 340, height: 320 },
    cities: new Map([
      [0, { left: 90, top: 8, width: 50, height: 68 }],
      [5, { left: 364, top: 8, width: 50, height: 68 }],
    ]),
    occupied: [{ left: 232, top: 248, width: 40, height: 40 }],
  };
  const stack = { width: publicCardStack(shot, 1).width * 54, height: 84 };
  const middle = publicCardPlacement(shot, stack, board);
  expect(middle).toMatchObject({ edge: "inside", scale: 1 });
  expect(middle.top).toBeGreaterThan(76);
  expect(middle.top + stack.height).toBeLessThan(248);
  expect(publicCardPlacement(shot, stack, { ...board, occupied: [] }).edge).toBe("bottom");
  board.cities.set(5, { left: 364, top: 244, width: 50, height: 68 });
  expect(publicCardPlacement(shot, stack, board).edge).toBe("top");
});

it("沙盘比整链窄时缩放全链，拥挤时优先让出目标与触区", () => {
  const crowded = new Map(cities);
  const small = { ...bounds, width: 260 };
  const button = { left: 0, top: 60, width: 40, height: 40 };
  for (let top = bounds.top; top < bounds.top + bounds.height; top += 30)
    crowded.set(top, { left: 0, top, width: 260, height: 60 });
  const stack = { width: 300, height: 60 };
  const spot = publicCardPlacement(table, stack, {
    bounds: small,
    cities: crowded,
    occupied: [button],
  });
  const rect = {
    left: spot.left,
    top: spot.top + small.top,
    width: stack.width * spot.scale,
    height: stack.height * spot.scale,
  };
  expect(rect.left).toBeGreaterThanOrEqual(0);
  expect(rect.left + rect.width).toBeLessThanOrEqual(small.width);
  expect(rect.top).toBeGreaterThanOrEqual(small.top);
  expect(rect.top + rect.height).toBeLessThanOrEqual(small.top + small.height);
  expect(boardClearance(rect, [...cities.values(), button])).toBeGreaterThanOrEqual(0);
});
