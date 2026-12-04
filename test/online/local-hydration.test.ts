import { submitCapitalForSetup } from "./room-capitals";
import { RoomRegistry } from "@dafung/core/room/room";
import type { RoomRecord } from "@dafung/core/room/room-record";
import { createClock } from "@sinonjs/fake-timers";
import { AUTO_ROLL_DELAY_MS } from "@dafung/core/engine/timings";
import {
  armHero,
  armPhase,
  giveJinnang,
  giveTreasureFromDeck,
  grantProperty,
  pinDice,
  placePlayer,
  setCash,
  setDefense,
  setStamina,
} from "@dafung/core/engine/planter";
import type { GameCommand, GameEngine } from "@dafung/core/engine/authority";
import {
  applySeatEventBatch,
  appendSeatReplicaLog,
  hydrateSeatReplica,
  type SeatReplica,
} from "@dafung/core/protocol/seat-replica";
import type { SeatSnapshot } from "@dafung/core/protocol/seat-record";
import { PlayerCommandOutbox } from "@dafung/core/protocol/player-command-outbox";
import { SeatInteraction } from "@dafung/core/protocol/seat-interaction";
import { seatDecisionPointOf } from "@dafung/core/room/player-submissions";
import { assembleDownlinkShot, projectSeatSummary } from "@dafung/core/room/seat-projection";
import {
  dispatchInbound,
  type EventBatchMsg,
  type PlayerCommand,
  type SeatDecision,
  type ServerMsg,
  type SubmissionResultMsg,
} from "@dafung/core/protocol/wire";
import { expect, it } from "bun:test";
import { MAP } from "../../scripts/engine-helpers";
import { HeadlessLobby } from "../../scripts/headless-lobby";
import { HeadlessPlayer } from "../../scripts/headless-player";
import { LocalController } from "../../apps/client/src/app/controllers/local";
import { useGameStore } from "../../apps/client/src/app/store/gameStore";
import { useNetStore } from "../../apps/client/src/app/store/netStore";
import { startProductionRoomServer } from "./headless-player-room";

// 下行合并拍的宏任务屏障;只等已排定的 0ms flush,不等待演出或业务窗口。
const downlinkTurn = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** 日志尾段与对局状态、房间元数据分别验证。 */
const stateFrameTypes = (messages: readonly ServerMsg[]) =>
  messages.filter(({ type }) => type !== "gameLog").map(({ type }) => type);

const levyOpening = { seed: 478, mapId: "guanzhong", guohao: "魏" };
type LevySeat = Pick<HeadlessPlayer, "view" | "act">;

function chooseFirstCapital(player: LevySeat): number {
  const capital = player.view.capital!.options[0].tileIndex;
  expect(player.act({ type: "selectCapital", tileIndex: capital }).status).toBe("draft");
  expect(player.act({ type: "confirm" }).status).toBe("submitted");
  return capital;
}

function levySeatState({ snapshot }: LevySeat["view"]) {
  const { players, pendingReaction, jinnangDiscard, turnPhase } = snapshot;
  return {
    players: players.map(({ cash, jinnangHand, jinnangHandCount }) => ({
      cash,
      jinnangHand,
      jinnangHandCount,
    })),
    jinnangDiscard,
    turnPhase,
    reaction: pendingReaction === null ? null : { ...pendingReaction.view, windowMs: undefined },
  };
}

function answerLevy(player: LevySeat) {
  const { view } = player;
  const { decisionOptions, snapshot } = view;
  expect(snapshot.pendingReaction?.view).toMatchObject({
    cardId: "横征暴敛",
    targets: { kind: "seat", ids: [0] },
  });
  expect(decisionOptions).toMatchObject({
    kind: "respondReaction",
    playable: [{ cardId: "识破诡计", handIndex: 0 }],
  });
  expect(snapshot.players[0].jinnangHand[0]).toBe("识破诡计");
  expect(snapshot.players[1].jinnangHand).toEqual([]);
  expect(snapshot.players[1].jinnangHandCount).toBeGreaterThan(0);
  expect(player.act({ type: "selectCard", handIndex: 0 }).status).toBe("draft");
  expect(player.act({ type: "confirm" }).status).toBe("submitted");
  return { ...levySeatState(view), decisionOptions };
}

