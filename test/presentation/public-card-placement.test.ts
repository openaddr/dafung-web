import { expect, it } from "bun:test";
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

it("洛阳出手、宛城为无主火源时，首张即为全链让出魏棋和火源，避开右侧触区", () => {
  const occupied = [
    { left: 320, top: 63, width: 40, height: 40 },
    { left: 320, top: 310, width: 40, height: 40 },
  ];
  const stack = { width: publicCardStack(table, 1).width * 54, height: 84 };
  const spot = publicCardPlacement(table, stack, { bounds, cities, occupied });
  expect(spot).toMatchObject({ edge: "top" });
  expect(spot!.left).toBeGreaterThanOrEqual(0);
  expect(spot!.left + stack.width).toBeLessThan(183);
  for (const count of [2, 3, 6]) {
    const width = publicCardStack(table, count).width * 54;
    expect(publicCardPlacement(table, { ...stack, width }, { bounds, cities, occupied })).toEqual(
      spot,
    );
  }

  // 再开放一个必须点按的入口。两沿都挤时整叠转到右栏。
  occupied.push({ left: 60, top: 103, width: 40, height: 40 });
  expect(publicCardPlacement(table, stack, { bounds, cities, occupied })).toBeNull();
});

it("640 横屏上沿有跨城投石指向，下沿被棋子占住时整链让到右翼", () => {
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
  expect(publicCardPlacement(shot, stack, board)).toBeNull();
  expect(publicCardPlacement(shot, stack, { ...board, occupied: [] })?.edge).toBe("bottom");
  board.cities.set(5, { left: 364, top: 244, width: 50, height: 68 });
  expect(publicCardPlacement(shot, stack, board)?.edge).toBe("top");
});

it("上下沿仅剩非目标城匾时，原牌就留在右翼，不能等识破入叠再让位", () => {
  const crowded = new Map(cities);
  crowded.set(1, { left: 72, top: 56, width: 55, height: 57 });
  crowded.set(2, { left: 312, top: 56, width: 55, height: 57 });
  crowded.set(3, { left: 312, top: 311, width: 55, height: 57 });
  const stack = { width: publicCardStack(table, 1).width * 54, height: 84 };
  expect(publicCardPlacement(table, stack, { bounds, cities: crowded, occupied: [] })).toBeNull();
});
