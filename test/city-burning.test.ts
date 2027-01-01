import { expect, it } from "bun:test";
import type { GameEngine, GameCommand } from "@dafung/core/engine/authority";
import { tileIndexOfProperty } from "@dafung/core/engine/board";
import { findHolding } from "@dafung/core/engine/player";
import {
  armDebt,
  armLanding,
  armPhase,
  giveJinnang,
  grantProperty,
  placePlayer,
  setDefense,
  setJinnangPiles,
} from "@dafung/core/engine/planter";
import { MAP } from "../scripts/engine-helpers";
import { makeThreeSeatGame as makeEngine } from "./guanzhong-opening";
import { recordMomentCtx } from "./moment-trace";

import type { SeatReplica } from "@dafung/core/protocol/seat-replica";
import { holdingRecordOf } from "@dafung/core/engine/player-record";
import { applySeatEventsForTest, seatReplicaForTest } from "./online/seat-replica-fixture";

const CITY = "prop-jinyang";
const TILE = tileIndexOfProperty(MAP.board, CITY);
const VIEW_SEAT = 2;

function json<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function reconnect(authority: GameEngine): SeatReplica {
  return seatReplicaForTest(authority, VIEW_SEAT);
}

function submit(authority: GameEngine, replica: SeatReplica, cmd: GameCommand): void {
  expect(authority.submitCommand(cmd)).toBeUndefined();
  applySeatEventsForTest(replica, authority, VIEW_SEAT);
}

function castFireBlast(authority: GameEngine, replica: SeatReplica): void {
  const command = { type: "useSkill", skillId: "huogong" } as const;
  submit(authority, replica, command);
  submit(authority, replica, { ...command, targets: [TILE] });
}

function castFireWall(authority: GameEngine, replica: SeatReplica): void {
  const command = { type: "useJinnang", cardId: "火烧连营" } as const;
  submit(authority, replica, command);
  submit(authority, replica, { ...command, targets: [TILE] });
}

function armFireBlast(level: number): GameEngine {
  const authority = makeEngine();
  grantProperty(authority, 1, CITY, level);
  armPhase(authority, { phase: "Playing", activeIndex: 0, turnPhase: "AwaitingJinnang" });
  placePlayer(authority, 0, TILE);
  authority.gainSkill(0, "huogong");
  return authority;
}