async function localLevy() {
  const initialSeats: number[] = [];
  const unsubscribe = useGameStore.subscribe((state, previous) => {
    if (state.snapshot !== previous.snapshot && state.snapshot) initialSeats.push(state.viewSeat);
  });
  const controller = new LocalController(MAP, {
    seats: [
      { name: "诸侯1", isBot: false, guohao: levyOpening.guohao },
      { name: "诸侯2", isBot: true },
    ],
    seed: levyOpening.seed,
    mapId: levyOpening.mapId,
    botStepMs: 0,
  });
  unsubscribe();
  try {
    const player: LevySeat = {
      get view() {
        return controller.seatView;
      },
      act: (intent) => controller.dispatchIntent(intent),
    };
    expect(initialSeats).toEqual([0]);
    expect(controller.autoPilotOn).toBe(false);
    expect(useGameStore.getState().snapshot).toBe(controller.seatSnapshot);
    const before = controller.seatSnapshot!.phase;
    const capital = chooseFirstCapital(player);
    expect(controller.seatSnapshot!.phase).toBe(before);
    await downlinkTurn();
    expect(controller.seatSnapshot!.phase).toBe("Playing");
    expect(controller.seatSnapshot!.players[0]!.capitalIndex).toBe(capital);
    expect(useGameStore.getState().snapshot).toBe(controller.seatSnapshot);
    expect(controller.viewSeat).toBe(0);
    expect(useNetStore.getState().roomId).toBe("");

    expect(useGameStore.getState().interactive).toBe(true);
    const opened = answerLevy(player);
    expect(useGameStore.getState().interactive).toBe(false);
    await downlinkTurn();
    return { capital, opened, settled: levySeatState(player.view) };
  } finally {
    controller.destroy();
    useGameStore.getState().reset();
  }
}

async function onlineLevy() {
  const server = await startProductionRoomServer({ botStepMs: 0 });
  let host: HeadlessLobby | undefined;
  try {
    host = await HeadlessLobby.createRoom(server.base, {
      seats: 2,
      bot: "1",
      seed: levyOpening.seed,
      guohao: levyOpening.guohao,
    });
    await host.pickMap(levyOpening.mapId);
    await host.startGame();
    const player = new HeadlessPlayer(host.room.roomId, host.room.seat);
    await player.connect(host.connection);
    const capital = chooseFirstCapital(player);
    await player.readUntil(
      (frame) =>
        frame.type === "events" &&
        frame.events.some(
          (event) =>
            event.kind === "reactionOpened" &&
            event.view.kind === "jinnang" &&
            event.view.cardId === "横征暴敛",
        ),
      "bot 宣布横征暴敛",
    );
    expect(player.view.snapshot.players[0].capitalIndex).toBe(capital);
    const opened = answerLevy(player);
    expect(
      await host.connection.waitFor<SubmissionResultMsg>(
        (frame) => frame.type === "submissionResult" && frame.requestId === 2,
        "识破诡计回执",
        5_000,
      ),
    ).toMatchObject({ outcome: "accepted" });
    const settlement = await player.readUntil(
      (frame): frame is EventBatchMsg =>
        frame.type === "events" &&
        frame.events.some((event) => event.kind === "jinnangVoided" && event.cardId === "横征暴敛"),
      "识破横征暴敛的结算",
    );
    expect(settlement.events).toContainEqual(
      expect.objectContaining({
        kind: "jinnangVoided",
        seat: 0,
        result: { kind: "whole", userSeat: 1, verdict: "voided" },
      }),
    );
    return { capital, opened, settled: levySeatState(player.view) };
  } finally {
    host?.close();
    await server.close();
  }
}

it("安卓单机与生产 WebSocket 同局选都、按张识破及结算逐步一致", async () => {
  const local = await localLevy();
  const online = await onlineLevy();
  expect(local).toEqual(online);
  expect(local.settled.reaction).toBeNull();
  expect(local.settled.jinnangDiscard).toContain("识破诡计");
  expect(local.settled.players[0].jinnangHand).not.toContain("识破诡计");
  expect(local.settled.players[0].cash).toBe(local.opened.players[0].cash);
  expect(local.settled.players[1].jinnangHand).toEqual([]);
}, 10_000);

