import { expect, it } from "bun:test";
import { createClock } from "@sinonjs/fake-timers";
import { readPublicActions } from "@app/fx/public-actions";
import type { GameEngine } from "@dafung/core/engine/authority";
import { capitalSupplyOf } from "@dafung/core/engine/movement-flow";
import {
  armFirstTrend,
  armPhase,
  giveJinnang,
  grantProperty,
  pinDice,
  placePlayer,
} from "@dafung/core/engine/planter";
import { AUTO_ROLL_DELAY_MS } from "@dafung/core/engine/timings";
import { submissionMsg, type PlayerSubmission } from "@dafung/core/protocol/wire";
import { MAP } from "../../scripts/engine-helpers";
import { HeadlessPlayer } from "../../scripts/headless-player";
import { unownedRoute } from "../city-route";
import { openHeadlessTestRoom, openMemoryTestRoom } from "./headless-player-room";
import { loseAcceptedReceipt } from "./receipt-loss";
import { eventFrame, isReceipt } from "./seat-frames";

function prepareMarch(game: GameEngine) {
  armPhase(game, { round: 8, turnNumber: 24, activeIndex: 0, turnPhase: "AwaitingJinnang" });
  armFirstTrend(game, "急行千里");
  const { capitalIndex: capital, cash } = game.activePlayer;
  const start = game.board.at(capital - 3).index;
  const passed = game.board.at(capital - 2).index;
  const checkpoint = game.board.at(capital - 1);
  placePlayer(game, 0, start);
  grantProperty(game, 1, checkpoint.propertyId, 1);
  giveJinnang(game, 0, ["急行令", "寻宝"]);
  giveJinnang(game, 1, ["半路杀出"]);
  game.gainSkill(0, "jixing");
  pinDice(game, "march", [1]);
  return {
    capital,
    cash,
    passed,
    checkpoint: checkpoint.index,
    supply: capitalSupplyOf(game, game.activePlayer).supply,
  };
}

async function openMemoryMarch() {
  const time = createClock(10_000);
  const room = await openMemoryTestRoom(prepareMarch, {
    clock: {
      now: () => time.now,
      setTimeout: time.setTimeout,
      clearTimeout: (id) => time.clearTimeout(id as ReturnType<typeof time.setTimeout>),
    },
  });
  return { ...room, advance: (ms: number) => time.tickAsync(ms) };
}

it.each(["单机", "联机"])(
  "%s急行千里重发急行令和结束出牌，拦检归座放行后只回都补给一次",
  async (mode) => {
    const room =
      mode === "单机" ? await openMemoryMarch() : await openHeadlessTestRoom([], prepareMarch);
    const disconnect = "restart" in room ? room.restart : room.disconnect;
    const { capital, cash, passed, checkpoint, supply } = room.scenario!;
    const players = [0, 1].map((seat) => new HeadlessPlayer(room.id, seat));
    const [actor, owner] = players;
    try {
      let wires = await Promise.all(players.map(room.connect));
      expect(actor.act({ type: "selectCard", handIndex: 0 }).status).toBe("draft");
      for (const type of ["confirm", "pass"] as const) {
        const saved = await loseAcceptedReceipt(room, wires, () => actor.act({ type }));
        wires = await Promise.all(players.map(room.connect));
        expect(await actor.readUntil(isReceipt, "重发原指令")).toEqual(saved);
        expect(actor.view.snapshot.turnPhase).toBe(type === "confirm" ? "AwaitingJinnang" : "Roll");
        expect(actor.view.snapshot.players[0].jinnangHand).toEqual(["寻宝"]);
        expect(owner.view.snapshot.jinnangDiscard).toEqual(["急行令"]);
      }
      await room.advance(AUTO_ROLL_DELAY_MS + 1);
      for (const player of players) {
        const { events } = await player.readUntil(eventFrame("reactionOpened"), "抵达拦检城");
        expect(events.filter((event) => event.kind === "diceRolled")).toMatchObject([
          { seat: 0, die: 1, trendBonus: 1, totalSteps: 5 },
        ]);
      }
      disconnect();
      await Promise.all(players.map(room.connect));
      for (const player of players) {
        const { pendingReaction, lastMove, players: seats } = player.view.snapshot;
        expect(pendingReaction!.view).toMatchObject({
          kind: "march",
          die: 1,
          totalSteps: 5,
          tileIndex: checkpoint,
        });
        expect(lastMove!.traversed).toEqual([passed, checkpoint]);
        expect(seats[0].cash).toBe(cash);
        expect(player.view.reaction!.canRespond).toBe(player === owner);
      }
      expect(owner.act({ type: "pass" }).status).toBe("submitted");
      for (const player of players) {
        const { events } = await player.readUntil(eventFrame("capitalHalt"), "放行回都");
        expect(events.filter((event) => event.kind === "capitalHalt")).toMatchObject([
          { seat: 0, tileIndex: capital, path: { traversed: [passed, checkpoint, capital] } },
        ]);
        expect(events.some(({ kind }) => kind === "diceRolled")).toBe(false);
        expect(
          events.filter((event) => event.kind === "cashChanged" && event.reason === "supply"),
        ).toMatchObject([{ seat: 0, delta: supply }]);
      }
      disconnect();
      await Promise.all(players.map(room.connect));
      for (const player of players) {
        const { players: seats, pendingReaction, turnNumber, activeIndex } = player.view.snapshot;
        expect(seats[0]).toMatchObject({ position: capital, cash: cash + supply });
        expect(pendingReaction).toBeNull();
        expect([turnNumber, activeIndex]).toEqual([25, 1]);
        const groups = readPublicActions(player.view.snapshot, MAP.board, turnNumber - 1);
        const marches = groups
          .flatMap(({ actions }) => actions)
          .map(({ march }) => march)
          .filter(Boolean);
        expect(marches).toMatchObject([
          {
            die: 1,
            totalSteps: 5,
            arrival: { tileIndex: capital, walked: 3, capitalHalt: true },
            bonuses: [
              { kind: "jinnang", steps: 2 },
              { kind: "skill", steps: 1 },
              { kind: "trend", steps: 1 },
            ],
          },
        ]);
      }
    } finally {
      await room.close();
    }
  },
);

