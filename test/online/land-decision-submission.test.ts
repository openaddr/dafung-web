import { expect, it } from "bun:test";
import type { GameEngine } from "@dafung/core/engine/authority";
import {
  armFirstTrend,
  armPhase,
  grantProperty,
  pinDice,
  placePlayer,
  setCash,
  setDefense,
  setJinnangPiles,
} from "@dafung/core/engine/planter";
import { AUTO_ROLL_DELAY_MS } from "@dafung/core/engine/timings";
import {
  submissionMsg,
  type EventBatchMsg,
  type PlayerSubmission,
} from "@dafung/core/protocol/wire";
import { HeadlessPlayer } from "../../scripts/headless-player";
import { unownedRoute } from "../city-route";
import { openHeadlessTestRoom, type TestRoom } from "./headless-player-room";
import { isReceipt } from "./seat-frames";

function prepareMarches(engine: GameEngine, cash: number, level: number) {
  // 所有席位已满五技，跨轮时能直接观察地产落格后的交接。
  for (const seat of engine.players.keys()) {
    for (const skill of ["yingzi", "yuli", "shengougolei", "delongwangshu", "chubianbujing"])
      engine.gainSkill(seat, skill);
  }
  setCash(engine, 0, cash);
  const [generalFrom, passed, own] = unownedRoute(
    engine,
    3,
    ([, , tile]) => engine.catalog.get(tile.propertyId)!.tier === "名",
  );
  grantProperty(engine, 1, own.propertyId, level);
  setDefense(engine, 1, own.propertyId, 7);
  const [buyerFrom, buy] = unownedRoute(
    engine,
    2,
    ([, tile]) => tile !== passed && engine.catalog.get(tile.propertyId)!.tier === "县",
  );
  const [nextFrom, first, second, skip] = unownedRoute(engine, 4, (route) => !route.includes(buy));
  placePlayer(engine, 0, buyerFrom.index);
  placePlayer(engine, 1, generalFrom.index);
  placePlayer(engine, 2, nextFrom.index);
  setJinnangPiles(engine, [], []);
  armPhase(engine, { round: 8 });
  armFirstTrend(engine, "开疆拓土");
  pinDice(engine, "march", [1, 2, 3]);
  return { buyerFrom, buy, generalFrom, passed, own, nextFrom, first, second, skip };
}

async function march(
  room: TestRoom,
  players: HeadlessPlayer[],
  mover: HeadlessPlayer,
  from: number,
  traversed: number[],
): Promise<EventBatchMsg[]> {
  if (mover.view.snapshot.turnPhase === "AwaitingJinnang") {
    expect(mover.act({ type: "pass" })).toEqual({ status: "submitted" });
    expect(await mover.readUntil(isReceipt, "结束出牌回执")).toMatchObject({ outcome: "accepted" });
  }
  await room.advance(AUTO_ROLL_DELAY_MS + 2);
  const tileIndex = traversed.at(-1)!;
  const batches = await Promise.all(
    players.map((player) =>
      player.readUntil(
        (message): message is EventBatchMsg =>
          message.type === "events" &&
          message.events.some(
            (event) => event.kind === "marchArrived" && event.seat === mover.seat,
          ),
        "行军落格",
      ),
    ),
  );
  for (const batch of batches) {
    expect(batch.events).toContainEqual(
      expect.objectContaining({
        kind: "marchArrived",
        tileIndex,
        path: expect.objectContaining({ from, traversed }),
      }),
    );
  }
  return batches;
}

async function observeNextTurn(
  room: TestRoom,
  players: HeadlessPlayer[],
  turn: number,
  seat: number,
) {
  await room.advance(1);
  for (const player of players) {
    await player.readUntil(
      (message) =>
        message.type === "events" &&
        message.events.some((event) => event.kind === "turnStarted" && event.turn === turn),
      "换席",
    );
    expect(player.view.snapshot).toMatchObject({
      activeIndex: seat,
      turnNumber: turn,
      pendingLand: null,
    });
  }
}

