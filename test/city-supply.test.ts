import { expect, it } from "bun:test";
import { GameEngine, type GameCommand } from "@dafung/core/engine/authority";
import { loadMap } from "@dafung/core/engine/board-loader";
import { createDice } from "@dafung/core/engine/dice";
import type { GameEvent } from "@dafung/core/engine/game-events";
import {
  armPhase,
  giveJinnang,
  grantProperty,
  pinDice,
  placePlayer,
  setStamina,
} from "@dafung/core/engine/planter";
import { extractBatchEvents } from "@app/fx/event-extract";
import { redactEvents } from "@dafung/core/room/seat-projection";
import guanzhongData from "../packages/core/maps/guanzhong.json";

import { applySeatEventsForTest, seatReplicaForTest } from "./online/seat-replica-fixture";

const MAP = loadMap(guanzhongData);

function makeEngine(): GameEngine {
  return new GameEngine(MAP.board, MAP.catalog, createDice(42), {
    seats: [
      { name: "A", isBot: false, guohao: "魏" },
      { name: "B", isBot: false, guohao: "蜀" },
    ],
    targetNetWorth: 30000,
    startingCash: 10000,
    startingTreasures: 0,
  });
}

function prepared(): GameEngine {
  const e = makeEngine();
  e.beginCapitalSelection();
  while (e.phase === "Setup") {
    e.pickCapital(e.currentSetupPlayerIndex, e.firstAvailableCapitalIndex());
  }
  if (e.turnPhase === "AwaitingJinnang") e.resolveJinnang(null);
  return e;
}

function submit(e: GameEngine, command: GameCommand): void {
  e.submitCommand(command);
}

it("从己城出发，实际经过两座己城、到达另一座己城各摸一张", () => {
  const e = prepared();
  const seat = e.activeIndex;
  const mover = e.activePlayer;
  for (const id of ["prop-hanzhong", "prop-jieting", "prop-xianyang", "prop-liangzhou"]) {
    grantProperty(e, seat, id, 1);
  }
  placePlayer(e, seat, 13); // 汉中 → 街亭 → 咸阳 → 凉州
  pinDice(e, "march", [3]);
  const before = [...mover.jinnangHand];
  const drawn = e.jinnangDeck.slice(-3).reverse();
  const observer = 1 - seat;
  const replica = seatReplicaForTest(e, observer);
  const prePositions = replica.snapshot.players.map((player) => player.position);

  submit(e, { type: "rollAndMove" });

  expect(mover.jinnangHand).toEqual([...before, ...drawn]);
  const events: GameEvent[] = JSON.parse(JSON.stringify(redactEvents(e.gameEvents, observer)));
  expect(events.filter((event) => event.kind === "jinnangDrawn")).toMatchObject([
    { seat, count: 1, reason: "cityPassed", tileIndex: 14 },
    { seat, count: 1, reason: "cityPassed", tileIndex: 15 },
    { seat, count: 1, reason: "cityArrived", tileIndex: 16 },
  ]);
  applySeatEventsForTest(replica, e, observer);
  const fx = extractBatchEvents({ ...replica.snapshot, board: MAP.board }, events, prePositions);
  const march = fx.find((event) => event.kind === "tokenMoved");
  expect(march?.keyframes.map((road) => road.cityDraw?.tileIndex)).toEqual([undefined, 14, 15]);
  expect(fx.find((event) => event.kind === "marchReadout")?.readout).toMatchObject({
    stage: "arrived",
    tileIndex: 16,
    cards: 1,
  });
  const receipt = fx.filter((event) => event.kind === "citySettlement").at(-1)?.readout ?? [];
  expect(receipt).not.toContainEqual(
    expect.objectContaining({ text: expect.stringMatching(/凉州.*摸/) }),
  );
  expect(replica.snapshot.players[seat]).toMatchObject({
    jinnangHand: [],
    jinnangHandCount: before.length + 3,
  });
  expect(mover.position).toBe(16);
  expect(e.pendingLand).toMatchObject({ kind: "OwnProperty", propertyId: "prop-liangzhou" });
});