it("按张提交无目标锦囊与结束出牌，两席观察行军途经己城不摸牌", async () => {
  const room = await openHeadlessTestRoom([], (engine) => {
    giveJinnang(engine, 0, ["横征暴敛", "识破诡计", "横征暴敛"]);
    const [start, first, second, end] = unownedRoute(engine, 4);
    placePlayer(engine, 0, start.index);
    grantProperty(engine, 0, first.propertyId, 1);
    grantProperty(engine, 0, second.propertyId, 1);
    pinDice(engine, "march", [3]);
    return [start, first, second, end];
  });
  const [start, first, second, end] = room.scenario!;
  const actor = new HeadlessPlayer(room.id, 0);
  const peer = new HeadlessPlayer(room.id, 1);
  try {
    const actorWire = await room.connect(actor);
    const peerWire = await room.connect(peer);
    const firstPoint = actor.view.decisionPoint!;
    const cash = actor.view.snapshot.players.map((player) => player.cash);
    expect(actor.view.decisionOptions?.kind).toBe("playJinnang");
    expect(actor.view.snapshot.choices).toMatchObject([
      { id: "横征暴敛", handIndex: 0, available: true },
      { id: "识破诡计", handIndex: 1, available: false, reason: "仅可在应答时打出" },
      { id: "横征暴敛", handIndex: 2, available: true },
      { id: "pass", available: true },
    ]);
    expect(peer.view.decisionOptions).toBeUndefined();
    const forged: PlayerSubmission = {
      roomId: room.id,
      seat: 1,
      submissionId: "越席出牌",
      decisionPoint: firstPoint,
      cmd: { type: "useJinnang", cardId: "横征暴敛", handIndex: 2 },
    };
    peerWire.sendRaw(submissionMsg(forged));
    expect(await peer.readUntil(isReceipt, "越席拒绝")).toMatchObject({
      outcome: "rejected",
      reasonCode: "wrongSeat",
    });
    expect(actor.act({ type: "selectCard", handIndex: 2 })).toEqual({ status: "draft" });
    expect(actor.view.jinnang).toMatchObject({ selectedHandIndex: 2, confirmAction: "playCard" });
    expect(actor.act({ type: "confirm" })).toEqual({ status: "submitted" });
    expect(await actor.readUntil(isReceipt, "出牌回执")).toMatchObject({ outcome: "accepted" });
    await room.advance(1);
    for (const player of [actor, peer]) {
      const batch = await player.readUntil(eventFrame("jinnangAnnounced"), "出牌事件");
      expect(batch.decisionOptions).toEqual(player.view.decisionOptions);
      expect(player.view.snapshot.players.map((seat) => seat.cash)).toEqual([
        cash[0] + 40,
        cash[1] - 20,
        cash[2] - 20,
      ]);
    }
    expect(actor.view.snapshot.players[0].jinnangHand).toEqual(["横征暴敛", "识破诡计"]);
    expect(peer.view.snapshot.players[0]).toMatchObject({ jinnangHand: [], jinnangHandCount: 2 });
    const nextPoint = actor.view.decisionPoint;
    expect(nextPoint).not.toBe(firstPoint);
    expect(actor.view.jinnang?.canPass).toBe(true);
    actorWire.sendRaw(submissionMsg({ ...forged, seat: 0, submissionId: "旧出牌步骤" }));
    expect(await actor.readUntil(isReceipt, "过期拒绝")).toMatchObject({
      outcome: "rejected",
      reasonCode: "staleDecisionPoint",
    });
    expect(actor.view.decisionPoint).toBe(nextPoint);
    expect(actor.act({ type: "pass" })).toEqual({ status: "submitted" });
    expect(await actor.readUntil(isReceipt, "结束出牌回执")).toMatchObject({ outcome: "accepted" });
    await room.advance(1);
    for (const player of [actor, peer]) {
      await player.readUntil(
        (message) =>
          message.type === "events" &&
          message.events.some(
            (event) => event.kind === "jinnangPhaseResumed" && event.turnPhase === "Roll",
          ),
        "结束出牌事件",
      );
      expect(player.view.decisionPoint).toBeNull();
    }
    actorWire.sendRaw('{"type":"cmd","cmd":{"type":"rollAndMove"},"requestId":100}');
    expect(await actor.readUntil((message) => message.type === "error", "裸掷骰拒绝")).toEqual({
      type: "error",
      error: "expected {type:'submit',submission:...}",
    });
    expect(actor.view.snapshot.players[0].position).toBe(start.index);

    await room.advance(AUTO_ROLL_DELAY_MS);
    for (const player of [actor, peer]) {
      const batch = await player.readUntil(eventFrame("marchArrived"), "行军到达事件");
      expect(batch.events).toContainEqual(
        expect.objectContaining({ kind: "diceRolled", seat: 0, die: 3 }),
      );
      expect(batch.events).toContainEqual(
        expect.objectContaining({
          kind: "marchArrived",
          seat: 0,
          tileIndex: end.index,
          path: expect.objectContaining({ traversed: [first.index, second.index, end.index] }),
        }),
      );
      expect(batch.events.some((event) => event.kind === "jinnangDrawn")).toBe(false);
      expect(player.view.snapshot.players[0].jinnangHandCount).toBe(2);
      expect(player.view.snapshot.players[0].position).toBe(end.index);
      expect(player.view.snapshot.turnPhase).toBe("AwaitingDecision");
    }
  } finally {
    actor.close();
    peer.close();
    await room.close();
  }
});