async function playingRoom(
  beforeConnect?: (engine: GameEngine) => void,
  { seatCount = 2, observeSeat = 0 } = {},
) {
  const records = new Map<string, RoomRecord>();
  const clock = createClock();
  const registry = new RoomRegistry(
    {
      save: (record) => {
        records.set(record.roomId, structuredClone(record));
      },
      load: (id) => records.get(id) ?? null,
      remove: (id) => {
        records.delete(id);
      },
      exists: (id) => records.has(id),
      listIds: () => [...records.keys()],
    },
    undefined,
    undefined,
    {
      clock: {
        now: () => clock.now,
        setTimeout: clock.setTimeout,
        clearTimeout: (id) => clock.clearTimeout(id as ReturnType<typeof clock.setTimeout>),
      },
    },
  );
  const { room, token } = registry.createRoom({
    seatCount,
    botIdx: new Set(),
    hostConfig: { seed: 1 },
  });
  const tokens = [token];
  for (let seat = 1; seat < seatCount; seat++) tokens.push(registry.joinSeat(room.roomId).token);
  registry.setMap(room.roomId, "guanzhong", token, new Set(["guanzhong"]));
  await registry.startGame(room.roomId, token, undefined, () => MAP);
  const engine = room.engine!;
  while (engine.phase === "Setup") {
    await submitCapitalForSetup(
      registry,
      room.roomId,
      engine.currentSetupPlayerIndex,
      engine.offeredCapitals.find(
        (index) => (index < 9 || index > 15) && engine.board.at(index).event !== "hero",
      )!,
    );
  }
  await registry.applyCommand(room.roomId, { type: "useJinnang", cardId: null });
  if (beforeConnect) beforeConnect(engine);
  let replicaState: SeatReplica | null = null;
  const replica = (): SeatReplica => {
    if (replicaState === null) throw new Error("单机测试座位尚未收到摘要");
    return replicaState;
  };
  const messages: ServerMsg[] = [];
  const connect = () =>
    registry.connectSeat(room.roomId, observeSeat, tokens[observeSeat], {
      seat: observeSeat,
      open: true,
      send: (raw) => {
        const message = JSON.parse(raw) as ServerMsg;
        messages.push(message);
        if (message.type === "snapshot") replicaState = hydrateSeatReplica(message);
        if (message.type === "events") applySeatEventBatch(replica(), message);
        if (message.type === "gameLog") appendSeatReplicaLog(replica(), message);
      },
    });
  connect();
  const broadcast = () => registry.transportBroadcast(room.roomId);
  broadcast();
  await downlinkTurn();
  messages.length = 0;
  const sendCommand = async (
    cmd: PlayerCommand,
    seat = 0,
    decisionPoint = seatDecisionPointOf(room, seat),
  ) => {
    messages.length = 0;
    const outbox = new PlayerCommandOutbox();
    const frame = outbox.encode(cmd, room.roomId, seat, decisionPoint);
    let rejectReason: string | null = null;
    const result = await dispatchInbound(
      frame,
      {
        submit: (submission) => registry.submitFromSeat(room.roomId, seat, submission, broadcast),
      },
      {
        sendCommandResult: (raw) => {
          const receipt: ServerMsg = JSON.parse(raw);
          if (receipt.type === "submissionResult" && receipt.outcome === "rejected")
            rejectReason = receipt.reason;
        },
      },
    );
    await downlinkTurn();
    if (rejectReason !== null) return { ok: false, reason: "rejected", message: rejectReason };
    return result;
  };
  return {
    registry,
    room,
    token,
    engine,
    replica,
    messages,
    connect,
    broadcast,
    sendCommand,
    records,
    clock,
  };
}

