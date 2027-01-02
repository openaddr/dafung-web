import { SeatConnections } from "@dafung/core/room/seat-connections";
import { recordingSeat } from "./recording-seat";
import { submitAutopilot } from "./room-autopilot";
import { submitCapitalForSetup } from "./room-capitals";
import { RoomRegistry } from "@dafung/core/room/room";
import { SeatDownlink, type DownlinkKind } from "@dafung/core/room/seat-downlink";
import { engineFromRecord, type RoomRecord } from "@dafung/core/room/room-record";
import { createClock } from "@sinonjs/fake-timers";
import {
  armBankrupt,
  armPhase,
  giveJinnang,
  giveTreasureFromDeck,
  grantProperty,
  pinDice,
  placePlayer,
  setCash,
  setDefense,
  setJinnangPiles,
} from "@dafung/core/engine/planter";
import { AUTO_ROLL_DELAY_MS } from "@dafung/core/engine/timings";
import type { GameCommand, GameEngine } from "@dafung/core/engine/authority";
import { SeatReplica } from "@dafung/core/protocol/seat-replica";
import { PlayerCommandOutbox } from "@dafung/core/protocol/player-command-outbox";
import { seatDecisionPointOf } from "@dafung/core/room/player-submissions";
import { projectSeatSummary } from "@dafung/core/room/seat-projection";
import {
  type EventBatchMsg,
  type PlayerCommand,
  type ServerMsg,
  type SubmissionResultMsg,
} from "@dafung/core/protocol/wire";
import { aroundEach, expect, it } from "bun:test";
import { withIndexedDb } from "../infra/indexed-db";
import { unownedRoute } from "../city-route";
import { MAP } from "../../scripts/engine-helpers";
import { HeadlessLobby } from "../../scripts/headless-lobby";
import { HeadlessPlayer } from "../../scripts/headless-player";
import { LocalController } from "../../apps/client/src/app/controllers/local";
import { isSnapPinned, setSnapPin } from "../../apps/client/src/app/fx/catchup";
import { E2E_DEBUG_BRIDGE_KEY } from "../../apps/client/src/app/fx/timings";
import { waitForGameArchive } from "../../apps/client/src/app/gameLogArchive";
import { useGameStore } from "../../apps/client/src/app/store/gameStore";
import { useNetStore } from "../../apps/client/src/app/store/netStore";
import { startProductionRoomServer } from "./production-server";
import { isReceipt } from "./seat-frames";

aroundEach(withIndexedDb);

// 下行合并拍的宏任务屏障;只等已排定的 0ms flush,不等待演出或业务窗口。
const downlinkTurn = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** 日志尾段与对局状态、房间元数据分别验证。 */
const stateFrameTypes = (messages: readonly ServerMsg[]) =>
  messages.filter(({ type }) => type !== "gameLog").map(({ type }) => type);

// 电脑先手打出横征暴敛。本席用第一张起手牌识破，下一回合摸到的两张牌均非识破。
const levyOpening = { seed: 1068, mapId: "guanzhong", guohao: "魏" };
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
  expect(view.reaction?.selectedCard).toEqual({ cardId: "识破诡计", handIndex: 0 });
  expect(player.act({ type: "confirm" }).status).toBe("submitted");
  return { ...levySeatState(view), decisionOptions };
}

/** 同一用例还会切到联机，先等单机局归档完成。 */
async function closeLocalGame(controller: LocalController | undefined) {
  const gameId = controller?.seatSnapshot?.gameId;
  controller?.destroy();
  useGameStore.getState().reset();
  if (gameId !== undefined) await waitForGameArchive(gameId);
}