it("开疆拓土买县城后跨轮归座重发只付一次、只领一次，城防升级和放弃均不领", async () => {
  const room = await openHeadlessTestRoom([], (engine) => prepareMarches(engine, 6500, 1));
  const { buyerFrom, buy, generalFrom, passed, own, nextFrom, first, second, skip } =
    room.scenario!;
  const buyer = new HeadlessPlayer(room.id, 0);
  const general = new HeadlessPlayer(room.id, 1);
  const next = new HeadlessPlayer(room.id, 2);
  const players = [buyer, general, next];
  try {
    const [buyerSocket, guestSocket] = await Promise.all(players.map(room.connect));
    await march(room, players, buyer, buyerFrom.index, [buy.index]);
    expect(buyer.view.decisionOptions).toEqual({
      kind: "landDecision",
      landing: { kind: "PropertyAvailable", propertyId: buy.propertyId, tileIndex: buy.index },
      expansionCash: 500,
      options: [
        { command: "buyProperty", label: "购地", available: true, cost: 1500 },
        { command: "endDecision", label: "不取", available: true, cost: 0 },
      ],
    });
    expect(general.view.decisionPoint).toBeNull();
    expect(general.view.decisionOptions).toBeUndefined();
    const purchase = {
      roomId: room.id,
      seat: 0,
      submissionId: "购地测试",
      decisionPoint: buyer.view.decisionPoint!,
      cmd: { type: "buyProperty" },
    } satisfies PlayerSubmission;
    guestSocket.sendRaw(submissionMsg({ ...purchase, seat: 1 }));
    expect(await general.readUntil(isReceipt, "越席拒绝")).toMatchObject({
      outcome: "rejected",
      reasonCode: "wrongSeat",
    });
    buyerSocket.sendRaw(
      submissionMsg({ ...purchase, submissionId: "错误动作", cmd: { type: "upgradeProperty" } }),
    );
    expect(await buyer.readUntil(isReceipt, "错误动作拒绝")).toMatchObject({
      outcome: "rejected",
      reasonCode: "invalidCandidate",
    });
    buyerSocket.sendRaw('{"type":"cmd","cmd":{"type":"buyProperty"},"requestId":100}');
    expect(await buyer.readUntil((message) => message.type === "error", "旧入口拒绝")).toEqual({
      type: "error",
      error: "expected {type:'submit',submission:...}",
    });
    expect(buyer.view.decisionPoint).toBe(purchase.decisionPoint);

    expect(buyer.act({ type: "chooseLand", command: "buyProperty" })).toEqual({
      status: "submitted",
    });
    const bought = await buyer.readUntil(isReceipt, "购地回执");
    expect(bought.outcome).toBe("accepted");
    await observeNextTurn(room, players, 2, 1);
    for (const player of players) {
      // 末席付清 1500 后领一次 500 两，再领守城收益 75 两。
      expect(player.view.snapshot.players[0]).toMatchObject({ position: buy.index, cash: 5575 });
      expect(player.view.snapshot.round).toBe(9);
      expect(player.view.snapshot.trend!.expansion![0].rewardedCity).toBe(buy.propertyId);
      expect(player.view.snapshot.players[0].properties).toContainEqual(
        expect.objectContaining({ propertyId: buy.propertyId, level: 1, defense: 40 }),
      );
    }
    buyer.close();
    await buyerSocket.waitClosed(1000);
    const recoveredSocket = await room.connect(buyer);
    recoveredSocket.sendRaw(
      submissionMsg({ ...purchase, submissionId: bought.submissionId }, bought.requestId),
    );
    expect(await buyer.readUntil(isReceipt, "重发原购地回执")).toEqual(bought);
    recoveredSocket.sendRaw(submissionMsg({ ...purchase, submissionId: "迟到购地" }));
    expect(await buyer.readUntil(isReceipt, "已结束的城池决策拒绝")).toMatchObject({
      outcome: "rejected",
      reasonCode: "staleDecisionPoint",
    });
    expect(buyer.view.snapshot.players[0].cash).toBe(5575);

    await march(room, players, general, generalFrom.index, [passed.index, own.index]);
    expect(general.view.decisionOptions).toEqual({
      kind: "landDecision",
      landing: { kind: "OwnProperty", propertyId: own.propertyId, tileIndex: own.index },
      expansionCash: 0,
      options: [
        { command: "upgradeProperty", label: "城防升级", available: true, cost: 0 },
        { command: "endDecision", label: "放弃", available: true, cost: 0 },
      ],
    });
    const generalCash = general.view.snapshot.players[1].cash;
    expect(general.act({ type: "chooseLand", command: "upgradeProperty" })).toEqual({
      status: "submitted",
    });
    expect(await general.readUntil(isReceipt, "城防升级回执")).toMatchObject({
      outcome: "accepted",
    });
    await observeNextTurn(room, players, 3, 2);
    for (const player of players) {
      expect(player.view.snapshot.players[1]).toMatchObject({
        position: own.index,
        cash: generalCash,
      });
      expect(player.view.snapshot.players[1].properties).toContainEqual(
        expect.objectContaining({ propertyId: own.propertyId, level: 2, defense: 7 }),
      );
    }

    await march(room, players, next, nextFrom.index, [first.index, second.index, skip.index]);
    const nextCash = next.view.snapshot.players[2].cash;
    expect(next.act({ type: "chooseLand", command: "endDecision" })).toEqual({
      status: "submitted",
    });
    expect(await next.readUntil(isReceipt, "不取回执")).toMatchObject({ outcome: "accepted" });
    await observeNextTurn(room, players, 4, 0);
    for (const player of players) {
      expect(player.view.snapshot.trend!.expansion!.map((s) => s.rewardedCity)).toEqual([
        buy.propertyId,
        null,
        null,
      ]);
      expect(player.view.snapshot.players[2]).toMatchObject({
        position: skip.index,
        cash: nextCash,
      });
      expect(player.view.snapshot.players[2].properties).not.toContainEqual(
        expect.objectContaining({ propertyId: skip.propertyId }),
      );
    }
  } finally {
    for (const player of players) player.close();
    await room.close();
  }
});

