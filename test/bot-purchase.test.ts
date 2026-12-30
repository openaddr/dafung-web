import { expect, it } from "bun:test";
import { botAct } from "@dafung/core/engine/bot";
import { armFirstTrend, armPhase, giveTreasure, setCash } from "@dafung/core/engine/planter";
import { grantIncomeCity, landActiveAt, unownedRouteTo } from "./city-route";
import { finishSetup, makeEngine } from "./guanzhong-opening";
import { takeTreasures } from "./treasure-deck";

function offer(buyerCash: number, rivalCash: number) {
  const game = finishSetup(makeEngine(1, undefined, { targetNetWorth: 15_000 }));
  const rival = game.roundAnchor;
  armPhase(game, { activeIndex: 1 - rival });
  setCash(game, game.activeIndex, buyerCash);
  setCash(game, rival, rivalCash);
  const [city] = unownedRouteTo(game, 1, "郡");
  landActiveAt(game, city.index);
  return { game, city, buyer: game.activePlayer, rival };
}

it("同一郡城早期可购，领跑者靠守城与回都即将达标时留银", () => {
  const early = offer(3_500, 3_500);
  const late = offer(10_467, 11_989);
  grantIncomeCity(late.game, late.rival, "县", 4);

  botAct(early.game);
  botAct(late.game);

  expect(early.game.findOwner(early.city.propertyId)).toBe(early.buyer);
  expect(late.game.findOwner(late.city.propertyId)).toBeNull();
  expect(late.buyer.cash).toBe(10_467);
});

it("末席本轮守城即可达标时不取，尚需经营时计入开疆拓土和当轮守城实收", () => {
  const close = offer(14_925, 3_500);
  grantIncomeCity(close.game, close.game.activeIndex, "县");
  const expanding = offer(2_900, 3_500);
  armPhase(expanding.game, { round: 8 });
  armFirstTrend(expanding.game, "开疆拓土");

  botAct(close.game);
  botAct(expanding.game);

  expect(close.game.winner).toBe(close.buyer);
  expect(close.buyer.cash).toBe(15_000);
  expect(expanding.game.findOwner(expanding.city.propertyId)).toBe(expanding.buyer);
  expect(expanding.buyer.cash).toBe(1_215);
});

it("一级守城不足回本时，公道买卖或有时间再次到达都能增加升级机会", () => {
  const stocked = offer(5_000, 12_700);
  const empty = offer(5_000, 12_700);
  const longer = offer(5_000, 12_300);
  giveTreasure(stocked.game, stocked.game.activeIndex, takeTreasures(stocked.game, "胡饼"));

  botAct(stocked.game);
  botAct(empty.game);
  botAct(longer.game);

  expect(stocked.game.findOwner(stocked.city.propertyId)).toBe(stocked.buyer);
  expect(empty.game.findOwner(empty.city.propertyId)).toBeNull();
  expect(longer.game.findOwner(longer.city.propertyId)).toBe(longer.buyer);
});
