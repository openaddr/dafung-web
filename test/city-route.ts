import type { GameEngine } from "@dafung/core/engine/authority";
import type { TileDef } from "@dafung/core/engine/board";
import { createDice } from "@dafung/core/engine/dice";
import type { CityTier } from "@dafung/core/engine/economy";
import { armPhase, grantProperty, placePlayer } from "@dafung/core/engine/planter";

/** 跳过行军，只结算落格。事件批由调用方控制。 */
export function landActiveAt(engine: GameEngine, tileIndex: number) {
  placePlayer(engine, engine.activeIndex, tileIndex);
  armPhase(engine, { turnPhase: "Land" });
  engine.resolveLanding();
}

/** 用独立骰源预读普通行军骰，不推进对局的随机序列。 */
export function peekMarchDie(engine: GameEngine) {
  return createDice(engine.dice.getRngState()).roll().die;
}

/** 预留一条不经过己方都城、按下一次骰面落在无主城的路线。 */
export function placeForUnownedLanding(engine: GameEngine, extraSteps = 0) {
  const { board, activePlayer, activeIndex } = engine;
  const die = peekMarchDie(engine);
  const steps = die + extraSteps;
  const start = board.tiles.find(({ index }) => {
    const path = board.computePath(index, steps, activePlayer.capitalIndex);
    return !path.passedCapital && engine.findOwner(board.at(path.landIndex).propertyId) === null;
  });
  if (!start) throw new Error(`找不到行军 ${steps} 步落在无主城的起点`);
  placePlayer(engine, activeIndex, start.index);
  return { from: start.index, die, steps };
}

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