it("最后一张可出牌结算后失联，恢复原回执并由房间继续起摇", async () => {
  const room = await openHeadlessTestRoom([], (engine) => {
    giveJinnang(engine, 0, ["横征暴敛", "识破诡计"]);
    return engine.players[0].capitalIndex;
  });
  const actor = new HeadlessPlayer(room.id, 0);
  const peer = new HeadlessPlayer(room.id, 1);
  try {
    const actorWire = await room.connect(actor);
    const peerWire = await room.connect(peer);
    const receipt = await loseAcceptedReceipt(
      room,
      [actorWire, peerWire],
      () => {
        actor.act({ type: "selectCard", handIndex: 0 });
        return actor.act({ type: "confirm" });
      },
      1000,
    );

    room.restart();
    await room.connect(actor);
    await room.connect(peer);
    expect(await actor.readUntil(isReceipt, "原回执")).toEqual(receipt);
    expect(actor.view.snapshot.turnPhase).toBe("Roll");
    expect(actor.view.decisionPoint).toBeNull();
    expect(actor.view.snapshot.players[0].jinnangHand).toEqual(["识破诡计"]);
    expect(peer.view.snapshot.players[0].jinnangHandCount).toBe(1);
    expect(peer.view.snapshot.jinnangDiscard).toEqual(["横征暴敛"]);

    await room.advance(AUTO_ROLL_DELAY_MS + 2);
    for (const player of [actor, peer]) {
      await player.readUntil(
        (message) =>
          message.type === "events" &&
          message.events.some((event) => event.kind === "diceRolled" && event.seat === 0),
        "恢复后的自动起摇",
        500,
      );
      expect(player.view.snapshot.players[0].position).not.toBe(room.scenario!);
    }
  } finally {
    actor.close();
    peer.close();
    await room.close();
  }
});