it("开疆拓土奖励不能抵城价，银两不足自动不取，己城满级自动结束，均直接换席", async () => {
  const room = await openHeadlessTestRoom([], (engine) => prepareMarches(engine, 1499, 4));
  const { buyerFrom, buy, generalFrom, passed, own } = room.scenario!;
  const buyer = new HeadlessPlayer(room.id, 0);
  const general = new HeadlessPlayer(room.id, 1);
  const players = [buyer, general];
  try {
    await Promise.all(players.map(room.connect));
    const withoutCash = await march(room, players, buyer, buyerFrom.index, [buy.index]);
    for (const [index, batch] of withoutCash.entries()) {
      expect(batch.events).toContainEqual(
        expect.objectContaining({
          kind: "propertyRejected",
          propertyId: buy.propertyId,
          reason: "insufficient-cash",
        }),
      );
      expect(batch.decisionOptions).toBeUndefined();
      expect(players[index].view.snapshot).toMatchObject({
        activeIndex: 1,
        turnNumber: 2,
        pendingLand: null,
      });
      expect(players[index].view.snapshot.players[0].cash).toBe(1499);
    }

    const fullLevel = await march(room, players, general, generalFrom.index, [
      passed.index,
      own.index,
    ]);
    for (const [index, batch] of fullLevel.entries()) {
      expect(batch.events).toContainEqual(
        expect.objectContaining({
          kind: "propertyRejected",
          propertyId: own.propertyId,
          reason: "maxed",
        }),
      );
      expect(batch.decisionOptions).toBeUndefined();
      const { snapshot } = players[index].view;
      expect(snapshot).toMatchObject({ activeIndex: 2, turnNumber: 3, pendingLand: null });
      expect(snapshot.players[1].properties).toContainEqual(
        expect.objectContaining({ propertyId: own.propertyId, level: 4, defense: 7 }),
      );
    }
  } finally {
    for (const player of players) player.close();
    await room.close();
  }
});