it("连环计经真实下行进入和取消目标段，提交合法整组才消耗并结算", async () => {
  const { registry, room, token, engine, replica, messages, sendCommand } = await playingRoom(
    (authority) => {
      for (let seat = 0; seat < 4; seat++) {
        giveJinnang(authority, seat, seat === 0 ? ["连环计"] : []);
        setCash(authority, seat, 5000);
      }
      armPhase(authority, { phase: "Playing", turnPhase: "AwaitingJinnang", activeIndex: 0 });
      pinDice(authority, "duel", [6, 1]);
    },
    { seatCount: 4 },
  );
  async function submit(fields: { targets?: number[]; cancel?: boolean } = {}, accepted = true) {
    const cmd: GameCommand = { type: "useJinnang", cardId: "连环计", handIndex: 0, ...fields };
    expect((await sendCommand(cmd)).ok).toBe(accepted);
    expect(replica().snapshot.pendingJinnang).toEqual(engine.pendingJinnang);
    expect(replica().snapshot.players[0].jinnangHand).toEqual(engine.players[0].jinnangHand);
    expect(replica().snapshot.turnPhase).toBe(engine.turnPhase);
    if (accepted && engine.turnPhase === "AwaitingJinnang") {
      expect(messages.map(({ type }) => type)).toEqual(["events"]);
    }
  }
  const candidates = () =>
    replica().snapshot.choices.flatMap((o) =>
      o.available && o.targetSeat != null ? [o.targetSeat] : [],
    );
  try {
    await submit();
    expect(candidates()).toEqual([1, 2, 3]);
    await submit({ cancel: true });
    expect(replica().snapshot.pendingJinnang).toBeNull();
    expect(replica().snapshot.turnPhase).toBe("AwaitingJinnang");
    expect(replica().snapshot.players[0].jinnangHand).toEqual(["连环计"]);
    await submit();
    for (const targets of [[1], [1, 1], [1, 0]]) {
      await submit({ targets }, false);
      expect(candidates()).toEqual([1, 2, 3]);
    }
    expect(replica().snapshot.players[0].jinnangHand).toEqual(["连环计"]);
    expect(replica().snapshot.turnPhase).toBe("AwaitingJinnang");
    expect(replica().snapshot.players.map((p) => p.cash)).toEqual([5000, 5000, 5000, 5000]);
    await submit({ targets: [2, 1] });
    expect(replica().snapshot.pendingJinnang).toBeNull();
    expect(replica().snapshot.turnPhase).toBe("Roll");
    expect(replica().snapshot.players[0].jinnangHand).toEqual([]);
    expect(replica().snapshot.players.map((p) => p.cash)).toEqual([5000, 5000, 5000, 5000]);
    expect(replica().snapshot.players.map((p) => p.stamina)).toEqual([100, 100, 90, 100]);
    const events = messages.flatMap((message) => (message.type === "events" ? message.events : []));
    expect(events.filter((event) => event.kind === "duelResolved")).toHaveLength(1);
  } finally {
    registry.dismissRoom(room.roomId, token);
  }
});

