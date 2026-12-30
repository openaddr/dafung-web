import { expect, it } from "bun:test";
import type { GameCommand, GameEngine } from "@dafung/core/engine/authority";
import {
  armPhase,
  giveJinnang,
  grantProperty,
  pinDice,
  placePlayer,
} from "@dafung/core/engine/planter";

import { makeEngine, prepareRoll } from "./guanzhong-opening";
import { unownedRoute } from "./city-route";
import { applySeatEventsForTest, seatReplicaForTest } from "./online/seat-replica-fixture";

function submit(e: GameEngine, command: GameCommand): void {
  e.submitCommand(command);
}

it("从己城出发，经过两座己城、到达另一座己城均不摸牌，仍可城防升级", () => {
  const e = prepareRoll(42);
  const seat = e.activeIndex;
  const mover = e.activePlayer;
  const route = unownedRoute(e, 4);
  const [start, , , arrival] = route;
  for (const { propertyId } of route) grantProperty(e, seat, propertyId, 1);
  placePlayer(e, seat, start.index);
  pinDice(e, "march", [3]);
  const before = [...mover.jinnangHand];
  const observer = 1 - seat;
  const replica = seatReplicaForTest(e, observer);

  submit(e, { type: "rollAndMove" });

  expect(mover.jinnangHand).toEqual(before);
  expect(e.gameEvents.some((event) => event.kind === "jinnangDrawn")).toBe(false);
  applySeatEventsForTest(replica, e, observer);
  expect(replica.snapshot.players[seat]).toMatchObject({
    jinnangHand: [],
    jinnangHandCount: before.length,
  });
  expect(mover.position).toBe(arrival.index);
  expect(e.pendingLand).toMatchObject({ kind: "OwnProperty", propertyId: arrival.propertyId });
});

it.each([
  { mode: "止步", use: true },
  { mode: "续走", use: false },
])("拦检重连后 $mode 按实际路线结算，行军者不摸牌", ({ use }) => {
  const e = prepareRoll(42);
  const seat = e.activeIndex;
  const owner = 1 - seat;
  const [start, first, checkpoint, second, nextCheckpoint, destination] = unownedRoute(e, 6);
  const landing = use ? nextCheckpoint : destination;
  for (const city of [first, second, destination]) grantProperty(e, seat, city.propertyId, 1);
  for (const city of [checkpoint, nextCheckpoint]) grantProperty(e, owner, city.propertyId, 1);
  giveJinnang(e, owner, ["半路杀出"]);
  placePlayer(e, seat, start.index);
  pinDice(e, "march", [5]);
  const before = [...e.activePlayer.jinnangHand];

  submit(e, { type: "rollAndMove" });

  expect(e.turnPhase).toBe("AwaitingReaction");
  expect(e.pendingReaction?.view).toMatchObject({ kind: "march", tileIndex: checkpoint.index });
  expect(seatReplicaForTest(e, seat).snapshot.players[seat].jinnangHand).toEqual(before);
  expect(seatReplicaForTest(e, owner).snapshot.players[seat]).toMatchObject({
    jinnangHand: [],
    jinnangHandCount: before.length,
  });
  const resumed = makeEngine(42);
  resumed.restoreFromSnapshot(JSON.parse(JSON.stringify(e.snapshot())));
  const replica = seatReplicaForTest(resumed, owner);
  submit(resumed, { type: "respondReaction", seat: owner, use: false });
  applySeatEventsForTest(replica, resumed, owner);
  expect(replica.snapshot.pendingReaction?.view).toMatchObject({
    ownerSeat: owner,
    tileIndex: nextCheckpoint.index,
  });
  submit(resumed, {
    type: "respondReaction",
    seat: owner,
    use,
    ...(use && { cardId: "半路杀出", handIndex: 0, targetTileIndex: nextCheckpoint.index }),
  });
  applySeatEventsForTest(replica, resumed, owner);
  expect(replica.snapshot.pendingReaction).toBeNull();
  expect(resumed.gameEvents.some(({ kind }) => kind === "reactionOpened")).toBe(false);

  expect(resumed.players[seat].jinnangHand).toEqual(before);
  expect(replica.snapshot.players[seat]).toMatchObject({
    position: landing.index,
    jinnangHand: [],
    jinnangHandCount: before.length,
  });
});

it("购入无主县城，本次到达和下次到达均不摸牌", () => {
  const e = prepareRoll(42);
  const seat = e.activeIndex;
  const mover = e.activePlayer;
  const handSize = mover.jinnangHandCount;
  const [start, city] = unownedRoute(
    e,
    2,
    ([, target]) => e.catalog.get(target.propertyId)!.tier === "县",
  );
  placePlayer(e, seat, start.index);
  pinDice(e, "march", [1, 1]);

  submit(e, { type: "rollAndMove" });

  expect(mover.jinnangHandCount).toBe(handSize);
  expect(e.pendingLand).toEqual({ kind: "PropertyAvailable", propertyId: city.propertyId });
  submit(e, { type: "buyProperty" });
  expect(mover.jinnangHandCount).toBe(handSize);
  armPhase(e, { activeIndex: seat, turnPhase: "Roll" });
  placePlayer(e, seat, start.index);
  submit(e, { type: "rollAndMove" });

  expect(e.pendingLand).toEqual({ kind: "OwnProperty", propertyId: city.propertyId });
  expect(mover.jinnangHandCount).toBe(handSize);
});

it.each([
  { mode: "正落", steps: 1, level: 1, supply: 1000 },
  { mode: "必停", steps: 2, level: 3, supply: 1400 },
])("己都城 $mode 不摸牌，按城级领银后直接换回合", ({ steps, level, supply }) => {
  const e = prepareRoll(42);
  const seat = e.activeIndex;
  const mover = e.activePlayer;
  const capital = mover.capitalIndex;
  grantProperty(e, seat, e.board.at(capital).propertyId, level);
  grantProperty(e, seat, e.board.at(e.board.next(capital)).propertyId, 1);
  placePlayer(e, seat, (capital - 1 + e.board.count) % e.board.count);
  pinDice(e, "march", [steps]);
  const handSize = mover.jinnangHandCount;
  const cash = mover.cash;
  const observer = 1 - seat;
  const replica = seatReplicaForTest(e, observer);

  submit(e, { type: "rollAndMove" });
  applySeatEventsForTest(replica, e, observer);

  expect(mover).toMatchObject({
    position: capital,
    cash: cash + supply,
    jinnangHandCount: handSize,
  });
  expect(replica.snapshot.players[seat]).toMatchObject({
    position: capital,
    cash: cash + supply,
    jinnangHandCount: handSize,
    jinnangHand: [],
  });
  expect(
    e.gameEvents.filter((event) => event.kind === "jinnangDrawn" && event.seat === seat),
  ).toEqual([]);
  expect(e.activeIndex).toBe(observer);
  expect(replica.snapshot.activeIndex).toBe(e.activeIndex);
  expect(replica.snapshot.turnPhase).toBe(e.turnPhase);
});
