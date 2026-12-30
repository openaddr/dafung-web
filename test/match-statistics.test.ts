import { expect, it } from "bun:test";
import { GameEngine, type GameCommand } from "@dafung/core/engine/authority";
import { tileIndexOfProperty } from "@dafung/core/engine/board";
import { loadMap } from "@dafung/core/engine/board-loader";
import { applyCityDamage } from "@dafung/core/engine/defense";
import { createDice } from "@dafung/core/engine/dice";
import { beginGameEventBatch } from "@dafung/core/engine/game-events";
import {
  armPhase,
  giveJinnang,
  grantProperty,
  setCash,
  setDefense,
  setJinnangPiles,
} from "@dafung/core/engine/planter";
import { restoreGameSnapshot, serializeGame } from "@dafung/core/engine/snapshot";
import mapData from "../packages/core/maps/guanzhong.json";
import { applySeatEventsForTest, seatReplicaForTest } from "./online/seat-replica-fixture";

const map = loadMap(mapData);

function makeEngine() {
  return new GameEngine(map.board, map.catalog, createDice(7), {
    seats: ["魏", "蜀", "吴"].map((guohao) => ({ name: guohao, guohao, isBot: false })),
    mapId: "guanzhong",
    startingCash: 10000,
    targetNetWorth: 30000,
    startingTreasures: 0,
  });
}

it("跳过摸牌后制衡换入两张再打出，存档恢复、终局事件、重连和归档交付相同统计", () => {
  const first = makeEngine();
  const city = "prop-jinyang";
  const tile = tileIndexOfProperty(first.board, city);
  grantProperty(first, 1, city, 1);
  setDefense(first, 1, city, 9);
  armPhase(first, { phase: "Playing", turnPhase: "AwaitingJinnang", activeIndex: 0 });
  first.gainSkill(1, "zhiheng");
  giveJinnang(first, 0, ["兵粮寸断"]);
  giveJinnang(first, 1, ["冲车", "投石"]);
  setJinnangPiles(first, ["急行令", "布防"], []);
  const skip = { type: "useJinnang", cardId: "兵粮寸断" } as const;
  first.submitCommand(skip);
  first.submitCommand({ ...skip, targets: [1] });
  first.endTurn();
  const exchange = { type: "useSkill", skillId: "zhiheng" } as const;
  const cards = first.activePlayer.jinnangHand.map((cardId, handIndex) => ({ cardId, handIndex }));
  first.submitCommand(exchange);
  first.submitCommand({ ...exchange, cards });
  first.submitCommand({ type: "useJinnang", cardId: "布防" });
  first.submitCommand({ type: "useJinnang", cardId: "布防", targets: [tile] });
  expect(applyCityDamage(first, first.players[1], city, 1, first.players[0])).toMatchObject({
    shieldLoss: 1,
    defenseLoss: 0,
  });
  expect(applyCityDamage(first, first.players[1], city, 11, first.players[0])).toMatchObject({
    shieldLoss: 5,
    defenseLoss: 6,
  });
  first.submitCommand({ type: "useJinnang", cardId: "急行令" });

  const restored = makeEngine();
  restoreGameSnapshot(restored, JSON.parse(JSON.stringify(serializeGame(first))));
  const [wei, shu, wu] = restored.players;
  expect(applyCityDamage(restored, shu, city, 9, wu).defenseLoss).toBe(3);
  expect(restored.findOwner(city)).toBe(wei);

  setCash(restored, 1, 30001);
  armPhase(restored, { turnPhase: "EndTurn" });
  const replica = seatReplicaForTest(restored, 2);
  expect(replica.snapshot.statistics).toBeNull();
  beginGameEventBatch(restored);
  restored.endTurn();
  applySeatEventsForTest(replica, restored, 2);

  const statistics = replica.snapshot.statistics!;
  expect(statistics.seats).toMatchObject([
    { city: { dealt: 6, breached: 0, captured: 1 } },
    {
      economy: { cash: 30001 },
      city: { taken: 9, blocked: 6, lost: 1 },
      cards: { missedDraw: 1, drawn: 0, exchanged: 2, bonus: 0, played: 2 },
    },
    { city: { dealt: 3, breached: 1, captured: 0 } },
  ]);
  expect(seatReplicaForTest(restored, 0).snapshot.statistics).toEqual(statistics);
  const final = restored.log.find((entry) => entry.category === "final")!;
  expect(JSON.parse(final.detail).statistics).toEqual(statistics);
});

it("清偿变卖清除护盾，再次提交仍只按实付和实扫金额累计", () => {
  const game = makeEngine();
  armPhase(game, { phase: "Playing", turnPhase: "AwaitingJinnang", activeIndex: 0 });
  const city = "prop-jinyang";
  grantProperty(game, 0, city, 1);
  giveJinnang(game, 0, ["布防"]);
  game.submitCommand({ type: "useJinnang", cardId: "布防" });
  game.submitCommand({
    type: "useJinnang",
    cardId: "布防",
    targets: [tileIndexOfProperty(game.board, city)],
  });
  const [payer] = game.players;
  const proceeds = game.catalog.get(city)!.purchasePrice / 2;
  const debt = payer.cash + 5;
  game.payOrLiquidate(payer, null, debt);
  const settle: GameCommand = {
    type: "confirmBankruptcySettle",
    assets: [{ kind: "property", id: city }],
  };
  const replica = seatReplicaForTest(game, 1);
  game.submitCommand(settle);
  applySeatEventsForTest(replica, game, 1);
  expect(
    replica.snapshot.events.filter(
      ({ kind }) => kind === "propertyShieldChanged" || kind === "assetLiquidated",
    ),
  ).toMatchObject([
    {
      kind: "propertyShieldChanged",
      propertyId: city,
      reason: "ownershipChanged",
      shield: null,
      amount: 6,
    },
    { kind: "assetLiquidated", asset: { kind: "property", id: city } },
  ]);
  expect(replica.snapshot.players[0].properties).toEqual([]);
  game.submitCommand(settle);
  expect(game.matchStatistics.seats[0]).toMatchObject({
    city: { lost: 1 },
    economy: { earned: proceeds, spent: debt },
  });

  armPhase(game, { turnPhase: "Roll", activeIndex: 0 });
  const remainder = payer.cash;
  game.payOrLiquidate(payer, game.players[1], remainder + 100);
  game.submitCommand({ type: "declareBankruptcy" });
  expect(payer.cash).toBe(0);
  expect(game.matchStatistics.seats[0].economy.spent).toBe(debt + remainder);
  expect(game.matchStatistics.seats[1].economy.earned).toBe(remainder);
});
