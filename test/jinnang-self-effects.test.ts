import { expect, it } from "bun:test";
import { GameEngine } from "@dafung/core/engine/authority";
import { loadMap } from "@dafung/core/engine/board-loader";
import { createDice } from "@dafung/core/engine/dice";
import {
  armHero,
  armPhase,
  giveJinnang,
  pinDice,
  setJinnangPiles,
  setStamina,
} from "@dafung/core/engine/planter";
import guanzhongData from "../packages/core/maps/guanzhong.json";
import { applySeatEventsForTest, seatReplicaForTest } from "./online/seat-replica-fixture";

const map = loadMap(guanzhongData);

function makeEngine(): GameEngine {
  return new GameEngine(map.board, map.catalog, createDice(7), {
    seats: [
      { name: "魏", guohao: "魏", isBot: false },
      { name: "蜀", guohao: "蜀", isBot: false },
    ],
    targetNetWorth: 30_000,
    startingCash: 10_000,
    startingTreasures: 0,
  });
}

function prepareHand(cards: string[]): GameEngine {
  const engine = makeEngine();
  engine.beginCapitalSelection();
  while (engine.phase === "Setup") {
    const seat = engine.currentSetupPlayerIndex;
    expect(engine.pickCapital(seat, engine.offeredCapitals[0]).ok).toBe(true);
  }
  giveJinnang(engine, engine.activeIndex, cards);
  armPhase(engine, { turnPhase: "AwaitingJinnang" });
  return engine;
}

it("重连后两张急行令与擂鼓、疾行叠加，骰面保留实掷点数", () => {
  const engine = prepareHand(["急行令", "急行令"]);
  const seat = engine.activeIndex;
  armHero(engine, seat, "zhangxingcai", ["leigu", "jixing"]);
  giveJinnang(engine, 1 - seat, []);
  engine.submitCommand({ type: "useJinnang", cardId: "急行令", handIndex: 1 });
  engine.submitCommand({ type: "useHeroSkill", heroId: "zhangxingcai", skillId: "leigu" });
  engine.submitCommand({ type: "useJinnang", cardId: "急行令", handIndex: 0 });

  const restored = makeEngine();
  restored.restoreFromSnapshot(JSON.parse(JSON.stringify(engine.snapshot())));
  const replica = seatReplicaForTest(restored, seat);
  expect(replica.snapshot.jinnangDiscard).toEqual(["急行令", "急行令"]);
  expect(replica.snapshot.turnPhase).toBe("Roll");
  pinDice(restored, "march", [2]);
  restored.submitCommand({ type: "rollAndMove" });
  applySeatEventsForTest(replica, restored, seat);

  expect(replica.snapshot.lastRoll).toEqual({ die: 2 });
  expect(replica.snapshot.lastMove?.traversed).toHaveLength(7);
  expect(replica.snapshot.players[seat].position).toBe(restored.players[seat].position);
});

it("未行军的急行令与擂鼓随实际回合结清，额外回合按新骰点行军", () => {
  const engine = prepareHand(["急行令", "挟天子以令诸侯"]);
  const seat = engine.activeIndex;
  const turn = engine.turnNumber;
  armHero(engine, seat, "zhangxingcai", ["leigu"]);
  setJinnangPiles(engine, ["识破诡计"], []);
  engine.submitCommand({ type: "useJinnang", cardId: "急行令", handIndex: 0 });
  engine.submitCommand({ type: "useHeroSkill", heroId: "zhangxingcai", skillId: "leigu" });
  engine.submitCommand({ type: "useJinnang", cardId: "挟天子以令诸侯", handIndex: 0 });

  engine.endTurn();
  expect(engine).toMatchObject({ activeIndex: seat, turnNumber: turn + 1, turnPhase: "Roll" });
  pinDice(engine, "march", [1]);
  engine.submitCommand({ type: "rollAndMove" });
  expect(engine.presentation.lastMove?.traversed).toHaveLength(1);
});

it("满体不可出军粮，补给封顶且对其他座位公布实补量", () => {
  const hand = ["军粮", "军粮", "急行令"];
  const engine = prepareHand(hand);
  const seat = engine.activeIndex;
  const opponent = 1 - seat;
  const rations = { type: "useJinnang", cardId: "军粮", handIndex: 0 } as const;
  expect(engine.choicesFor().find(({ handIndex }) => handIndex === 0)).toMatchObject({
    available: false,
    reason: "体力已满",
  });
  engine.submitCommand(rations);
  expect(engine.activePlayer.jinnangHand).toEqual(hand);
  expect(engine.gameEvents.some(({ kind }) => kind === "staminaChanged")).toBe(false);

  setStamina(engine, seat, 84);
  setStamina(engine, opponent, 70);
  const replica = seatReplicaForTest(engine, opponent);
  for (const [delta, stamina] of [
    [10, 94],
    [6, 100],
  ]) {
    engine.submitCommand(rations);
    expect(engine.gameEvents.find(({ kind }) => kind === "staminaChanged")).toMatchObject({
      seat,
      delta,
      reason: "jinnang",
    });
    applySeatEventsForTest(replica, engine, opponent);
    expect(replica.snapshot.players[seat].stamina).toBe(stamina);
  }
  expect(replica.snapshot.players[opponent].stamina).toBe(70);
  expect(engine.activePlayer.jinnangHand).toEqual(["急行令"]);
});
