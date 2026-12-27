import { expect, it } from "bun:test";
import { matchWingWidths } from "@app/android-safe-area";
import {
  cashArc,
  cashRadius,
  CITY_RING_RADIUS,
  jinnangRoute,
  LINE_PAINT,
} from "@app/fx/effect-viewport";
import { loadMap } from "@dafung/core/engine/board-loader";
import { CAPITAL_FLAG_FOOT, capitalFlagBox } from "@app/components/board/CapitalFlag";
import { computeBoardLayout, fitBoardViewport } from "@app/components/board/board-viewport";
import { cityBuildingBox } from "@app/components/board/city-art";
import {
  CITY_PLAQUE,
  plaqueBottom,
  targetCornerTop,
} from "@app/components/board/city-plaque-geometry";
import { CITY_ART_BOX, TILE_SCALE } from "@app/components/board/city-scene";
import { pawnDiameter, pawnSlot } from "@app/components/board/pawn-geometry";
import guanzhong from "../../packages/core/maps/guanzhong.json";
import zhongyuan from "../../packages/core/maps/zhongyuan.json";

it("374px 净宽下，题头两个操作各留 44px，沙盘保有至少三分之一净宽", () => {
  const { rail, panel } = matchWingWidths(374);
  expect(rail).toBeGreaterThanOrEqual(74);
  const pairSpace = panel - 3 - 3 - 2 * 40;
  expect(pairSpace / 2).toBeGreaterThanOrEqual(44);
  expect(374 - rail - panel).toBeGreaterThanOrEqual(374 / 3);
});

it("贴上沿的铜钱向下拱，含外圈的整段飞行留在沙盘内", () => {
  const board = { left: 82, top: 32, right: 382, bottom: 330 };
  const { x, y, cx, cy, endX, endY } = cashArc({ x: 358, y: 50 }, board, 44);
  expect([x, y]).toEqual([358, 50]);
  expect(cy).toBeGreaterThan(y);
  expect(Math.min(x, cx, endX) - cashRadius).toBeGreaterThanOrEqual(board.left);
  expect(Math.min(y, cy, endY) - cashRadius).toBeGreaterThanOrEqual(board.top);
  expect(Math.max(x, cx, endX) + cashRadius).toBeLessThanOrEqual(board.right);
  expect(Math.max(y, cy, endY) + cashRadius).toBeLessThanOrEqual(board.bottom);
  expect(cashArc({ x: 120, y: 310 }, board, 96)).toMatchObject({ x: 120, y: 310, endY: 96 });
});

it("从咸阳指向辽东时，弧线越过沿途棋面，在角框上方收笔且不出沙盘上沿", () => {
  const { board } = loadMap(guanzhong);
  const offset = pawnSlot(0, 1);
  const radius = pawnDiameter(1) / 2;
  for (const width of [367, 496]) {
    const layout = computeBoardLayout(board, { mapId: "guanzhong", width, height: 375 });
    const line = jinnangRoute(
      layout,
      { from: { tileIndex: 1, offset }, to: { tileIndex: 5 } },
      radius,
      CITY_RING_RADIUS,
    );
    const edge = LINE_PAINT.jinnang.haloStroke / 2;
    expect(line.curve).toBeDefined();
    const { first, last } = line.curve!;
    expect(Math.min(first.y, last.y) - edge).toBeGreaterThanOrEqual(layout.fit.y);
    expect(Math.max(first.y, last.y) + edge).toBeLessThan(layout.centers[2].y + offset.y - radius);
    expect(line.to.x).toBeCloseTo(layout.centers[5].x);
    const corner =
      layout.centers[5].y + targetCornerTop(layout.projection!.plaque.scale) * TILE_SCALE;
    expect(line.to.y + edge).toBeLessThanOrEqual(corner);
    expect(line.to.y).toBeLessThan(layout.centers[5].y + offset.y - radius);
  }
});

