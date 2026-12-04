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
  setStamina,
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

it("累计结算随存档恢复，终局事件、重连和归档交付相同统计", () => {
  const first = makeEngine();
  const city = "prop-jinyang";
  const tile = tileIndexOfProperty(first.board, city);
  grantProperty(first, 1, city, 1);
  setDefense(first, 1, city, 9);
  setStamina(first, 1, 93);
  giveJinnang(first, 1, ["布防", "军粮"]);
  armPhase(first, { phase: "Playing", turnPhase: "AwaitingJinnang", activeIndex: 1 });
  first.submitCommand({ type: "useJinnang", cardId: "布防" });
  first.submitCommand({ type: "useJinnang", cardId: "布防", targets: [tile] });
  // 布防完全挡住第一击，第二击仍正常结算。
  expect(applyCityDamage(first, first.players[1], city, 1, first.players[0]).actualDamage).toBe(0);
  expect(applyCityDamage(first, first.players[1], city, 6, first.players[0]).actualDamage).toBe(6);
  first.submitCommand({ type: "useJinnang", cardId: "军粮" });
  expect(first.players[1].stamina).toBe(100);

  const restored = makeEngine();
  restoreGameSnapshot(restored, JSON.parse(JSON.stringify(serializeGame(first))));
  const [wei, shu, wu] = restored.players;
  expect(applyCityDamage(restored, shu, city, 9, wu).actualDamage).toBe(3);
  expect(restored.findOwner(city)).toBe(wei);
  restored.damageStamina(1, 10, 2);
  expect(restored.players[1].stamina).toBe(90);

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
      city: { taken: 9, blocked: 1, lost: 1 },
      stamina: { taken: 10, recovered: 7, cards: 7 },
      cards: { played: 2 },
    },
    { city: { dealt: 3, breached: 1, captured: 0 }, stamina: { dealt: 10 } },
  ]);
  expect(seatReplicaForTest(restored, 0).snapshot.statistics).toEqual(statistics);
  const final = restored.log.find((entry) => entry.category === "final")!;
  expect(JSON.parse(final.detail).statistics).toEqual(statistics);
});

it("清偿后的再次提交与破产宣告只按实付和实扫金额累计", () => {
  const game = makeEngine();
  armPhase(game, { phase: "Playing", turnPhase: "Roll", activeIndex: 0 });
  const city = "prop-jinyang";
  grantProperty(game, 0, city, 1);
  const [payer] = game.players;
  const proceeds = game.catalog.get(city)!.valueByLevel[0];
  const debt = payer.cash + 5;
  game.payOrLiquidate(payer, null, debt);
  const settle: GameCommand = {
    type: "confirmBankruptcySettle",
    assets: [{ kind: "property", id: city }],
  };
  game.submitCommand(settle);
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
