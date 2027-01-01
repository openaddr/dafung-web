import { expect, it } from "bun:test";
import type { JinnangPublicCards } from "@app/fx/public-cards";
import {
  cardAnchor,
  publicCardPlacement as place,
  publicCardStack,
} from "@app/screens/game/public-card-placement";

// 中原争霸 667×375 横屏。原片 (198,129) 位于洛阳，宛城在下沿。
const bounds = { left: 0, top: 52, width: 421, height: 323 };
const cities = new Map([
  [0, { left: 183, top: 112, width: 55, height: 57 }],
  [4, { left: 183, top: 311, width: 55, height: 57 }],
  [5, { left: 123, top: 295, width: 55, height: 57 }],
  [6, { left: 90, top: 225, width: 55, height: 57 }],
]);
function publicCardPlacement(
  table: Parameters<typeof cardAnchor>[0],
  size: Parameters<typeof place>[0],
  board: { bounds: typeof bounds; cities: typeof cities },
) {
  return place(size, board.bounds, board.cities.get(cardAnchor(table))!);
}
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
  const board = { bounds, cities };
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
  };
  expect(publicCardPlacement(trade, receipt, small)).toEqual({
    edge: "top",
    left: 0,
    top: 4,
    scale: 0.6,
  });
});

it("连营按火源定边，识破叠满仍然居中", () => {
  const board = { bounds, cities };
  for (const count of [1, 2, 6]) {
    const width = publicCardStack(count).width * 54;
    const spot = publicCardPlacement(table, { width, height: 84 }, board);
    expect(spot).toEqual({ edge: "top", left: (421 - width) / 2, top: 4, scale: 1 });
  }
});

it("技能与锦囊优先让出目标城，无单一目标时按出手城定边，拦检和寻宝让出事件城", () => {
  const board = { bounds, cities };
  const size = { width: 180, height: 76 };
  const skill = {
    kind: "skill",
    root: { seat: 0, skillId: "fire" },
    stage: "played",
    sourceTileIndex: 0,
  } as const;
  const top = { edge: "top", left: 120.5, top: 4, scale: 1 } as const;
  const bottom = { ...top, edge: "bottom", top: 243 } as const;
  expect(
    publicCardPlacement({ ...skill, targets: { kind: "city", ids: [4] } }, size, board),
  ).toEqual(top);
  expect(
    publicCardPlacement(
      { ...table, targets: { kind: "seat", ids: [1], tileIndices: [4] } },
      size,
      board,
    ),
  ).toEqual(top);
  expect(
    publicCardPlacement(
      { ...table, targets: { kind: "seat", ids: [1, 2], tileIndices: [4, 5] } },
      size,
      board,
    ),
  ).toEqual(bottom);
  expect(publicCardPlacement({ kind: "treasure", tileIndex: 0 }, size, board)).toEqual(bottom);
  expect(
    publicCardPlacement(
      { kind: "inspection", stage: "waiting", response: null, sourceTileIndex: 0, tileIndex: 4 },
      size,
      board,
    ),
  ).toEqual(top);
});