it("火攻被护盾全挡仍点燃，火烧连营续火追加标记并换源，城防升级清除燃烧", () => {
  const authority = armFireBlast(1);
  armPhase(authority, { activeIndex: 1 });
  giveJinnang(authority, 1, ["布防", "布防"]);
  for (let i = 0; i < 2; i++) {
    authority.submitCommand({ type: "useJinnang", cardId: "布防" });
    authority.submitCommand({ type: "useJinnang", cardId: "布防", targets: [TILE] });
  }
  armPhase(authority, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
  let replica = reconnect(authority);

  castFireBlast(authority, replica);

  const ignition = {
    defense: 40,
    shield: [{ points: 2, expiresRound: 4 }],
    burning: { sourceSeat: 0, marks: 3, progress: 0, ignitedTurn: 0 },
    damageRanking: [{ seat: 0, damage: 10 }],
  };
  expect(findHolding(authority.players[1], CITY)).toMatchObject(ignition);
  expect(
    replica.snapshot.players[1].properties.find(({ propertyId }) => propertyId === CITY),
  ).toMatchObject(ignition);
  expect(
    reconnect(authority).snapshot.players[1].properties.find(
      ({ propertyId }) => propertyId === CITY,
    ),
  ).toMatchObject(ignition);

  const snapshot = json(authority.snapshot());
  snapshot.players[1].properties[0].burning = { ...ignition.burning, marks: 2, progress: 1 };
  snapshot.turnNumber = 4;
  authority.restoreFromSnapshot(snapshot);
  armPhase(authority, { activeIndex: 1, turnPhase: "AwaitingJinnang" });
  placePlayer(authority, 1, TILE);
  giveJinnang(authority, 1, ["火烧连营"]);
  replica = reconnect(authority);

  castFireWall(authority, replica);

  const refreshed = {
    defense: 39,
    burning: { sourceSeat: 1, marks: 5, progress: 1, ignitedTurn: 0 },
    damageRanking: [{ seat: 0, damage: 10 }],
  };
  expect(findHolding(authority.players[1], CITY)).toMatchObject(refreshed);
  expect(
    replica.snapshot.players[1].properties.find(({ propertyId }) => propertyId === CITY),
  ).toMatchObject(refreshed);
  expect(
    reconnect(authority).snapshot.players[1].properties.find(
      ({ propertyId }) => propertyId === CITY,
    ),
  ).toMatchObject(refreshed);

  armPhase(authority, { turnPhase: "AwaitingDecision" });
  armLanding(authority, { kind: "OwnProperty", propertyId: CITY });
  replica = reconnect(authority);
  submit(authority, replica, { type: "upgradeProperty" });

  const upgraded = { level: 2, defense: 30, burning: null, damageRanking: refreshed.damageRanking };
  expect(findHolding(authority.players[1], CITY)).toMatchObject(upgraded);
  expect(
    replica.snapshot.players[1].properties.find(({ propertyId }) => propertyId === CITY),
  ).toMatchObject(upgraded);
  expect(
    reconnect(authority).snapshot.players[1].properties.find(
      ({ propertyId }) => propertyId === CITY,
    ),
  ).toMatchObject(upgraded);
});

it("识破保留既有燃烧，反识破恢复扣防并可破防灭火", () => {
  const authority = armFireBlast(3);
  castFireBlast(authority, reconnect(authority));
  setDefense(authority, 1, CITY, 3);
  grantProperty(authority, 2, MAP.board.at(TILE + 1).propertyId, 1);
  armPhase(authority, { activeIndex: 2, turnPhase: "AwaitingJinnang" });
  placePlayer(authority, 2, TILE + 1);
  giveJinnang(authority, 2, ["布防", "火烧连营", "识破诡计"]);
  authority.submitCommand({ type: "useJinnang", cardId: "布防" });
  authority.submitCommand({ type: "useJinnang", cardId: "布防", targets: [TILE + 1] });
  giveJinnang(authority, 1, ["识破诡计"]);
  const replica = reconnect(authority);
  castFireWall(authority, replica);
  submit(authority, replica, {
    type: "respondReaction",
    seat: 1,
    use: true,
    cardId: "识破诡计",
  });
  const protectedResult = makeEngine();
  protectedResult.restoreFromSnapshot(json(authority.snapshot()));
  submit(protectedResult, reconnect(protectedResult), {
    type: "respondReaction",
    seat: 2,
    use: false,
  });
  expect(findHolding(protectedResult.players[1], CITY)).toMatchObject({
    level: 3,
    defense: 3,
    burning: { sourceSeat: 0, marks: 3, progress: 0, ignitedTurn: 0 },
  });
  expect(findHolding(protectedResult.players[2], MAP.board.at(TILE + 1).propertyId)).toMatchObject({
    defense: 40,
    shield: [{ points: 6, expiresRound: 4 }],
    burning: null,
  });

  submit(authority, replica, {
    type: "respondReaction",
    seat: 2,
    use: true,
    cardId: "识破诡计",
  });
  expect(findHolding(authority.players[1], CITY)).toMatchObject({
    level: 2,
    defense: 30,
    burning: null,
  });
  expect(replica.snapshot.players[1].properties).toEqual(
    authority.players[1].properties.map(holdingRecordOf),
  );
  expect(findHolding(authority.players[2], MAP.board.at(TILE + 1).propertyId)).toMatchObject({
    defense: 40,
    shield: [{ points: 3, expiresRound: 4 }],
    burning: { sourceSeat: 2, marks: 3 },
  });
});

it("净化他人满防城被识破不补牌，反识破后只给出牌人摸一张，补到净化仍须有火", () => {
  const authority = armFireBlast(1);
  grantProperty(authority, 1, MAP.board.at(TILE + 1).propertyId, 1);
  let replica = reconnect(authority);
  castFireBlast(authority, replica);
  armPhase(authority, { activeIndex: 1, turnPhase: "AwaitingJinnang" });
  giveJinnang(authority, 1, ["布防"]);
  replica = reconnect(authority);
  const fortify = { type: "useJinnang", cardId: "布防" } as const;
  submit(authority, replica, fortify);
  submit(authority, replica, { ...fortify, targets: [TILE] });

  armPhase(authority, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
  setDefense(authority, 1, CITY, 40);
  authority.gainSkill(1, "chubianbujing");
  giveJinnang(authority, 0, ["净化", "识破诡计", "投石"]);
  giveJinnang(authority, 1, ["识破诡计"]);
  setJinnangPiles(authority, ["急行令", "净化"], []);
  const moments = recordMomentCtx(authority);
  replica = reconnect(authority);
  const cash = authority.players[1].cash;
  const purify = { type: "useJinnang", cardId: "净化" } as const;
  submit(authority, replica, purify);
  expect(
    authority
      .snapshot()
      .choices.flatMap(({ targetTileIndex }) =>
        targetTileIndex === undefined ? [] : [targetTileIndex],
      ),
  ).toEqual([TILE]);
  submit(authority, replica, { ...purify, targets: [TILE] });
  expect(authority.players[1].cash).toBe(cash + 15);
  submit(authority, replica, { type: "respondReaction", seat: 1, use: true, cardId: "识破诡计" });

  const cancelled = makeEngine();
  cancelled.restoreFromSnapshot(json(authority.snapshot()));
  cancelled.submitCommand({ type: "respondReaction", seat: 0, use: false });
  expect(cancelled.players[0].jinnangHand).toEqual(["识破诡计", "投石"]);
  expect(cancelled.jinnangDeck).toEqual(["急行令", "净化"]);
  expect(findHolding(cancelled.players[1], CITY)).toMatchObject({
    burning: { sourceSeat: 0, marks: 3, progress: 0, ignitedTurn: 0 },
    shield: [{ points: 6, expiresRound: 4 }],
  });

  submit(authority, replica, { type: "respondReaction", seat: 0, use: true, cardId: "识破诡计" });
  expect(authority.players[0].jinnangHand).toEqual(["投石", "净化"]);
  expect(moments.filter(({ moment }) => moment === "JinnangGained")).toEqual([
    { moment: "JinnangGained", ctx: { subject: 0, count: 1 } },
  ]);
  expect(findHolding(authority.players[1], CITY)).toMatchObject({
    burning: null,
    defense: 40,
    damageRanking: [{ seat: 0, damage: 10 }],
    shield: [{ points: 6, expiresRound: 4 }],
  });
  expect(
    replica.snapshot.players[1].properties.find(({ propertyId }) => propertyId === CITY),
  ).toMatchObject({ burning: null, shield: [{ points: 6, expiresRound: 4 }] });
  expect(authority.snapshot().choices.find(({ id }) => id === "净化")).toMatchObject({
    available: false,
  });

  const attack = { type: "useJinnang", cardId: "投石" } as const;
  submit(authority, replica, attack);
  submit(authority, replica, { ...attack, targets: [TILE] });
  expect(findHolding(authority.players[1], CITY)).toMatchObject({
    defense: 40,
    shield: [{ points: 3, expiresRound: 4 }],
  });
});

it("施火者破产后仍是伤害来源，城主破产后着火城回到无主并清除护盾", () => {
  const authority = armFireBlast(2);
  castFireBlast(authority, reconnect(authority));
  armDebt(authority, 20000, 2);
  let replica = reconnect(authority);
  submit(authority, replica, { type: "declareBankruptcy" });

  expect(authority.players[0].isBankrupt).toBe(true);
  expect(replica.snapshot.players[0].isBankrupt).toBe(true);
  for (const engine of [authority, replica.snapshot, reconnect(authority).snapshot]) {
    expect(
      engine.players[1].properties.find(({ propertyId }) => propertyId === CITY),
    ).toMatchObject({
      defense: 20,
      burning: { sourceSeat: 0, marks: 3, progress: 0, ignitedTurn: 0 },
    });
  }

  armPhase(authority, { activeIndex: 1, turnPhase: "AwaitingJinnang" });
  giveJinnang(authority, 1, ["布防"]);
  replica = reconnect(authority);
  submit(authority, replica, { type: "useJinnang", cardId: "布防" });
  submit(authority, replica, { type: "useJinnang", cardId: "布防", targets: [TILE] });
  expect(replica.snapshot.players[1].properties[0].shield).toEqual([
    { points: 6, expiresRound: 4 },
  ]);
  armDebt(authority, 20000, 2);
  replica = reconnect(authority);
  submit(authority, replica, { type: "declareBankruptcy" });

  expect(
    replica.snapshot.events.filter(
      ({ kind }) => kind === "propertyShieldChanged" || kind === "assetTransferred",
    ),
  ).toMatchObject([
    {
      kind: "propertyShieldChanged",
      propertyId: CITY,
      reason: "ownershipChanged",
      shield: null,
      amount: 6,
    },
    { kind: "assetTransferred", propertyId: CITY, toSeat: null, holding: null },
  ]);
  for (const engine of [authority, replica.snapshot, reconnect(authority).snapshot]) {
    const heldCityIds = engine.players.flatMap(({ properties }) =>
      properties.map(({ propertyId }) => propertyId),
    );
    expect(heldCityIds).not.toContain(CITY);
  }
});
