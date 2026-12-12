import type { GameEngine } from "./authority";
import { settleCityDamageMoments } from "./city-damage-moments";
import { CITY_BURN_TURNS } from "./constants";
import { setCityBurning, settleBurningDamage } from "./defense";
import { recordBurningCash } from "./match-statistics";
import { findHolding } from "./player";

/** 当前城的结算完成后，再读取后一格的归属与燃烧。 */
export function settleCityBurning(g: GameEngine): void {
  for (const { propertyId } of g.board.tiles) {
    const owner = g.findOwner(propertyId);
    if (owner === null) continue;
    const holding = findHolding(owner, propertyId);
    if (holding === null) throw new Error(`城 ${propertyId} 不在城主 ${owner.guohao} 名下`);
    const burning = holding.burning;
    if (burning === null || burning.ignitedTurn >= g.turnNumber) continue;
    const ownerSeat = g.players.indexOf(owner);
    const progress = burning.progress + 1;
    if (progress < CITY_BURN_TURNS) {
      setCityBurning(g, ownerSeat, holding, { ...burning, progress });
    } else {
      const settlement = settleBurningDamage(g, owner, propertyId, burning);
      settleCityDamageMoments(g, ownerSeat, settlement);
      recordBurningCash(g, ownerSeat, settlement);
    }
  }
}