async function localLevy() {
  const publishedSeats: number[] = [];
  const unsubscribe = useGameStore.subscribe((state, previous) => {
    if (state.snapshot !== previous.snapshot && state.snapshot) publishedSeats.push(state.viewSeat);
  });
  const controller = new LocalController(MAP, {
    seats: [
      { name: "玩家1", isBot: false, guohao: levyOpening.guohao },
      { name: "玩家2", isBot: true },
    ],
    seed: levyOpening.seed,
    mapId: levyOpening.mapId,
    botStepMs: 0,
  });
  try {
    const player: LevySeat = {
      get view() {
        return controller.seatView;
      },
      act: (intent) => controller.dispatchIntent(intent),
    };
    expect(publishedSeats).toEqual([0]);
    expect(controller.autoPilotOn).toBe(false);
    expect(useGameStore.getState().snapshot).toBe(controller.seatSnapshot);
    const before = controller.seatSnapshot!.phase;
    const capital = chooseFirstCapital(player);
    expect(controller.seatSnapshot!.phase).toBe(before);
    await downlinkTurn();
    // 本席选都和电脑开窗同拍校准，界面只接收一次带完整授权的局面。
    expect(publishedSeats).toEqual([0, 0]);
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
    unsubscribe();
    await closeLocalGame(controller);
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
      await host.connection.waitFor(
        (frame) => isReceipt(frame) && frame.requestId === 2,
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
      engine.firstAvailableCapitalIndex(),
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
  const connections = new SeatConnections(registry);
  const replies: SubmissionResultMsg[] = [];
  const attach = (seat: number) =>
    connections.connect(
      room.roomId,
      seat,
      tokens[seat],
      recordingSeat(seat, (raw) => {
        const message = JSON.parse(raw) as ServerMsg;
        if (message.type === "error") throw new Error(message.error);
        if (isReceipt(message)) {
          replies.push(message);
          return;
        }
        // 新旧端共用观察数组，旧端收到的替换通知不属于新端的水合序列。
        if (seat !== observeSeat || message.type === "replaced") return;
        messages.push(message);
        if (message.type === "snapshot") {
          if (message.logOffset === 0) replicaState = new SeatReplica(message);
          else replica().calibrate(message);
        }
        if (message.type === "events") replica().apply(message);
        if (message.type === "gameLog") replica().appendLog(message);
      }),
    );
  const active = tokens.map((_, seat) => attach(seat));
  const connect = () => {
    active[observeSeat] = attach(observeSeat);
  };
  const broadcast = () => connections.broadcast(room);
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
    await active[seat].receive(frame);
    const result = replies.shift();
    if (!result) throw new Error("缺少座位提交回执");
    await downlinkTurn();
    if (result.outcome === "rejected")
      return { ok: false, reason: "rejected", message: result.reason };
    return { ok: true };
  };
  return {
    registry,
    connections,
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

it("兵粮寸断经真实下行进入和取消目标段，提交合法目标才消耗并结算", async () => {
  const { connections, room, token, engine, replica, messages, sendCommand } = await playingRoom(
    (authority) => {
      for (let seat = 0; seat < 4; seat++) {
        giveJinnang(authority, seat, seat === 0 ? ["兵粮寸断"] : []);
        setCash(authority, seat, 5000);
      }
      armPhase(authority, { phase: "Playing", turnPhase: "AwaitingJinnang", activeIndex: 0 });
    },
    { seatCount: 4 },
  );
  async function submit(fields: { targets?: number[]; cancel?: boolean } = {}, accepted = true) {
    const cmd: GameCommand = { type: "useJinnang", cardId: "兵粮寸断", handIndex: 0, ...fields };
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
    expect(replica().snapshot.players[0].jinnangHand).toEqual(["兵粮寸断"]);
    await submit();
    for (const targets of [[], [0], [1, 1], [99]]) {
      await submit({ targets }, false);
      expect(candidates()).toEqual([1, 2, 3]);
    }
    expect(replica().snapshot.players[0].jinnangHand).toEqual(["兵粮寸断"]);
    expect(replica().snapshot.turnPhase).toBe("AwaitingJinnang");
    expect(replica().snapshot.players.map((p) => p.cash)).toEqual([5000, 5000, 5000, 5000]);
    await submit({ targets: [2] });
    expect(replica().snapshot.pendingJinnang).toBeNull();
    expect(replica().snapshot.turnPhase).toBe("Roll");
    expect(replica().snapshot.players[0].jinnangHand).toEqual([]);
    expect(replica().snapshot.players.map((p) => p.cash)).toEqual([5000, 5000, 5000, 5000]);
    expect(replica().snapshot.players[2].skipNextDraw).toBe(true);
    const events = messages.flatMap((message) => (message.type === "events" ? message.events : []));
    expect(events.filter((event) => event.kind === "jinnangInflicted")).toHaveLength(1);
  } finally {
    connections.dismissRoom(room.roomId, token);
  }
});

it("单机六席连拆两张后仍能出三张攻，额度用尽后再拆最后一张", async () => {
  const card = "过河拆桥";
  const attacks = ["投石", "投石", "冲车"];
  const hand = ["军情密探", card, card, "兵粮寸断", ...attacks, card, card, "投石", "急行令"];
  const { connections, room, token, engine, replica, sendCommand } = await playingRoom(
    (game) => {
      armPhase(game, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
      giveJinnang(game, 0, hand);
      giveJinnang(game, 1, ["冲车", "冲车", "急行令"]);
      setJinnangPiles(game, ["修缮"], []);
      game.dice.setRngState(3_960_108_712); // 首次拆牌随机值约为 0.601，按牌位抽中第二张冲车。
      armBankrupt(game, 2);
      for (const seat of [3, 4, 5]) giveJinnang(game, seat, []);
      const [from, city] = unownedRoute(game, 2);
      grantProperty(game, 1, city.propertyId, 3);
      placePlayer(game, 0, from.index);
    },
    { seatCount: 6 },
  );
  const play = async (cardId: string, target: number) => {
    const cmd = { type: "useJinnang", cardId, handIndex: 0 } as const;
    expect(await sendCommand(cmd)).toEqual({ ok: true });
    expect(await sendCommand({ ...cmd, targets: [target] })).toEqual({ ok: true });
  };
  try {
    const select = { type: "useJinnang", cardId: card, handIndex: 2 } as const;
    expect(await sendCommand(select)).toEqual({ ok: true });
    expect(
      replica().snapshot.choices.filter((c) => c.available && c.targetSeat !== undefined),
    ).toMatchObject([{ targetSeat: 1 }]);
    expect(await sendCommand({ ...select, cancel: true })).toEqual({ ok: true });
    expect(replica().snapshot.players[0].jinnangHand).toEqual(hand);

    await play("军情密探", 1);
    await play(card, 1);
    expect(replica().snapshot.jinnangDiscard).toEqual(["军情密探", card, "冲车"]);
    await play(card, 1);
    expect(replica().snapshot.players[1].jinnangHandCount).toBe(1);
    await play("兵粮寸断", 1);
    expect(replica().snapshot.attackJinnangPlayed).toBe(0);
    const city = (engine.players[0].position + 1) % engine.board.count;
    for (const id of attacks) await play(id, city);
    await play(card, 1);

    const { players, choices, jinnangDiscard, turnPhase } = replica().snapshot;
    expect(players[1]).toMatchObject({ jinnangHandCount: 0, skipNextDraw: true });
    expect(jinnangDiscard.slice(-2)).toEqual([card, "急行令"]);
    expect(players[0].jinnangHand).toEqual([card, "投石", "急行令", "修缮"]);
    expect(turnPhase).toBe("AwaitingJinnang");
    expect(choices.find((c) => c.id === card)?.available).toBe(false);
    expect(choices.find((c) => c.id === "投石")?.available).toBe(false);
  } finally {
    connections.dismissRoom(room.roomId, token);
  }
});

it.each([2, 3])("单机六席已出 %i 张攻，制衡换来两张投石后沿用本回合额度", async (used) => {
  const { connections, room, token, engine, replica, sendCommand, connect } = await playingRoom(
    (game) => {
      armPhase(game, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
      game.gainSkill(0, "zhiheng");
      giveJinnang(game, 0, [...Array<string>(used).fill("冲车"), "识破诡计", "识破诡计", "急行令"]);
      for (let seat = 1; seat < 6; seat++) giveJinnang(game, seat, []);
      setJinnangPiles(game, ["急行令", "投石", "投石"], []);
      const [from, city] = unownedRoute(game, 2);
      grantProperty(game, 1, city.propertyId, 3);
      placePlayer(game, 0, from.index);
    },
    { seatCount: 6 },
  );
  const city = (engine.players[0].position + 1) % engine.board.count;
  const attack = async (cardId: string) => {
    const cmd = { type: "useJinnang", cardId, handIndex: 0 } as const;
    expect(await sendCommand(cmd)).toEqual({ ok: true });
    expect(await sendCommand({ ...cmd, targets: [city] })).toEqual({ ok: true });
  };
  try {
    for (let i = 0; i < used; i++) await attack("冲车");
    const exchange = { type: "useSkill", skillId: "zhiheng" } as const;
    expect(await sendCommand(exchange)).toEqual({ ok: true });
    const cards = replica().snapshot.players[0].jinnangHand.map((cardId, handIndex) => ({
      cardId,
      handIndex,
    }));
    expect(await sendCommand({ ...exchange, cards })).toEqual({ ok: true });
    expect(replica().snapshot.players[0].jinnangHand).toEqual(["投石", "投石", "急行令"]);
    expect(replica().snapshot.attackJinnangPlayed).toBe(used);
    if (used === 2) await attack("投石");
    expect(await sendCommand({ type: "useJinnang", cardId: "投石", handIndex: 0 })).toMatchObject({
      ok: false,
    });
    connect();
    const { players, choices, attackJinnangPlayed } = replica().snapshot;
    expect(attackJinnangPlayed).toBe(engine.attackJinnangPlayed);
    expect(players[0].jinnangHand).toEqual(
      used === 2 ? ["投石", "急行令"] : ["投石", "投石", "急行令"],
    );
    expect(choices.find((c) => c.id === "投石")?.available).toBe(false);
    expect(choices.find((c) => c.id === "急行令")?.available).toBe(true);
  } finally {
    connections.dismissRoom(room.roomId, token);
  }
});

it("单机投石攻陷都城后保留城况和银两，并进入下一处购地抉择", async () => {
  const previousStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: { getItem: (key: string) => (key === E2E_DEBUG_BRIDGE_KEY ? "1" : null) },
  });
  const clock = createClock();
  const previousSnapPin = isSnapPinned();
  let controller: LocalController | undefined;

  async function restoreTestEnvironment() {
    try {
      await closeLocalGame(controller);
    } finally {
      setSnapPin(previousSnapPin);
      if (previousStorage) Object.defineProperty(globalThis, "localStorage", previousStorage);
      else Reflect.deleteProperty(globalThis, "localStorage");
    }
  }

  try {
    setSnapPin(true);
    controller = new LocalController(
      MAP,
      {
        seats: [
          { name: "玩家1", isBot: false, guohao: "魏" },
          { name: "玩家2", isBot: true },
        ],
        seed: 1,
        mapId: "guanzhong",
        botStepMs: 0,
      },
      {
        now: () => clock.now,
        setTimeout: clock.setTimeout,
        clearTimeout: (id) => clock.clearTimeout(id as ReturnType<typeof clock.setTimeout>),
        pause() {},
        resume() {},
        paused: false,
        onFatal() {},
        dispose: clock.reset,
      },
    );
    const capital = chooseFirstCapital({
      view: controller.seatView,
      act: controller.dispatchIntent.bind(controller),
    });
    await downlinkTurn();
    const target = controller.seatView.snapshot.players[1].capitalIndex;
    const { propertyId } = MAP.board.at(target);
    controller.plantForDebug({ kind: "giveJinnang", seat: 0, cards: ["投石"] });
    controller.plantForDebug({ kind: "giveJinnang", seat: 1, cards: [] });
    controller.plantForDebug({ kind: "setCash", seat: 0, cash: 10_000 });
    controller.plantForDebug({ kind: "setCash", seat: 1, cash: 101 });
    controller.plantForDebug({ kind: "setDefense", seat: 1, propertyId, defense: 2 });
    controller.plantForDebug({ kind: "pinDice", channel: "march", values: [1] });

    expect(controller.dispatchIntent({ type: "selectCard", handIndex: 0 }).status).toBe("draft");
    expect(controller.dispatchIntent({ type: "confirm" }).status).toBe("submitted");
    await downlinkTurn();
    expect(controller.dispatchIntent({ type: "toggleTarget", id: target }).status).toBe("draft");
    expect(controller.dispatchIntent({ type: "confirm" }).status).toBe("submitted");
    await downlinkTurn();
    expect(controller.seatView.snapshot.turnPhase).toBe("Roll");

    await clock.tickAsync(AUTO_ROLL_DELAY_MS);
    await downlinkTurn();
    const { snapshot, decisionOptions } = controller.seatView;
    expect(snapshot.players.map(({ cash }) => cash)).toEqual([10_060, 51]);
    expect(
      snapshot.players[1].properties.find((city) => city.propertyId === propertyId)?.defense,
    ).toBe(0);
    const landing = MAP.board.next(capital);
    expect(decisionOptions).toMatchObject({
      kind: "landDecision",
      landing: { tileIndex: landing },
    });
    expect(controller.dispatchIntent({ type: "chooseLand", command: "buyProperty" })).toEqual({
      status: "submitted",
    });
    await downlinkTurn();
    expect(
      controller.seatView.snapshot.players[0].properties.map((city) => city.propertyId),
    ).toContain(MAP.board.at(landing).propertyId);
  } catch (error) {
    await restoreTestEnvironment().catch((cleanupError: unknown) => {
      console.error("单机投石测试清理失败", cleanupError);
    });
    throw error;
  }
  await restoreTestEnvironment();
});

it("投石攻陷都城的扣款、城况和下一步在权威存档、事件副本与同座重连一致", async () => {
  const { connections, room, token, engine, replica, messages, connect, sendCommand, records } =
    await playingRoom((authority) => {
      giveJinnang(authority, 0, ["投石"]);
      giveJinnang(authority, 1, []);
      armPhase(authority, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
      setCash(authority, 0, 1000);
      setCash(authority, 1, 101);
      setDefense(authority, 1, authority.board.at(authority.players[1].capitalIndex).propertyId, 2);
    });
  try {
    const target = engine.players[1].capitalIndex;
    const { propertyId } = engine.board.at(target);
    const use = { type: "useJinnang", cardId: "投石", handIndex: 0 } as const;
    const readState = ({
      activeIndex,
      turnPhase,
      players,
    }: Pick<SeatReplica["snapshot"], "activeIndex" | "turnPhase" | "players">) => ({
      activeIndex,
      turnPhase,
      cash: players.map(({ cash }) => cash),
      capitalDefense: players[1].properties.find((city) => city.propertyId === propertyId)?.defense,
    });
    const restoreSavedGame = () => {
      const record = records.get(room.roomId);
      if (record === undefined) throw new Error("缺少攻城对局存档");
      const restored = engineFromRecord(JSON.parse(JSON.stringify(record)), () => MAP);
      if (restored === null) throw new Error("攻城对局存档尚未开局");
      return restored.snapshot();
    };

    expect(await sendCommand(use)).toEqual({ ok: true });
    const before = {
      activeIndex: 0,
      turnPhase: "AwaitingJinnang" as const,
      cash: [1000, 101],
      capitalDefense: 2,
    };
    expect(readState(replica().snapshot)).toEqual(before);
    expect(readState(restoreSavedGame())).toEqual(before);

    const folded = replica();
    expect(await sendCommand({ ...use, targets: [target] })).toEqual({ ok: true });
    expect(stateFrameTypes(messages)[0]).toBe("events");
    const events = messages.flatMap((message) => (message.type === "events" ? message.events : []));
    expect(
      events.filter(({ kind }) =>
        ["propertyDamaged", "cashChanged", "jinnangPhaseResumed"].includes(kind),
      ),
    ).toMatchObject([
      { kind: "propertyDamaged", propertyId, defense: 0, impact: "capitalBreached" },
      { kind: "cashChanged", seat: 1, delta: -50, reason: "capital-conquest-loss" },
      { kind: "cashChanged", seat: 0, delta: 10, reason: "city-damage" },
      { kind: "cashChanged", seat: 0, delta: 50, reason: "city-conquest-pool" },
      { kind: "jinnangPhaseResumed", turnPhase: "Roll" },
    ]);
    const settled = {
      activeIndex: 0,
      turnPhase: "Roll" as const,
      cash: [1060, 51],
      capitalDefense: 0,
    };
    const saved = restoreSavedGame();
    expect(readState(folded.snapshot)).toEqual(settled);
    expect(readState(replica().snapshot)).toEqual(settled);
    expect(readState(saved)).toEqual(settled);

    messages.length = 0;
    connect();
    expect(stateFrameTypes(messages)).toEqual(["snapshot"]);
    expect(readState(replica().snapshot)).toEqual(settled);
    for (const state of [saved, replica().snapshot]) {
      for (const player of state.players) {
        expect(player).not.toHaveProperty("stamina");
        expect(player).not.toHaveProperty("resting");
        expect(player).not.toHaveProperty("skipTurns");
      }
      expect(state).not.toHaveProperty("pendingSkillChoices");
      expect(state).not.toHaveProperty("pendingMoment");
    }
  } finally {
    connections.dismissRoom(room.roomId, token);
  }
});

it("目标锦囊进入反应窗，经房间拒绝错误应答后可重答", async () => {
  const { connections, room, token, engine, replica, messages, sendCommand, records } =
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
    connections.dismissRoom(room.roomId, token);
  }
});

it("落到敌城，真实下行将交易交给城主并可续行下一回合", async () => {
  const { registry, connections, room, token, engine, replica, messages, broadcast, sendCommand } =
    await playingRoom(
      (authority) => {
        for (let seat = 0; seat < 4; seat++) giveJinnang(authority, seat, []);
        armPhase(authority, { phase: "Playing", turnPhase: "Roll", activeIndex: 3 });
        const route = unownedRoute(authority, 7);
        placePlayer(authority, 3, route[0].index);
        grantProperty(authority, 0, route[6].propertyId, 2);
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
    connections.dismissRoom(room.roomId, token);
  }
});

it("落到无主城，事件批与重连摘要均可恢复购地抉择", async () => {
  const {
    registry,
    connections,
    room,
    token,
    engine,
    replica,
    messages,
    connect,
    broadcast,
    sendCommand,
  } = await playingRoom(
    (authority) => {
      for (let seat = 0; seat < 4; seat++) giveJinnang(authority, seat, []);
      armPhase(authority, { phase: "Playing", turnPhase: "Roll", activeIndex: 3 });
      const route = unownedRoute(authority, 7);
      placePlayer(authority, 3, route[0].index);
      setCash(authority, 3, authority.catalog.get(route[6].propertyId)!.purchasePrice + 200);
      pinDice(authority, "march", [6]);
    },
    { seatCount: 4, observeSeat: 3 },
  );
  try {
    const first = replica().snapshot;
    const end = engine.board.at(first.players[3].position + 6);
    expect(first.lastLandOutcome).toBeNull();
    await registry.applyCommand(room.roomId, { type: "rollAndMove" }, broadcast);
    await downlinkTurn();
    expect(stateFrameTypes(messages)).toEqual(["events"]);
    const { snapshot: landed, decision } = replica();
    expect(landed.players[3].position).toBe(end.index);
    expect(landed.turnPhase).toBe("AwaitingDecision");
    expect(landed.pendingLand).toEqual({
      kind: "PropertyAvailable",
      propertyId: end.propertyId,
    });
    expect(landed.lastLandOutcome).toMatchObject({
      kind: "PropertyAvailable",
      propertyId: end.propertyId,
    });
    expect(decision.decisionOptions).toMatchObject({
      kind: "landDecision",
      options: [
        { command: "buyProperty", available: true },
        { command: "endDecision", available: true },
      ],
    });

    messages.length = 0;
    connect();
    expect(stateFrameTypes(messages)).toEqual(["snapshot"]);
    const summary = messages[0];
    if (summary?.type !== "snapshot") throw new Error("缺少购地抉择的重连摘要");
    expect(summary.lastLandOutcome).toEqual(landed.lastLandOutcome);
    const { snapshot: rejoined } = replica();
    expect(rejoined.players[3].position).toBe(end.index);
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
    connections.dismissRoom(room.roomId, token);
  }
});

it("首连水合后以事件批续行,非校准节点不恒发快照", async () => {
  const { registry, connections, room, token, engine, replica, messages, broadcast, sendCommand } =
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
    connections.dismissRoom(room.roomId, token);
  }
});

it("下行被拒的摘要、操作权、房间信息和战报各自保留原来的交付进度", async () => {
  const { registry, connections, room, token, engine } = await playingRoom();
  const seat = 1 - engine.activeIndex;
  const seats = new Map<number, ServerMsg[]>();
  const received: ServerMsg[] = [];
  let rejected: DownlinkKind | null = null;
  const downlink = new SeatDownlink<ServerMsg[]>({
    seats: () => seats,
    isOpen: () => true,
    send(endpoint, frame, kind, accepted) {
      if (kind === rejected) return;
      accepted();
      endpoint.push(JSON.parse(frame));
    },
  });
  try {
    seats.set(seat, received);
    downlink.attach(room, seat, received);
    const anchor = received.shift()!;
    if (anchor.type !== "snapshot") throw new Error("缺少归座摘要");
    await submitAutopilot(registry, room.roomId, seat, true);
    rejected = "snapshot";
    downlink.forceSnapshot(room);
    for (const [kind, seen] of [
      ["events", []],
      ["lobby", ["events"]],
      ["gameLog", ["events", "lobby"]],
      [null, ["events", "lobby", "gameLog"]],
    ] as const) {
      rejected = kind;
      downlink.broadcast(room);
      await downlinkTurn();
      expect(received.map((message) => message.type)).toEqual([...seen]);
    }
    expect(received).toMatchObject([
      { type: "events", events: [], autopilot: { on: true } },
      { type: "lobby" },
      {
        type: "gameLog",
        offset: anchor.logCount,
        lines: [{ brief: expect.stringContaining("开启托管") }],
      },
    ]);
  } finally {
    connections.dismissRoom(room.roomId, token);
    downlink.dismiss(room, seats);
  }
});

it("收到托管授权后同步收回并触发另一席归座，各席按顺序接收两拍且战报不重发", async () => {
  const { registry, connections, room, token, messages, broadcast } = await playingRoom(
    (engine) => armPhase(engine, { turnPhase: "Roll", activeIndex: 2 }),
    { seatCount: 3, observeSeat: 1 },
  );
  const { roomId } = room;
  const first: ServerMsg[] = [];
  const toggle = (on: boolean) =>
    [0, 1].map((seat) => submitAutopilot(registry, roomId, seat, on, broadcast));
  const pending: Promise<void>[] = [];
  try {
    connections.connect(
      roomId,
      0,
      token,
      recordingSeat(0, (raw) => {
        const frame: ServerMsg = JSON.parse(raw);
        first.push(frame);
        if (frame.type === "events" && frame.autopilot?.on) {
          pending.push(...toggle(false));
          connections.connect(
            roomId,
            2,
            room.seats[2].token!,
            recordingSeat(2, () => {}),
          );
        }
      }),
    );
    await Promise.all(toggle(true));
    await downlinkTurn();
    await Promise.all(pending);
    broadcast();
    await downlinkTurn();
    for (const frames of [first, messages]) {
      expect(frames.filter((m) => m.type === "events").map((m) => m.autopilot!.on)).toEqual([
        true,
        false,
      ]);
      expect(frames.filter((m) => m.type === "lobby").map((m) => m.seats[0].autoPilot)).toEqual([
        true,
        false,
      ]);
      expect(frames.filter((m) => m.type === "gameLog").flatMap((m) => m.lines)).toHaveLength(4);
    }
  } finally {
    connections.dismissRoom(roomId, token);
  }
});

it("非校准拍房间托管元数据按变化下行,不依赖全量快照", async () => {
  const { registry, connections, room, token, engine, messages, broadcast } = await playingRoom();
  try {
    const seat = 1 - engine.activeIndex;
    await submitAutopilot(registry, room.roomId, seat, true, broadcast);
    await downlinkTurn();
    expect(stateFrameTypes(messages)).toEqual(["lobby"]);
    const message = messages[0]!;
    if (message.type !== "lobby") throw new Error("缺少托管元数据消息");
    expect(message.seats[seat]!.autoPilot).toBe(true);
    messages.length = 0;
    await submitAutopilot(registry, room.roomId, seat, false, broadcast);
    await downlinkTurn();
    expect(stateFrameTypes(messages)).toEqual(["lobby"]);
    const returned = messages[0]!;
    if (returned.type !== "lobby") throw new Error("缺少收回托管元数据消息");
    expect(returned.seats[seat]!.autoPilot).toBe(false);
  } finally {
    connections.dismissRoom(room.roomId, token);
  }
});