it.each([
  { mode: "止步", use: true, landing: 15, drawn: 1 },
  { mode: "续走", use: false, landing: 18, drawn: 3 },
])("拦检重连后 $mode 按实际路线结算且已摸的牌只发一次", ({ use, landing, drawn }) => {
  const e = prepared();
  const seat = e.activeIndex;
  const owner = 1 - seat;
  for (const id of ["prop-jieting", "prop-liangzhou", "prop-ziwu"]) {
    grantProperty(e, seat, id, 1);
  }
  grantProperty(e, owner, "prop-xianyang", 1);
  giveJinnang(e, owner, ["半路杀出"]);
  placePlayer(e, seat, 13); // 先离开己城街亭，再到咸阳受拦检
  pinDice(e, "march", [5]);
  const before = [...e.activePlayer.jinnangHand];
  const cards = e.jinnangDeck.slice(-3).reverse();
  const beforeMarch = seatReplicaForTest(e, owner);
  const prePositions = beforeMarch.snapshot.players.map((player) => player.position);

  submit(e, { type: "rollAndMove" });

  expect(e.turnPhase).toBe("AwaitingReaction");
  const opening: GameEvent[] = JSON.parse(JSON.stringify(redactEvents(e.gameEvents, owner)));
  applySeatEventsForTest(beforeMarch, e, owner);
  const march = extractBatchEvents(
    { ...beforeMarch.snapshot, board: MAP.board },
    opening,
    prePositions,
  ).find((event) => event.kind === "tokenMoved");
  expect(march?.keyframes.map((road) => road.cityDraw?.tileIndex)).toEqual([undefined, 14]);
  expect(seatReplicaForTest(e, seat).snapshot.players[seat].jinnangHand).toEqual([
    ...before,
    cards[0],
  ]);
  expect(seatReplicaForTest(e, owner).snapshot.players[seat]).toMatchObject({
    jinnangHand: [],
    jinnangHandCount: before.length + 1,
  });
  const resumed = makeEngine();
  resumed.restoreFromSnapshot(JSON.parse(JSON.stringify(e.snapshot())));
  const replica = seatReplicaForTest(resumed, owner);
  submit(resumed, {
    type: "respondReaction",
    seat: owner,
    use,
    ...(use && { cardId: "半路杀出" }),
  });
  applySeatEventsForTest(replica, resumed, owner);
  if (!use) {
    expect(resumed.pendingReaction?.view).toMatchObject({ kind: "march", tileIndex: 17 });
    submit(resumed, { type: "respondReaction", seat: owner, use: false });
    applySeatEventsForTest(replica, resumed, owner);
  }

  expect(resumed.players[seat].jinnangHand).toEqual([...before, ...cards.slice(0, drawn)]);
  expect(replica.snapshot.players[seat]).toMatchObject({
    position: landing,
    jinnangHand: [],
    jinnangHandCount: before.length + drawn,
  });
});

it("南徐按普通城购入，本次到达不摸牌，下次到达己城摸一张", () => {
  const e = prepared();
  const seat = e.activeIndex;
  const mover = e.activePlayer;
  const handSize = mover.jinnangHandCount;
  placePlayer(e, seat, 22); // 合肥 → 南徐
  pinDice(e, "march", [1, 1]);

  submit(e, { type: "rollAndMove" });

  expect(mover.jinnangHandCount).toBe(handSize);
  expect(e.pendingLand?.kind).toBe("PropertyAvailable");
  submit(e, { type: "buyProperty" });
  expect(mover.jinnangHandCount).toBe(handSize);
  armPhase(e, { activeIndex: seat, turnPhase: "Roll" });
  placePlayer(e, seat, 22);
  submit(e, { type: "rollAndMove" });

  expect(e.pendingLand?.kind).toBe("OwnProperty");
  expect(mover.jinnangHandCount).toBe(handSize + 1);
});

it.each([
  { mode: "正落", steps: 1, before: 39, after: 70 },
  { mode: "必停", steps: 2, before: 40, after: 70 },
  { mode: "满体力正落", steps: 1, before: 100, after: 100 },
])("己都城 $mode 摸牌补给后直接换回合", ({ steps, before, after }) => {
  const e = prepared();
  const seat = e.activeIndex;
  const mover = e.activePlayer;
  const capital = mover.capitalIndex;
  grantProperty(e, seat, e.board.at(capital + 1).propertyId!, 1);
  placePlayer(e, seat, (capital - 1 + e.board.count) % e.board.count);
  setStamina(e, seat, before);
  pinDice(e, "march", [steps]);
  const handSize = mover.jinnangHandCount;
  const cash = mover.cash;
  const observer = 1 - seat;
  const replica = seatReplicaForTest(e, observer);

  submit(e, { type: "rollAndMove" });
  applySeatEventsForTest(replica, e, observer);

  expect(mover).toMatchObject({
    position: capital,
    stamina: after,
    cash: cash + 1000,
    jinnangHandCount: handSize + 1,
  });
  expect(replica.snapshot.players[seat]).toMatchObject({
    position: capital,
    stamina: after,
    cash: cash + 1000,
    jinnangHandCount: handSize + 1,
    jinnangHand: [],
  });
  expect(e.gameEvents.filter((event) => event.kind === "staminaChanged")).toMatchObject(
    before === after ? [] : [{ seat, delta: after - before, reason: "supply" }],
  );
  expect(
    e.gameEvents.filter((event) => event.kind === "jinnangDrawn" && event.seat === seat),
  ).toMatchObject([{ count: 1, reason: "cityArrived" }]);
  expect(e.activeIndex).toBe(observer);
  expect(e.offeredHeroes).toEqual([]);
  expect(replica.snapshot.activeIndex).toBe(e.activeIndex);
  expect(replica.snapshot.turnPhase).toBe(e.turnPhase);
});
