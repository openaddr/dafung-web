import { expect, it } from "bun:test";
import { loadMap } from "@dafung/core/engine/board-loader";
import { computeBoardLayout, fitBoardViewport } from "@app/components/board/board-viewport";
import { CITY_ART_BOX, TILE_SCALE } from "@app/components/board/city-scene";
import guanzhong from "../../packages/core/maps/guanzhong.json";
import zhongyuan from "../../packages/core/maps/zhongyuan.json";

it("两图按环序取独立的显示城心，宽窄沙盘都能看全城池图稿", () => {
  for (const [mapId, data] of Object.entries({ guanzhong, zhongyuan })) {
    const { board } = loadMap(data);
    const fixed = computeBoardLayout(board);

    // 沙盘可用宽高变化，亮牌区仍在地图上方。
    for (const [width, height, top] of [
      [421, 323, 50],
      [525, 314, 49],
      [648, 378, 59],
    ]) {
      const { fit, centers } = computeBoardLayout(board, { mapId, width, height: height - top });
      if (mapId === "zhongyuan") expect({ fit, centers }).toEqual(fixed);
      for (const tile of board.tiles) expect(centers[tile.index]).not.toBe(tile.position);
      const view = fitBoardViewport(fit, width, height, top);
      for (const center of centers) {
        const left = view.x + (center.x + CITY_ART_BOX.x * TILE_SCALE) * view.scale;
        const upper = view.y + (center.y + CITY_ART_BOX.y * TILE_SCALE) * view.scale;
        expect(left).toBeGreaterThan(0);
        expect(upper).toBeGreaterThan(top);
        expect(left + CITY_ART_BOX.w * TILE_SCALE * view.scale).toBeLessThan(width);
        expect(upper + CITY_ART_BOX.h * TILE_SCALE * view.scale).toBeLessThan(height);
      }
    }
  }
});

it("关中图在原取景边距内均分余量，城距随沙盘变化，地图坐标和图稿比例不变", () => {
  const { board } = loadMap(guanzhong);
  const fixed = computeBoardLayout(board);
  for (const [width, height] of [
    [421, 273],
    [560, 286],
  ]) {
    const original = fitBoardViewport(fixed.fit, width, height);
    const { fit, centers } = computeBoardLayout(board, { mapId: "guanzhong", width, height });
    const view = fitBoardViewport(fit, width, height);
    expect(view.scale).toBeCloseTo(original.scale);
    // 小横屏有纵向余量，标准横屏有横向余量。首末两侧仍保留原图稿和取景留边。
    for (const [axis, extent, pixels, count] of [
      ["x", "w", width, 6],
      ["y", "h", height, 4],
    ] as const) {
      const before = fixed.centers.map((center) => center[axis]);
      const positions = [...new Set(centers.map((center) => center[axis]))].sort((a, b) => a - b);
      expect(positions).toHaveLength(count);
      expect(fit[extent] * view.scale).toBeCloseTo(pixels);
      expect(positions[0] - fit[axis]).toBeCloseTo(Math.min(...before) - fixed.fit[axis]);
      expect(fit[axis] + fit[extent] - positions[count - 1]).toBeCloseTo(
        fixed.fit[axis] + fixed.fit[extent] - Math.max(...before),
      );
      for (let i = 2; i < count; i++)
        expect(positions[i] - positions[i - 1]).toBeCloseTo(positions[1] - positions[0]);
    }
    expect(fixed.centers).toEqual(board.tiles.map((tile) => tile.position));
  }
});
