import type { GameEngine } from "./authority";
import { bankruptcySaleOptions } from "./bankruptcy";
import { incomePerLap, lapsToTarget } from "./bot-city-outlook";
import type { Player } from "./model";
import { skillIncome } from "./held-skills";
import { guidePriceOf, premiumPriceOf } from "./treasures";
import { quoteTreasureTrade, tradeCityOf, type TreasureOwnerAction } from "./treasure-trade";

/** 留一件可以按指导价变卖，还能等下一次到访。名下各城的平均加价由在手珍宝分摊。 */
function inventoryValue(engine: GameEngine, player: Player, guide: number, count: number) {
  const markup = player.properties.reduce(
    (sum, { propertyId, level }) =>
      sum + premiumPriceOf(guide, tradeCityOf(engine, propertyId), level) - guide,
    0,
  );
  return guide + markup / player.properties.length / count;
}

export function botTreasureSale(engine: GameEngine): TreasureOwnerAction {
  const { quote, owner, ownerIdx, def, holding } = quoteTreasureTrade(engine);
  const buyer = engine.activePlayer;
  const weight = engine.alivePlayers().every((p) => p.cash <= buyer.cash) ? 1 : 0.5;
  const laps = Math.min(1, lapsToTarget(engine));
  const funds = bankruptcySaleOptions(engine).reduce((sum, asset) => sum + asset.price, buyer.cash);
  const sellerBonus = skillIncome(engine, ownerIdx, "yuli", engine.activeIndex);
  const buyerBonus = skillIncome(engine, engine.activeIndex, "delongwangshu");
  const growth = quote.fairUpgradesCity
    ? incomePerLap(engine, ownerIdx, def.id, holding.level + 1) -
      incomePerLap(engine, ownerIdx, def.id, holding.level)
    : 0;
  // 每张未知锦囊按一件一级珍宝估值，不看将要摸出的牌面。
  const cards = quote.fairDrawCount === null ? 0 : quote.fairDrawCount * guidePriceOf(1);
  let best: TreasureOwnerAction = { type: "skip" };
  let bestValue = 0;
  let reaches = owner.cash >= engine.targetNetWorth;
  for (const { id, guidePrice, premiumPrice } of quote.candidates) {
    const kept = inventoryValue(engine, owner, guidePrice, owner.treasures.length);
    const given = inventoryValue(engine, buyer, guidePrice, buyer.treasures.length + 1);
    for (const type of quote.modes) {
      if (type === "skip") continue;
      const price = type === "fair" ? guidePrice : premiumPrice;
      // 能清偿按付清估算，不能清偿只扫余银。公道升级保留，交割、技能和补牌不发生。
      const settled = price <= funds;
      const revenue = settled ? price + sellerBonus : buyer.cash;
      const visitorLoss = settled ? price - buyerBonus : buyer.cash;
      const atTarget = owner.cash + revenue >= engine.targetNetWorth;
      const fairValue = type === "fair" ? growth + (settled ? cards : 0) : 0;
      const future = fairValue - kept - (settled ? weight * given : 0);
      const value = revenue + weight * visitorLoss + (atTarget ? 0 : future * laps);
      if (atTarget !== reaches ? atTarget : value > bestValue) {
        reaches = atTarget;
        bestValue = value;
        best = { type, treasureId: id };
      }
    }
  }
  return best;
}
