import { expect, it } from "bun:test";
import {
  armFirstTrend,
  armPhase,
  armVisitor,
  giveTreasureFromDeck,
  setJinnangPiles,
} from "@dafung/core/engine/planter";
import { treasureDecisionOf } from "@dafung/core/room/treasure-decisions";
import { grantIncomeCity } from "./city-route";
import {
  finishSetupWithoutJinnang,
  makeThreeSeatGame,
  prepareEmptyHands,
} from "./guanzhong-opening";

it("百业兴旺只在两轮生效期间预览和发放补牌，预告轮与结束后照常交易", () => {
  const game = makeThreeSeatGame();
  finishSetupWithoutJinnang(game);
  const seller = (game.roundAnchor + 2) % 3;
  const { propertyId } = grantIncomeCity(game, seller, "郡");
  giveTreasureFromDeck(game, seller, 4);
  setJinnangPiles(game, Array(24).fill("投石"), []);
  armPhase(game, { round: 7, turnNumber: 19 });
  armFirstTrend(game, "百业兴旺");

  for (const [round, offered, received] of [
    [7, null, 0],
    [8, 2, 2],
    [9, 2, 4],
    [10, null, 4],
  ] as const) {
    expect(game.round).toBe(round);
    armPhase(game, { turnPhase: "AwaitingTreasureOwner" });
    armVisitor(game, propertyId, seller);
    expect(treasureDecisionOf(game).fairDrawCount).toBe(offered);
    game.resolveTreasureOwner({ type: "fair", treasureId: game.players[seller].treasures[0].id });
    expect(game.players[seller].jinnangHand).toHaveLength(received);
    if (round === 10) break;
    armPhase(game, { activeIndex: seller, turnPhase: "AwaitingDecision" });
    expect(game.submitCommand({ type: "endDecision" })).toBeUndefined();
  }
});

it("百业兴旺只剩一张可洗回时只报一张，耗尽后下一笔不再报补牌", () => {
  const game = makeThreeSeatGame();
  finishSetupWithoutJinnang(game);
  const seller = (game.roundAnchor + 2) % 3;
  const { propertyId } = grantIncomeCity(game, seller, "郡");
  giveTreasureFromDeck(game, seller, 2);
  setJinnangPiles(game, [], ["投石"]);
  armPhase(game, { round: 8 });
  armFirstTrend(game, "百业兴旺");

  for (const offered of [1, 0]) {
    armPhase(game, { turnPhase: "AwaitingTreasureOwner" });
    armVisitor(game, propertyId, seller);
    expect(treasureDecisionOf(game).fairDrawCount).toBe(offered);
    game.resolveTreasureOwner({ type: "fair", treasureId: game.players[seller].treasures[0].id });
    expect(game.players[seller].jinnangHand).toEqual(["投石"]);
  }
});

it.each([
  ["fair", 6],
  ["premium", 4],
  ["skip", 4],
] as const)("百业兴旺同轮三人到访满级城，第二笔选 %s，卖家共摸 %i 张", (second, count) => {
  const game = prepareEmptyHands(
    1,
    ["魏", "蜀", "吴", "秦", "汉"].map((guohao) => ({ name: guohao, guohao, isBot: false })),
  );
  const seller = (game.roundAnchor + 4) % 5;
  const { propertyId } = grantIncomeCity(game, seller, "郡", 4);
  giveTreasureFromDeck(game, seller, 3);
  setJinnangPiles(game, Array(16).fill("冲车"), []);
  armPhase(game, { round: 8 });
  armFirstTrend(game, "百业兴旺");

  for (const type of ["fair", second, "fair"] as const) {
    armPhase(game, { turnPhase: "AwaitingTreasureOwner" });
    armVisitor(game, propertyId, seller);
    const treasureId = game.players[seller].treasures[0].id;
    game.resolveTreasureOwner(type === "skip" ? { type } : { type, treasureId });
  }

  expect(game.round).toBe(8);
  expect(game.players[seller].jinnangHand).toHaveLength(count);
});
