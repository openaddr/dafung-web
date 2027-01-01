import { expect, it } from "bun:test";
import { GameEngine } from "@dafung/core/engine/authority";
import { createDice } from "@dafung/core/engine/dice";
import {
  armHeldSkill,
  giveTreasure,
  giveTreasureFromDeck,
  grantProperty,
  pinDice,
  setDefense,
} from "@dafung/core/engine/planter";
import { MAP } from "../../scripts/engine-helpers";
import { landActiveAt } from "../city-route";
import { readVictoryTurns } from "@app/fx/victory-turns";
import { finishSetup, finishSetupWithoutJinnang, makeFactionGame } from "../guanzhong-opening";
import { armUnopposedJinnang } from "../jinnang-hand";
import { seatReplicaForTest } from "../online/seat-replica-fixture";
import { takeTreasures } from "../treasure-deck";

it("吴最后一击，魏接城，分银后再领守城收益才达标，归座各席看到同一组关键回合", () => {
  const game = finishSetup(makeFactionGame(["魏", "蜀", "吴"], { targetNetWorth: 8700 }));
  const city = "prop-wujun";
  grantProperty(game, 1, city, 1);
  setDefense(game, 1, city, 4);
  const strike = () => {
    armUnopposedJinnang(game, ["投石"]);
    const attack = { type: "useJinnang", cardId: "投石" } as const;
    game.submitCommand(attack);
    game.submitCommand({ ...attack, targets: [game.tileIndexOfProperty(city)] });
  };
  strike();
  game.endTurn();
  game.endTurn();
  strike();
  game.endTurn();

  const review = readVictoryTurns(seatReplicaForTest(game, 0).snapshot.log, game.board.tiles);
  expect(review.turns.map(({ turn }) => turn)).toEqual([3, 1]);
  const [last] = review.turns;
  expect(last).toMatchObject({
    round: 1,
    actor: 2,
    conquests: [
      {
        propertyId: city,
        sourceSeat: 2,
        successor: 0,
        defenseLoss: 1,
        damageRanking: [
          { seat: 0, damage: 3 },
          { seat: 2, damage: 1 },
        ],
      },
    ],
  });
  expect(last.cash.filter(({ seat }) => seat === 0)).toMatchObject([
    { before: 8515, amount: 172, after: 8687 },
    { before: 8687, amount: 115, after: 8802 },
  ]);
  expect(last.income).toEqual([{ seat: 0, amount: 115 }]);
  expect(review.targetReceipt).toMatchObject({ seat: 0, amount: 115, after: 8802 });
  expect(readVictoryTurns(seatReplicaForTest(game, 2).snapshot.log, game.board.tiles)).toEqual(
    review,
  );
});

it("魏得即时奖励短暂达标又付钱，按判胜时蜀的成交实收定位达标行动", () => {
  const game = finishSetup(makeFactionGame(["魏", "蜀", "吴"], { targetNetWorth: 8510 }));
  const target = game.players[1].capitalIndex;
  armUnopposedJinnang(game, ["投石"]);
  const hit = { type: "useJinnang", cardId: "投石" } as const;
  game.submitCommand(hit);
  game.submitCommand({ ...hit, targets: [target] });
  giveTreasureFromDeck(game, 1, 1);
  landActiveAt(game, target);
  game.resolveTreasureOwner({ type: "fair", treasureId: game.players[1].treasures[0].id });
  const review = readVictoryTurns(seatReplicaForTest(game, 0).snapshot.log, game.board.tiles);
  expect(review.turns[0].cash[0].after).toBe(8515);
  expect(review.targetReceipt).toMatchObject({ seat: 1, after: game.players[1].cash });
});

it("公道买卖先结货款，再结得宝和失去银子触发的技能，蜀靠渔翁得利达标", () => {
  const game = finishSetup(makeFactionGame(["魏", "蜀", "吴"], { targetNetWorth: 8610 }));
  armHeldSkill(game, 0, "delongwangshu");
  armHeldSkill(game, 1, "yuli");
  giveTreasure(game, 1, takeTreasures(game, "胡饼"));
  landActiveAt(game, game.players[1].capitalIndex);
  game.resolveTreasureOwner({ type: "fair", treasureId: game.players[1].treasures[0].id });

  const review = readVictoryTurns(seatReplicaForTest(game, 2).snapshot.log, game.board.tiles);
  expect(review.turns[0].cash).toMatchObject([
    { seat: 0, before: 8500, amount: -100, after: 8400 },
    { seat: 1, before: 8500, amount: 100, after: 8600 },
    { seat: 0, before: 8400, amount: 75, after: 8475 },
    { seat: 1, before: 8600, amount: 15, after: 8615 },
  ]);
  expect(review.targetReceipt).toBe(review.turns[0].cash[3]);
});

it("清偿时先变卖旧藏，再交割和结算渔翁得利", () => {
  const game = finishSetup(
    new GameEngine(MAP.board, MAP.catalog, createDice(7), {
      seats: ["魏", "蜀", "吴"].map((guohao) => ({ name: guohao, guohao, isBot: false })),
      startingCash: 1550,
      startingTreasures: 0,
      targetNetWorth: 160,
    }),
  );
  armHeldSkill(game, 1, "yuli");
  const [bread, hat] = takeTreasures(game, "胡饼", "草帽");
  giveTreasure(game, 0, [hat]);
  giveTreasure(game, 1, [bread]);
  landActiveAt(game, game.players[1].capitalIndex);
  game.resolveTreasureOwner({ type: "fair", treasureId: bread.id });
  game.confirmBankruptcySettle([{ kind: "treasure", id: hat.id }]);

  const review = readVictoryTurns(seatReplicaForTest(game, 0).snapshot.log, game.board.tiles);
  expect(review.turns[0].cash).toMatchObject([
    { seat: 0, before: 50, amount: 100, after: 150 },
    { seat: 0, before: 150, amount: -100, after: 50 },
    { seat: 1, before: 50, amount: 100, after: 150 },
    { seat: 1, before: 150, amount: 15, after: 165 },
  ]);
  expect(review.targetReceipt).toBe(review.turns[0].cash[3]);
});

it("全桌同额且没有攻陷，只列实际决胜回合，公开收支缺行时拒绝推断领先者", () => {
  const game = makeFactionGame(["魏", "蜀", "吴"], { targetNetWorth: 8500 });
  finishSetupWithoutJinnang(game);
  pinDice(game, "duel", [4, 5, 2]);
  game.endTurn();
  const { log } = seatReplicaForTest(game, 1).snapshot;
  const { turns, statistics, victor } = readVictoryTurns(log, game.board.tiles);
  expect(turns).toMatchObject([
    { turn: 1, cash: [], conquests: [], before: "魏、蜀、吴", after: "魏、蜀、吴" },
  ]);
  expect(victor.guohao).toBe("蜀");
  expect(statistics.duels).toMatchObject([{ winnerSeat: 1 }]);
  expect(() =>
    readVictoryTurns(
      log.filter((line) => line.amount === undefined),
      game.board.tiles,
    ),
  ).toThrow("收支");
  expect(() =>
    readVictoryTurns(
      log.filter((line) => line.category !== "final"),
      game.board.tiles,
    ),
  ).toThrow("终局记录");
});
