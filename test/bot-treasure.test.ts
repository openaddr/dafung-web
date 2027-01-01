import { expect, it } from "bun:test";
import { botAct } from "@dafung/core/engine/bot";
import {
  armFirstTrend,
  armHeldSkill,
  armPhase,
  armVisitor,
  giveTreasure,
  grantProperty,
  setCash,
} from "@dafung/core/engine/planter";
import { grantIncomeCity, unownedRouteTo } from "./city-route";
import { finishSetup, makeEngine } from "./guanzhong-opening";
import { takeTreasures } from "./treasure-deck";

function visit(treasures: string[], level = 1) {
  const game = finishSetup(makeEngine(1, undefined, { targetNetWorth: 15_000 }));
  const seller = 1 - game.activeIndex;
  const { propertyId } = grantIncomeCity(game, seller, "郡", level);
  setCash(game, seller, 3_500);
  setCash(game, game.activeIndex, 3_500);
  giveTreasure(game, seller, takeTreasures(game, ...treasures));
  armVisitor(game, propertyId, seller);
  armPhase(game, { turnPhase: "AwaitingTreasureOwner" });
  return { game, seller, owner: game.players[seller], buyer: game.activePlayer, propertyId };
}

it("囤宝遇即将达标的领跑者，电脑城主以 900 两卖出荔枝", () => {
  const { game, owner, buyer } = visit([
    "胡饼",
    "草帽",
    "算筹",
    "小斛",
    "浊酒",
    "蒲扇",
    "蓑衣",
    "青梅",
    "新鲜的荔枝",
  ]);
  setCash(game, game.activeIndex, 14_900);

  botAct(game);

  expect(buyer).toMatchObject({ cash: 14_000, treasures: [{ name: "新鲜的荔枝" }] });
  expect(owner.treasures).toHaveLength(8);
});

it("早期出售同一件珍宝，低级郡城优先公道升级，满级时直接坐地起价", () => {
  const early = visit(["胡饼", "草帽"]);
  const full = visit(["胡饼", "草帽"], 4);

  botAct(early.game);
  botAct(full.game);

  expect(early.owner.properties).toContainEqual(
    expect.objectContaining({ propertyId: early.propertyId, level: 2 }),
  );
  expect(full.buyer.cash).toBe(2_650);
});

it("仅剩玉玺时可留待满级名城高价出售，本席能靠这笔交易达标则立即卖出", () => {
  const early = visit(["传国玉玺"], 4);
  const close = visit(["传国玉玺"], 4);
  setCash(close.game, close.seller, 13_100);
  for (const { game, seller } of [early, close]) {
    const [city] = unownedRouteTo(game, 1, "名");
    grantProperty(game, seller, city.propertyId, 4);
    botAct(game);
  }

  expect(early.buyer.treasures).toHaveLength(0);
  expect(close.owner.cash).toBe(15_050);
});

it("百业兴旺的补牌让二级郡城值得选公道买卖", () => {
  const regular = visit(["胡饼", "草帽"], 2);
  const active = visit(["胡饼", "草帽"], 2);
  armPhase(active.game, { round: 8 });
  armFirstTrend(active.game, "百业兴旺");

  botAct(regular.game);
  botAct(active.game);

  expect(regular.buyer.cash).toBe(2_950);
  expect(active.buyer.cash).toBe(3_400);
});

it("城主靠公道成交与渔翁得利恰好达标，买家无力清偿的高报价不能算作实收", () => {
  const { game, seller, owner, buyer } = visit(["新鲜的荔枝"], 4);
  setCash(game, seller, 14_385);
  setCash(game, game.activeIndex, 610);
  armHeldSkill(game, seller, "yuli");
  armHeldSkill(game, game.activeIndex, "delongwangshu");

  botAct(game);

  expect(owner.cash).toBe(15_000);
  expect(buyer.cash).toBe(85);
});