it("目标锦囊进入反应窗，经房间拒绝错误应答后可重答", async () => {
  const { registry, room, token, engine, replica, messages, sendCommand, records } =
    await playingRoom((authority) => {
      giveJinnang(authority, 0, ["兵粮寸断"]);
      giveJinnang(authority, 1, ["识破诡计"]);
      armPhase(authority, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
    });
  try {
    const card = { type: "useJinnang", cardId: "兵粮寸断", handIndex: 0 } as const;
    expect(await sendCommand(card)).toEqual({ ok: true });
    expect(messages.map(({ type }) => type)).toEqual(["events"]);
    expect(messages[0]).toMatchObject({
      type: "events",
      events: [
        {
          kind: "jinnangTargetStepChanged",
          pendingJinnang: {
            cardId: card.cardId,
            handIndex: card.handIndex,
          },
        },
      ],
    });
    expect(replica().snapshot.pendingJinnang).toEqual({ cardId: card.cardId, handIndex: 0 });
    expect(await sendCommand({ ...card, targets: [1] })).toEqual({
      ok: true,
    });
    expect(replica().snapshot.pendingJinnang).toBeNull();
    expect(replica().snapshot.players[0].jinnangHand).toEqual([]);
    expect(replica().snapshot.turnPhase).toBe("AwaitingReaction");
    expect(engine.pendingReaction?.view.windowMs).toBe(30_000);
    expect(replica().snapshot.pendingReaction?.view).toMatchObject({
      kind: "jinnang",
      targets: { kind: "seat", ids: [1] },
      windowMs: 30_000,
    });
    const events = messages.flatMap((msg) => (msg.type === "events" ? msg.events : []));
    expect(events.map((ev) => ev.kind)).toEqual(["jinnangAnnounced", "reactionOpened"]);

    const respond = {
      type: "respondReaction",
      seat: 1,
      use: true,
      cardId: "识破诡计",
      handIndex: 0,
    } as const;
    const priorLog = records.get(room.roomId)!.snapshot!.log;
    const rejected = await sendCommand({ ...respond, handIndex: 1 }, 1);
    expect(rejected).toEqual({
      ok: false,
      reason: "rejected",
      message: "respondReaction:所选反应锦囊不在该位置",
    });
    const persisted = records.get(room.roomId)!;
    expect(persisted.snapshot!.log).toEqual(priorLog);
    expect(persisted.submissions.entries.at(-1)).toMatchObject({
      seat: 1,
      result: {
        outcome: "rejected",
        reasonCode: "invalidCandidate",
        reason: "respondReaction:所选反应锦囊不在该位置",
      },
    });
    expect(messages).toEqual([]);
    expect(replica().snapshot.pendingReaction?.answers).toEqual([]);

    expect(await sendCommand(respond, 1)).toEqual({ ok: true });
    expect(replica().snapshot.pendingReaction).toBeNull();
    expect(replica().snapshot.turnPhase).toBe("Roll");
  } finally {
    registry.dismissRoom(room.roomId, token);
  }
});

it("落到咸阳，真实下行将交易交给城主并可续行下一回合", async () => {
  const { registry, room, token, engine, replica, messages, broadcast, sendCommand } =
    await playingRoom(
      (authority) => {
        for (let seat = 0; seat < 4; seat++) giveJinnang(authority, seat, []);
        armPhase(authority, { phase: "Playing", turnPhase: "Roll", activeIndex: 3 });
        placePlayer(authority, 3, 9);
        grantProperty(authority, 0, "prop-xianyang", 2);
        giveTreasureFromDeck(authority, 0, 3);
        pinDice(authority, "march", [6]);
      },
      { seatCount: 4 },
    );
  try {
    await registry.applyCommand(room.roomId, { type: "rollAndMove" }, broadcast);
    await downlinkTurn();
    expect(stateFrameTypes(messages)).toEqual(["events"]);
    expect(engine.turnPhase).toBe("AwaitingTreasureOwner");
    expect(engine.decisionOwner).toBe(0);
    expect({
      phase: replica().snapshot.turnPhase,
      owner: replica().snapshot.decisionOwner,
      pendingLand: replica().snapshot.pendingLand,
      visitor: replica().snapshot.treasureVisitor,
      outcome: replica().snapshot.lastLandOutcome,
      cash: replica().snapshot.players.map((player) => player.cash),
    }).toEqual({
      phase: engine.turnPhase,
      owner: engine.decisionOwner,
      pendingLand: engine.pendingLand,
      visitor: engine.snapshot().treasureVisitor,
      outcome: projectSeatSummary(engine, 0).lastLandOutcome,
      cash: engine.players.map((player) => player.cash),
    });
    const turn = replica().snapshot.turnNumber;
    expect(await sendCommand({ type: "resolveTreasureOwner", action: { type: "skip" } })).toEqual({
      ok: true,
    });
    expect(replica().snapshot.turnNumber).toBe(turn + 1);
    expect(replica().snapshot.players).toEqual(projectSeatSummary(engine, 0).players);
    expect(replica().snapshot.turnPhase).toBe(engine.turnPhase);
    expect(replica().snapshot.decisionOwner).toBe(engine.decisionOwner);
    expect(replica().snapshot.treasureVisitor).toBeNull();
  } finally {
    registry.dismissRoom(room.roomId, token);
  }
});

it("落到无主城，事件批与重连摘要均可恢复购地抉择", async () => {
  const { registry, room, token, engine, replica, messages, connect, broadcast, sendCommand } =
    await playingRoom(
      (authority) => {
        for (let seat = 0; seat < 4; seat++) giveJinnang(authority, seat, []);
        armPhase(authority, { phase: "Playing", turnPhase: "Roll", activeIndex: 3 });
        placePlayer(authority, 3, 9);
        setCash(authority, 3, authority.catalog.get("prop-xianyang")!.purchasePrice + 200);
        pinDice(authority, "march", [6]);
      },
      { seatCount: 4, observeSeat: 3 },
    );
  try {
    const first = replica().snapshot;
    expect(first.lastLandOutcome).toBeNull();
    await registry.applyCommand(room.roomId, { type: "rollAndMove" }, broadcast);
    await downlinkTurn();
    expect(stateFrameTypes(messages)).toEqual(["events"]);
    const { snapshot: landed, decision } = replica();
    expect(landed.players[3].position).toBe(15);
    expect(landed.turnPhase).toBe("AwaitingDecision");
    expect(landed.pendingLand).toEqual({
      kind: "PropertyAvailable",
      propertyId: "prop-xianyang",
    });
    expect(landed.lastLandOutcome).toMatchObject({
      kind: "PropertyAvailable",
      propertyId: "prop-xianyang",
    });
    expect(decision.decisionOptions).toMatchObject({
      kind: "landDecision",
      options: [
        { command: "buyProperty", available: true },
        { command: "endDecision", available: true },
      ],
    });

    messages.length = 0;
    registry.disconnectSeat(room.roomId, 3);
    connect();
    expect(stateFrameTypes(messages)).toEqual(["snapshot"]);
    const summary = messages[0];
    if (summary?.type !== "snapshot") throw new Error("缺少购地抉择的重连摘要");
    expect(summary.lastLandOutcome).toEqual(landed.lastLandOutcome);
    const { snapshot: rejoined } = replica();
    expect(rejoined.players[3].position).toBe(15);
    expect(rejoined.lastLandOutcome).toEqual(landed.lastLandOutcome);
    expect(rejoined.pendingLand).toEqual(landed.pendingLand);
    expect(replica().decision).toEqual(decision);
    for (const state of [first, landed, summary, rejoined]) {
      expect(state).not.toHaveProperty("lastLandOutcomeKind");
      expect(state).not.toHaveProperty("lastLandOutcomeProperty");
    }

    const turn = rejoined.turnNumber;
    expect(await sendCommand({ type: "buyProperty" }, 3)).toEqual({ ok: true });
    expect(replica().snapshot.players[3]!.cash).toBe(200);
    expect(replica().snapshot.players).toEqual(projectSeatSummary(engine, 3).players);
    expect(replica().snapshot.turnNumber).toBe(turn + 1);
    expect(replica().snapshot.turnPhase).toBe(engine.turnPhase);
  } finally {
    registry.dismissRoom(room.roomId, token);
  }
});

it("招贤选择闭窗后,真实事件下行进入城池决策并继续回合", async () => {
  const { registry, room, token, engine, replica, messages, broadcast, sendCommand } =
    await playingRoom(
      (authority) => {
        for (let seat = 0; seat < 4; seat++) giveJinnang(authority, seat, []);
        armPhase(authority, { phase: "Playing", turnPhase: "Roll", activeIndex: 3 });
        const heroCity = authority.board.tiles.find(
          (tile) =>
            tile.event === "hero" && !authority.players.some((p) => p.capitalIndex === tile.index),
        )!;
        placePlayer(authority, 3, heroCity.index - 1);
        pinDice(authority, "march", [1]);
        authority.dice.setRngState(7);
      },
      { seatCount: 4 },
    );
  try {
    await registry.applyCommand(room.roomId, { type: "rollAndMove" }, broadcast);
    await downlinkTurn();
    expect(replica().snapshot.turnPhase).toBe("AwaitingHeroPick");
    expect(replica().snapshot.offeredHeroes).toEqual([]);
    const owner = assembleDownlinkShot(room, new Set([0, 3]), 3, [], true);
    const ownerView = JSON.parse(owner.snapshot) as Extract<ServerMsg, { type: "snapshot" }>;
    expect(ownerView.offeredHeroes).toEqual(engine.snapshot().offeredHeroes);
    expect(ownerView.offeredHeroes).toHaveLength(3);
    messages.length = 0;
    expect(await sendCommand({ type: "resolveHeroPick", index: 0 }, 3)).toEqual({ ok: true });
    expect(stateFrameTypes(messages)).toEqual(["events"]);
    expect(engine.turnPhase).toBe("AwaitingDecision");
    expect(replica().snapshot.turnPhase).toBe(engine.turnPhase);
    expect(replica().snapshot.decisionOwner).toBe(engine.decisionOwner);
    expect(replica().snapshot.pendingLand).toEqual(engine.pendingLand);
    expect(replica().snapshot.offeredHeroes).toEqual([]);
    expect(replica().snapshot.lastLandOutcome).toEqual(
      projectSeatSummary(engine, 0).lastLandOutcome,
    );
    expect(replica().snapshot.players).toEqual(projectSeatSummary(engine, 0).players);
    const turn = replica().snapshot.turnNumber;
    expect(await sendCommand({ type: "endDecision" }, engine.decisionOwner)).toEqual({ ok: true });
    expect(replica().snapshot.turnNumber).toBe(turn + 1);
    expect(replica().snapshot.turnPhase).toBe(engine.turnPhase);
  } finally {
    registry.dismissRoom(room.roomId, token);
  }
});

it("首连水合后以事件批续行,非校准节点不恒发快照", async () => {
  const { registry, room, token, engine, replica, messages, broadcast, sendCommand } =
    await playingRoom();
  try {
    broadcast();
    await downlinkTurn();
    expect(messages.map((message) => message.type)).toEqual([]);
    expect(replica().snapshot.players).toEqual(projectSeatSummary(engine, 0).players);
    pinDice(engine, "march", [1]);
    await registry.applyCommand(room.roomId, { type: "rollAndMove" }, broadcast);
    await downlinkTurn();
    expect(stateFrameTypes(messages)).toEqual(["events"]);
    expect(replica().snapshot.players).toEqual(projectSeatSummary(engine, 0).players);
    expect(replica().snapshot.turnPhase).toBe(engine.turnPhase);
    messages.length = 0;
    const turn = engine.turnNumber;
    expect(await sendCommand({ type: "endDecision" }, engine.decisionOwner)).toEqual({ ok: true });
    expect(replica().snapshot.players).toEqual(projectSeatSummary(engine, 0).players);
    expect(replica().snapshot.turnNumber).toBe(engine.turnNumber);
    expect(replica().snapshot.turnNumber).toBe(turn + 1);
  } finally {
    registry.dismissRoom(room.roomId, token);
  }
});

it("非校准拍房间托管元数据按变化下行,不依赖全量快照", async () => {
  const { registry, room, token, engine, messages, broadcast } = await playingRoom();
  try {
    const seat = 1 - engine.activeIndex;
    await registry.setAutoPilot(room.roomId, seat, true, broadcast);
    await downlinkTurn();
    expect(stateFrameTypes(messages)).toEqual(["lobby"]);
    const message = messages[0]!;
    if (message.type !== "lobby") throw new Error("缺少托管元数据消息");
    expect(message.seats[seat]!.autoPilot).toBe(true);
    messages.length = 0;
    await registry.setAutoPilot(room.roomId, seat, false, broadcast);
    await downlinkTurn();
    expect(stateFrameTypes(messages)).toEqual(["lobby"]);
    const returned = messages[0]!;
    if (returned.type !== "lobby") throw new Error("缺少收回托管元数据消息");
    expect(returned.seats[seat]!.autoPilot).toBe(false);
  } finally {
    registry.dismissRoom(room.roomId, token);
  }
});

it("短兵相接归零后放逐、行殇先后下行，副本继续原出牌者回合", async () => {
  const { registry, room, token, engine, replica, messages, sendCommand, clock } =
    await playingRoom((authority) => {
      armPhase(authority, { turnPhase: "AwaitingJinnang", activeIndex: 0 });
      placePlayer(authority, 0, 1);
      placePlayer(authority, 1, 2);
      giveJinnang(authority, 0, ["短兵相接", "识破诡计"]);
      giveJinnang(authority, 1, []);
      setStamina(authority, 1, 60);
      armHero(authority, 1, "caopi", ["fangzhu"]);
      armHero(authority, 0, "caopi", ["xingshang"]);
      setStamina(authority, 1, 5);
      grantProperty(authority, 1, "prop-xianyang", 2);
      setDefense(authority, 1, "prop-xianyang", 2);
    });
  const declineSkill = async (seat: number, snapshot: SeatSnapshot, decision: SeatDecision) => {
    let sent: ReturnType<typeof sendCommand> | undefined;
    const interaction = new SeatInteraction<SeatSnapshot>((cmd, point) => {
      sent = sendCommand(cmd, seat, point);
    });
    interaction.publish({ snapshot, seat, interactive: true, autopilotOn: false, ...decision });
    expect(interaction.act({ type: "pass" })).toEqual({ status: "submitted" });
    expect(await sent).toEqual({ ok: true });
  };
  try {
    await sendCommand({ type: "useJinnang", cardId: "短兵相接", handIndex: 0 });
    await sendCommand({ type: "useJinnang", cardId: "短兵相接", handIndex: 0, targets: [1] });
    expect(replica().snapshot.turnPhase).toBe("AwaitingSkillChoice");
    expect(replica().snapshot.pendingSkillChoices).toEqual(engine.pendingSkillChoices);
    expect(replica().snapshot.pendingSkillChoices!.map((choice) => choice.skillId)).toEqual([
      "fangzhu",
    ]);
    expect(messages[0]).toMatchObject({ type: "events", decisionPoint: null });
    expect(messages[0]).not.toHaveProperty("decisionOptions");

    const onlineSeats = new Set([0, 1]);
    const reconnect = assembleDownlinkShot(room, onlineSeats, 1, [], true);
    const rejoined = JSON.parse(reconnect.snapshot) as Extract<ServerMsg, { type: "snapshot" }>;
    expect(rejoined.turnPhase).toBe("AwaitingSkillChoice");
    expect(rejoined.decisionOwner).toBe(1);
    expect(rejoined.players[0]).toMatchObject({ jinnangHand: [], jinnangHandCount: 1 });
    await declineSkill(1, hydrateSeatReplica(rejoined).snapshot, rejoined);
    expect(replica().snapshot.pendingSkillChoices).toEqual(engine.pendingSkillChoices);
    expect(replica().snapshot.pendingSkillChoices!.map((choice) => choice.skillId)).toEqual([
      "xingshang",
    ]);
    expect(replica().snapshot.decisionOwner).toBe(0);
    expect(replica().snapshot.players[1]).toMatchObject({
      stamina: 0,
      skipTurns: 2,
      resting: true,
    });
    expect(replica().snapshot.players[1].properties).toContainEqual(
      expect.objectContaining({ propertyId: "prop-xianyang", level: 1 }),
    );

    const next = messages.find(
      (message) => message.type === "events" && message.decisionOptions?.kind === "skillChoice",
    );
    if (next?.type !== "events") throw new Error("缺少本席行殇决策点");
    expect(next.decisionOptions).toMatchObject({ skillId: "xingshang", fixedTargetSeat: 1 });
    await declineSkill(0, replica().snapshot, next);
    expect(replica().snapshot.pendingSkillChoices).toBeUndefined();
    expect([replica().snapshot.activeIndex, replica().snapshot.turnPhase]).toEqual([0, "Roll"]);
    const beforeMarch = replica().snapshot.players[0]!.position;
    pinDice(engine, "march", [1]);
    await clock.tickAsync(AUTO_ROLL_DELAY_MS);
    await downlinkTurn();
    expect(replica().snapshot.players[0]!.position).not.toBe(beforeMarch);
    expect(replica().snapshot.turnPhase).toBe(engine.turnPhase);
  } finally {
    registry.dismissRoom(room.roomId, token);
  }
});
