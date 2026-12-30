import { expect, it } from "bun:test";
import { loadMap } from "@dafung/core/engine/board-loader";
import { computeBoardLayout } from "@app/components/board/board-viewport";
import { citySceneOf, TILE_SCALE } from "@app/components/board/city-scene";
import { plaqueBottom } from "@app/components/board/city-plaque-geometry";
import { projectRangeRejection } from "@app/fx/city-range-rejection";
import guanzhong from "../packages/core/maps/guanzhong.json";
import zhongyuan from "../packages/core/maps/zhongyuan.json";

function scene(mapId: "guanzhong" | "zhongyuan", width: number, height: number) {
  const { board, catalog } = loadMap(mapId === "guanzhong" ? guanzhong : zhongyuan);
  const layout = computeBoardLayout(board, { mapId, width, height });
  const cities = board.tiles.map((tile) =>
    citySceneOf({
      tile,
      property: catalog.get(tile.propertyId)!,
      owner: { guohao: "吴", colorIndex: 2, level: 1, defense: 12, burning: null },
      capital: null,
    }),
  );
  return { layout, cities };
}

it("关中图从咸阳逆行，转过凉州后在街亭与剑阁之间截住，外圈仍落在点按的江州", () => {
  const { layout, cities } = scene("guanzhong", 495, 390);
  const { roads, target } = projectRangeRejection(
    layout,
    { tiles: [1, 0, 23, 22, 21, 20], range: 2 },
    cities,
  );
  expect(roads).toHaveLength(3);
  expect(roads[0].from.y).toBe(layout.centers[1].y);
  expect(roads[0].to.x).toBeLessThan(roads[0].from.x);
  expect(roads[1].from.x).toBe(layout.centers[0].x);
  expect(roads[2].to).toEqual({ x: layout.centers[23].x, y: 0 });
  expect(target).toEqual(layout.centers[20]);
});

it("中原争霸斜向截在孟津与洛阳之间，顶边点按的读数改放在下方，窄屏仍看得全", () => {
  const { layout, cities } = scene("zhongyuan", 292, 288);
  const { roads, hint, target } = projectRangeRejection(
    layout,
    { tiles: [5, 6, 7, 0], range: 2 },
    cities,
  );
  expect(roads[2].to).toEqual({ x: -210, y: -470 });
  expect(hint.y).toBeGreaterThan(target.y);
  expect(hint.y + hint.height).toBeLessThanOrEqual(layout.fit.y + layout.fit.h);
});

it("从函谷关点合肥，越界提示让开上一排可攻击的许昌防盾读数", () => {
  const { layout, cities } = scene("guanzhong", 495, 390);
  cities[7].state.defenseReadout = "preview";
  const { hint } = projectRangeRejection(
    layout,
    { tiles: [9, 10, 11, 12, 13, 14], range: 3 },
    cities,
  );
  const bottom = layout.centers[7].y + plaqueBottom(layout.projection!.plaque.scale) * TILE_SCALE;
  expect(hint.y).toBeGreaterThanOrEqual(bottom);
});
