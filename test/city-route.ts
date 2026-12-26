import type { GameEngine } from "@dafung/core/engine/authority";
import type { TileDef } from "@dafung/core/engine/board";
import type { CityTier } from "@dafung/core/engine/economy";
import { grantProperty } from "@dafung/core/engine/planter";

/** 选都后从地图环序找连续无主城（含起点），在掷骰前确定沿途归属和预期落点。 */
export function unownedRoute(
  engine: GameEngine,
  length: number,
  accept: (route: TileDef[]) => boolean = () => true,
): TileDef[] {
  const { tiles } = engine.board;
  const ring = tiles.concat(tiles);
  for (const { index } of tiles) {
    const route = ring.slice(index, index + length);
    if (route.every(({ propertyId }) => engine.findOwner(propertyId) === null) && accept(route)) {
      return route;
    }
  }
  throw new Error(`当前棋盘找不到符合条件的连续 ${length} 座无主城`);
}

export function freeProperty(engine: GameEngine) {
  const [tile] = unownedRoute(engine, 1);
  return { tile, def: engine.catalog.get(tile.propertyId)! };
}

/** 按落点的城池档位选路，单城时直接取该档无主城。 */
export function unownedRouteTo(engine: GameEngine, length: number, tier: CityTier) {
  return unownedRoute(
    engine,
    length,
    (route) => engine.catalog.get(route[length - 1].propertyId)!.tier === tier,
  );
}

export function grantIncomeCity(engine: GameEngine, seat: number, tier: "县" | "郡", level = 1) {
  const [city] = unownedRouteTo(engine, 1, tier);
  grantProperty(engine, seat, city.propertyId, level);
  return city;
}