it("矮屏同城棋面完整留在本城触区内，避开上一排和本城等级", () => {
  for (const [mapId, data] of Object.entries({ guanzhong, zhongyuan })) {
    const { board } = loadMap(data);
    for (const width of [292, 480]) {
      const { projection } = computeBoardLayout(board, { mapId, width, height: 288 });
      const halfWidth = Math.min(...projection!.targets.map((box) => box.width)) / 2;
      const halfHeight = Math.min(...projection!.targets.map((box) => box.height)) / 2;
      for (const count of [1, 3, 6, 8]) {
        const radius = pawnDiameter(count) / 2;
        for (let index = 0; index < count; index++) {
          const { x, y } = pawnSlot(index, count);
          expect(Math.abs(x) + radius).toBeLessThanOrEqual(halfWidth);
          expect(y - radius).toBeGreaterThanOrEqual(-halfHeight);
          expect(y + radius).toBeLessThan(CITY_PLAQUE.y * TILE_SCALE);
        }
      }
    }
  }
});

it("两翼扣除后，都城旗在城楼右缘，倒旗支点和整旗都在城匾上方的图稿内", () => {
  const building = cityBuildingBox({ tier: "名", ownerColorIndex: 0 });
  expect(CAPITAL_FLAG_FOOT.x).toBeGreaterThan(building.width / 4);
  expect(CAPITAL_FLAG_FOOT.y).toBeLessThan(CITY_PLAQUE.y);
  // 592×288 的可用区域减去左翼 82 与右翼 218。
  for (const [mapId, data] of Object.entries({ guanzhong, zhongyuan })) {
    const { board } = loadMap(data);
    const { centers, fit } = computeBoardLayout(board, { mapId, width: 292, height: 288 });
    for (const center of centers) {
      const flag = capitalFlagBox(center);
      expect(flag.x).toBeGreaterThan(center.x + (building.width / 4) * TILE_SCALE);
      expect(flag.x + flag.width).toBeLessThanOrEqual(
        Math.min(fit.x + fit.w, center.x + (CITY_ART_BOX.x + CITY_ART_BOX.w) * TILE_SCALE) + 1e-6,
      );
      expect(flag.y).toBeGreaterThan(Math.max(fit.y, center.y + CITY_ART_BOX.y * TILE_SCALE));
      expect(flag.y + flag.height).toBeLessThan(center.y + CITY_PLAQUE.y * TILE_SCALE);
    }
  }
});

it("两图按环序取独立的显示城心，宽窄沙盘都能看全城池图稿", () => {
  for (const [mapId, data] of Object.entries({ guanzhong, zhongyuan })) {
    const { board } = loadMap(data);
    const fixed = computeBoardLayout(board);

    for (const [width, height] of [
      [340, 320],
      [367, 375],
      [495, 390],
      [546, 430],
      [480, 288],
    ]) {
      const { fit, centers } = computeBoardLayout(board, { mapId, width, height });
      if (mapId === "zhongyuan")
        expect({ fit, centers }).toEqual({ fit: fixed.fit, centers: fixed.centers });
      for (const tile of board.tiles) expect(centers[tile.index]).not.toBe(tile.position);
      const view = fitBoardViewport(fit, width, height);
      for (const center of centers) {
        const left = view.x + (center.x + CITY_ART_BOX.x * TILE_SCALE) * view.scale;
        const upper = view.y + (center.y + CITY_ART_BOX.y * TILE_SCALE) * view.scale;
        expect(left).toBeGreaterThan(0);
        expect(upper).toBeGreaterThan(0);
        expect(left + CITY_ART_BOX.w * TILE_SCALE * view.scale).toBeLessThan(width);
        expect(upper + CITY_ART_BOX.h * TILE_SCALE * view.scale).toBeLessThan(height);
      }
    }
  }
});

it("关中在两翼之间均分五段列距与三段行距，调整显示大小不改地图城心", () => {
  const { board } = loadMap(guanzhong);
  const fixed = computeBoardLayout(board);
  for (const [width, height] of [
    [340, 320],
    [495, 390],
    [546, 430],
  ]) {
    const { fit, centers } = computeBoardLayout(board, { mapId: "guanzhong", width, height });
    const view = fitBoardViewport(fit, width, height);
    for (const [axis, extent, pixels, count] of [
      ["x", "w", width, 6],
      ["y", "h", height, 4],
    ] as const) {
      const positions = [...new Set(centers.map((center) => center[axis]))].sort((a, b) => a - b);
      expect(positions).toHaveLength(count);
      expect(fit[extent] * view.scale).toBeCloseTo(pixels);
      const step = positions[1] - positions[0];
      for (let i = 2; i < count; i++) expect(positions[i] - positions[i - 1]).toBeCloseTo(step);
      expect(Math.abs(positions[0] - fit[axis] - step / 2)).toBeLessThan(step / 4);
      expect(Math.abs(fit[axis] + fit[extent] - positions[count - 1] - step / 2)).toBeLessThan(
        step / 4,
      );
    }
    expect(fixed.centers).toEqual(board.tiles.map((tile) => tile.position));
  }
});

it("缺口换边后两图各城可独立点按，首末城和三字城名落在各自触区，驿道中点留空", () => {
  for (const [mapId, data] of Object.entries({ guanzhong, zhongyuan })) {
    const { board } = loadMap(data);
    for (const [width, height] of [
      [289.5, 288],
      [367, 375],
      [480, 288],
      [495, 390],
      [546, 320],
    ]) {
      const { centers, projection } = computeBoardLayout(board, { mapId, width, height });
      const { targets, viewport, groups, plaque } = projection!;
      expect(groups).toHaveLength(0);
      for (const [i, center] of centers.entries()) {
        const hit = targets[i];
        // 防盾确数随草选出现。即使排满三字城和大盾，整行也落在本城的触区里。
        const half = (plaque.width * plaque.scale * TILE_SCALE) / 2;
        const bottom = center.y + plaqueBottom(plaque.scale) * TILE_SCALE;
        expect(center.x - half).toBeGreaterThanOrEqual(hit.x);
        expect(center.x + half).toBeLessThanOrEqual(hit.x + hit.width);
        expect(bottom).toBeLessThanOrEqual(hit.y + hit.height + 1e-6);
        expect(hit.width * viewport.scale).toBeGreaterThanOrEqual(40);
        expect(hit.height * viewport.scale).toBeGreaterThanOrEqual(40);
        expect(hit.x * viewport.scale + viewport.x).toBeGreaterThanOrEqual(0);
        expect(hit.y * viewport.scale + viewport.y).toBeGreaterThanOrEqual(0);
        expect((hit.x + hit.width) * viewport.scale + viewport.x).toBeLessThanOrEqual(width);
        expect((hit.y + hit.height) * viewport.scale + viewport.y).toBeLessThanOrEqual(height);
        const tilesAt = (x: number, y: number) =>
          targets.flatMap((box, j) =>
            x >= box.x && x <= box.x + box.width && y >= box.y && y <= box.y + box.height
              ? [j]
              : [],
          );
        expect(tilesAt(center.x, center.y)).toEqual([i]);
        if (board.at(i).name.length === 3) {
          for (const edge of [-16, 16])
            expect(
              tilesAt(center.x + edge / viewport.scale, center.y + 12 / viewport.scale),
            ).toEqual([i]);
        }
        const next = centers[(i + 1) % centers.length];
        // 驿道中点向任一城偏 1 个屏幕像素，依然是空白。
        for (const offset of [-1, 0, 1]) {
          const dx = (Math.sign(next.x - center.x) * offset) / viewport.scale;
          const dy = (Math.sign(next.y - center.y) * offset) / viewport.scale;
          expect(tilesAt((center.x + next.x) / 2 + dx, (center.y + next.y) / 2 + dy)).toEqual([]);
        }
        for (const other of targets.slice(i + 1)) {
          expect(
            hit.x + hit.width < other.x ||
              other.x + other.width < hit.x ||
              hit.y + hit.height < other.y ||
              other.y + other.height < hit.y,
          ).toBe(true);
        }
      }
    }
  }
});

it("窄到每列不足一指时，同排城池先点整组再选，触区不互盖", () => {
  const { board } = loadMap(guanzhong);
  const { projection } = computeBoardLayout(board, { mapId: "guanzhong", width: 234, height: 288 });
  const { groups } = projection!;
  expect(groups.flatMap((group) => group.tiles).sort((a, b) => a - b)).toEqual(
    board.tiles.map((city) => city.index),
  );
  for (const group of groups) {
    expect(group.width).toBeGreaterThanOrEqual(40);
    expect(group.height).toBeGreaterThanOrEqual(40);
    expect(new Set(group.tiles.map((tile) => board.at(tile).position.y)).size).toBe(1);
  }
});
