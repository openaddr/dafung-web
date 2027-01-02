// #1421:公共入座/重连行为经生产 ReconnectingSocket 装配,底层 socket/timer 确定性驱动。
// 守住原座凭证、摘要前上行锁和未开局大厅校准;不测 DOM/几何,不等待真实退避。
import { afterEach, aroundEach, beforeEach, describe, expect, it } from "bun:test";
import { version } from "../../package.json";
import { withIndexedDb } from "../infra/indexed-db";
import { GameEngine, type GameCommand } from "@dafung/core/engine/authority";
import { loadMap, type MapData } from "@dafung/core/engine/board-loader";
import type { MapSource } from "@dafung/core/engine/map-source";
import { createDice } from "@dafung/core/engine/dice";
import {
  armPhase,
  giveJinnang,
  giveTreasure,
  grantProperty,
  pinDice,
  placePlayer,
  setCash,
  setJinnangPiles,
} from "@dafung/core/engine/planter";
import { useFxStore } from "@app/fx/fxStore";
import { readPublicActions } from "@app/fx/public-actions";
import { readCityDamage } from "@app/fx/city-damage-history";
import { seatCashEntries } from "@app/fx/seat-cash-history";
import { loadArchivedGame } from "@app/gameLogArchive";
import { OnlineController } from "@app/controllers/online";
import type { GameControllerDiagnosticEvent } from "@app/controllers/controller";
import { FakeSocket, installSeatServer, roomFields } from "./online-seat-socket";
import { readSeatBoard, readWarReport } from "@dafung/core/protocol/seat-queries";
import { useGameStore } from "@app/store/gameStore";
import { getController, setController } from "@app/controllers/registry";
import { returnHome } from "@app/screens/shared/return-home";
import { useNetStore } from "@app/store/netStore";
import type { EventBatchMsg, InboundMsg, SnapshotMsg } from "@dafung/core/protocol/wire";
import type { RoomSession } from "@dafung/core/room/room";
import {
  deriveReactionDeadline,
  installReactionDeadline,
} from "@dafung/core/room/reaction-deadline";
import {
  assembleDownlinkShot,
  assembleGameLogDelta,
  lobbyView,
  prepareDownlinkShot,
  projectSeatSummary,
  shouldCalibrate,
} from "@dafung/core/room/seat-projection";
import { seatEventBatch } from "../wiring/seat-summary";
import guanzhongData from "../../packages/core/maps/guanzhong.json" with { type: "json" };
import zhongyuanData from "../../packages/core/maps/zhongyuan.json" with { type: "json" };
import mapCatalog from "../../packages/core/maps/index.json" with { type: "json" };
import { unownedRoute, unownedRouteTo } from "../city-route";
import { answerRoundSkillDraft } from "../round-skill-answers";
import { takeTreasures } from "../treasure-deck";

const MAP = loadMap(guanzhongData);

let controller: OnlineController;
let sockets: FakeSocket[];
let server: ReturnType<typeof installSeatServer>;
let serveRoom: typeof server.serveRoom;

function socketFactory(url: string) {
  const socket = new FakeSocket(url);
  sockets.push(socket);
  return socket;
}

aroundEach(withIndexedDb);

beforeEach(() => {
  useGameStore.getState().reset();
  useNetStore.getState().reset();
  sockets = [];
  server = installSeatServer();
  serveRoom = server.serveRoom;
  controller = new OnlineController(MAP, "guanzhong", {
    socketFactory,
    maxAttempts: 0,
    random: () => 0.5,
    timer: {
      setTimeout: () => {
        throw new Error("maxAttempts=0 must not schedule a retry");
      },
      clearTimeout: () => {
        throw new Error("no retry timer exists");
      },
    },
  });
});

afterEach(() => {
  setController(null);
  controller.destroy();
  useGameStore.getState().reset();
  useNetStore.getState().reset();
  server.restore();
});

function authority(seatCount = 2): GameEngine {
  const seed = 2;
  const engine = new GameEngine(MAP.board, MAP.catalog, createDice(seed), {
    seats: ["甲", "乙", "丙"].slice(0, seatCount).map((name) => ({ name, isBot: false })),
    seed,
    startingCash: MAP.startingCash,
    startingTreasures: 0,
    targetNetWorth: MAP.targetNetWorth,
  });
  engine.beginCapitalSelection();
  return engine;
}

interface RecoveryStep {
  autoPilot?: boolean;
  autopilotRevision?: number;
  decisionRevision?: number;
}

/** 只提供测试房身份、托管状态与固定时钟，决策授权和可见内容交给真实下行装配。 */
function recoveryRoom(
  engine: GameEngine,
  { autoPilot = false, autopilotRevision = 0, decisionRevision = 0 }: RecoveryStep = {},
) {
  const { roomId, host, mapId, seats } = roomFields(true, false, engine.players.length);
  const room: RoomSession = {
    roomId,
    hostSeat: host,
    hostConfig: {},
    mapId,
    engine,
    seatCount: engine.players.length,
    seats: seats.map(({ kind, guohao, seat }) => ({
      kind,
      guohao,
      token: `seat-${seat}`,
      reconnectId: null,
    })),
    autoPilot: new Set(autoPilot ? [controller.seat] : []),
    autopilotRevisions: seats.map(({ seat }) => (seat === controller.seat ? autopilotRevision : 0)),
    submissions: { decisionRevision, entries: [] },
  };
  const now = () => 0;
  installReactionDeadline(room, deriveReactionDeadline(room, engine, now), now);
  return { room, online: new Set(seats.map(({ seat }) => seat)) };
}

function hydrate(socket: FakeSocket, engine: GameEngine, step?: RecoveryStep) {
  const { room, online } = recoveryRoom(engine, step);
  const shot = assembleDownlinkShot(room, online, controller.seat, [], true);
  const snapshot: SnapshotMsg = JSON.parse(shot.snapshot);
  socket.receive(snapshot);
  return { snapshot, logCursor: shot.logCursor, ...shot.decisionCursor };
}

function finishOpening(engine: GameEngine, ...unowned: string[]) {
  while (engine.phase === "Setup") {
    const tile = engine.offeredCapitals.find(
      (index) => !unowned.some((id) => id === engine.board.at(index).propertyId),
    );
    if (tile === undefined) throw new Error("缺少满足播报场景的都城候选");
    expect(engine.pickCapital(engine.currentSetupPlayerIndex, tile).ok).toBe(true);
  }
}

/** 每次指定接收本批事件的连接。断线期间只推进引擎，重连时由摘要校准。 */
function submitAndDeliver(socket: FakeSocket, engine: GameEngine, command: GameCommand) {
  expect(engine.submitCommand(command)).toBeUndefined();
  const { room, online } = recoveryRoom(engine);
  const { decisionPoint, autopilot } = controller.seatView;
  const { events } = assembleDownlinkShot(room, online, controller.seat, engine.gameEvents, false, {
    decisionPoint,
    autopilotDecisionPoint: autopilot?.decisionPoint ?? null,
  });
  if (events !== null) socket.receive(JSON.parse(events));
}

function chooseCapital(tileIndex: number) {
  const selection = controller.dispatchIntent({ type: "selectCapital", tileIndex });
  if (selection.status !== "draft") return selection;
  return controller.dispatchIntent({ type: "confirm" });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function replacementController(mapSource?: MapSource): OnlineController {
  return new OnlineController(MAP, "guanzhong", { maxAttempts: 0, socketFactory }, mapSource);
}

describe("OnlineController 原座恢复", () => {
  it.each(["缩短", "错位"])("同局同连接的全量校准重发不归档，前缀%s仍可出牌", async (fault) => {
    const engine = authority();
    finishOpening(engine);
    armPhase(engine, { activeIndex: 1, turnPhase: "AwaitingJinnang" });
    giveJinnang(engine, 1, ["急行令"]);
    serveRoom(roomFields(true));
    await controller.joinRoom("SAME");
    const socket = sockets[0];
    socket.open();
    const { snapshot } = hydrate(socket, engine);
    const updates: GameControllerDiagnosticEvent[] = [];
    controller.subscribeDiagnostics((event) => updates.push(event));
    socket.receive(snapshot);
    const log =
      fault === "缩短"
        ? snapshot.log.slice(0, -1)
        : [{ ...snapshot.log[0], brief: "被改写的开局" }, ...snapshot.log.slice(1)];
    socket.receive({ ...snapshot, log, logCount: log.length });

    expect(controller.publicLogFailure?.message).toContain("断档");
    expect(controller.seatSnapshot!.log).toEqual(snapshot.log);
    expect((await loadArchivedGame(engine.gameId))?.log?.lines).toEqual(snapshot.log);
    expect(updates).toMatchObject([{ kind: "authorityLog", source: "snapshot" }]);
    expect(controller.dispatchIntent({ type: "pass" })).toEqual({ status: "submitted" });
  });

  it("校准日志缺段时继续交接出牌权，原座重连后补齐唯一的终局记录", async () => {
    const engine = authority();
    finishOpening(engine);
    armPhase(engine, { activeIndex: 1, turnPhase: "AwaitingJinnang" });
    setCash(engine, 1, engine.targetNetWorth - 20);
    placePlayer(
      engine,
      1,
      (engine.players[1].capitalIndex + engine.board.count - 1) % engine.board.count,
    );
    pinDice(engine, "march", [1]);
    giveJinnang(engine, 1, ["横征暴敛", "急行令"]);
    giveJinnang(engine, 0, ["军情密探"]);
    serveRoom(roomFields(true));
    await controller.joinRoom("SAME");
    const socket = sockets[0];
    socket.open();
    const { snapshot: first, logCursor } = hydrate(socket, engine);
    const cash = first.players[1].cash;
    const play = { type: "useJinnang", cardId: "横征暴敛", handIndex: 0 } as const;
    expect(engine.submitCommand(play)).toBeUndefined();
    const { room, online } = recoveryRoom(engine, { decisionRevision: 1 });
    const shot = prepareDownlinkShot(room, online, engine.gameEvents, true)(1, logCursor);
    socket.receive(JSON.parse(shot.events!));
    // 两帧之间切后台再回来，旧授权不能再出牌，横征只记一次且不重播。
    controller.resumeBoard();
    controller.resumeBoard();
    expect(controller.dispatchIntent({ type: "pass" }).status).toBe("unavailable");
    expect(socket.sent).toEqual([]);
    const calibration: SnapshotMsg = JSON.parse(shot.snapshot!);
    expect(JSON.stringify(calibration.log)).not.toContain("军情密探");
    const missing = {
      ...calibration,
      logOffset: calibration.logOffset + 1,
      log: calibration.log.slice(1),
    };
    socket.receive(missing);
    expect(controller.sessionReady).toBe(true);
    expect(controller.fxBusy).toBe(false);
    const cards = controller.publicActions
      .getState()
      .flatMap(({ actions }) => actions.map(({ source }) => source))
      .filter(({ kind }) => kind === "jinnang");
    expect(cards).toEqual([{ kind: "jinnang", seat: 1, cardId: "横征暴敛" }]);
    const failure = controller.publicLogFailure;
    expect(failure?.message).toContain("断档");
    expect(controller.seatSnapshot!.log).toEqual(first.log);
    expect(controller.seatSnapshot!.players[1].cash).toBe(cash + 20);
    expect(controller.seatSnapshot!.pendingDebt).toBeNull();
    expect(controller.seatView.decisionPoint).toBe(calibration.decisionPoint);
    expect(controller.dispatchIntent({ type: "pass" })).toEqual({ status: "submitted" });
    expect((await loadArchivedGame(engine.gameId))?.log?.lines).toEqual(first.log);

    failure!.retry();
    sockets[1].open();
    sockets[1].receive(calibration);
    expect(controller.sessionReady).toBe(false);
    expect(useNetStore.getState().connectionFailure).toContain("前缀");
    controller.reconnect();
    const rejoined = sockets[2];
    rejoined.open();
    const restored = hydrate(rejoined, engine, { decisionRevision: 1 });
    expect(controller.publicLogFailure).toBeNull();
    expect(controller.seatSnapshot!.log).toEqual(projectSeatSummary(engine, 1).log);
    expect(useNetStore.getState().lastEvents).toBeNull();
    failure!.retry();
    expect(sockets).toHaveLength(3);
    const pass = JSON.parse(rejoined.sent[0]) as InboundMsg;
    if (pass.submission.cmd.type !== "useJinnang") throw new Error("重连未重发结束出牌命令");
    expect(engine.submitCommand(pass.submission.cmd)).toBeUndefined();
    expect(engine.submitCommand({ type: "rollAndMove" })).toBeUndefined();
    const final = prepareDownlinkShot(room, online, [], true)(1, restored.logCursor);
    rejoined.receive(JSON.parse(final.snapshot!));
    rejoined.receive(JSON.parse(final.snapshot!));
    const archive = await loadArchivedGame(engine.gameId);
    expect(archive?.log?.lines).toEqual(projectSeatSummary(engine, 1).log);
    expect(archive?.log?.lines.filter((row) => row.category === "final")).toHaveLength(1);
  });

  it.each(["主动离局", "房主解散"])("%s后不保留本席手牌和窥探回执", async (exit) => {
    const engine = authority();
    finishOpening(engine);
    armPhase(engine, { activeIndex: 1, turnPhase: "AwaitingJinnang" });
    giveJinnang(engine, 1, ["军情密探", "急行令"]);
    giveJinnang(engine, 0, ["冲车"]);
    setJinnangPiles(engine, ["布防"], []);
    serveRoom(roomFields(true));
    setController(controller);
    await controller.joinRoom("SAME");
    const socket = sockets[0];
    socket.open();
    hydrate(socket, engine);
    for (const targets of [undefined, [0]]) {
      submitAndDeliver(socket, engine, { type: "useJinnang", cardId: "军情密探", targets });
    }
    expect(useNetStore.getState().lastEvents).toContainEqual(
      expect.objectContaining({ kind: "peekApplied", hand: ["冲车"] }),
    );
    expect(useGameStore.getState().snapshot!.players[1].jinnangHand).toEqual(["急行令", "布防"]);
    if (exit === "主动离局") returnHome();
    else socket.receive({ type: "dismissed", roomId: "SAME" });
    expect(useGameStore.getState().seatView).toBeNull();
    expect(useGameStore.getState().snapshot).toBeNull();
    expect(useNetStore.getState().lastEvents).toBeNull();
    expect(controller.seatSnapshot).toBeNull();
    expect(() => controller.seatView).toThrow("尚未收到座位局面");
  });

  it.each([
    ["已收到后续开窗后", false],
    ["断线期间错过后续开窗后", true],
  ] as const)("%s重连，后续回执续在根锦囊", async (_opening, missed) => {
    const engine = authority();
    finishOpening(engine);
    const [source, neighbor] = unownedRoute(engine, 3);
    armPhase(engine, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
    giveJinnang(engine, 0, ["火烧连营", "识破诡计", "火烧连营"]);
    giveJinnang(engine, 1, ["识破诡计"]);
    placePlayer(engine, 0, source.index);
    grantProperty(engine, 1, source.propertyId, 3);
    grantProperty(engine, 1, neighbor.propertyId, 3);
    serveRoom(roomFields(true));
    await controller.joinRoom("SAME");
    let socket = sockets[0]!;
    socket.open();
    hydrate(socket, engine);

    const actions = () =>
      controller.publicActions
        .getState()[0]
        ?.actions.filter(({ source }) => source.kind === "jinnang");
    const announce = () => {
      submitAndDeliver(socket, engine, { type: "useJinnang", cardId: "火烧连营" });
      submitAndDeliver(socket, engine, {
        type: "useJinnang",
        cardId: "火烧连营",
        targets: [source.index],
      });
    };
    announce();
    const root = actions()?.[0];
    expect(root?.source).toEqual({ kind: "jinnang", seat: 0, cardId: "火烧连营" });
    const counter = { type: "respondReaction", seat: 1, use: true, cardId: "识破诡计" } as const;
    if (!missed) submitAndDeliver(socket, engine, counter);
    expect(actions()?.map(({ id }) => id)).toEqual([root?.id]);

    socket.disconnect();
    if (missed) expect(engine.submitCommand(counter)).toBeUndefined();
    controller.reconnect();
    socket = sockets[1]!;
    socket.open();
    const { logCursor } = hydrate(socket, engine);
    expect(actions()?.map(({ id }) => id)).toEqual([root?.id]);
    submitAndDeliver(socket, engine, {
      type: "respondReaction",
      seat: 0,
      use: true,
      cardId: "识破诡计",
    });
    const restored = actions()?.[0];
    expect(restored?.id).toBe(root?.id);
    const [attacker, defender] = engine.players;
    expect(
      readWarReport(controller.seatSnapshot!.log).some(
        ({ player, brief }) => player === defender.guohao && brief.includes("打出【识破诡计】"),
      ),
    ).toBe(true);
    expect(
      restored?.receipts.flatMap((entry) => (entry.kind === "notice" ? [entry.text] : [])),
    ).toEqual([
      `${attacker.guohao} 打出「火烧连营」`,
      `${defender.guohao} 打出「识破诡计」`,
      `${attacker.guohao} 反识破，${defender.guohao}的「识破诡计」作废`,
      `${attacker.guohao} 打出「识破诡计」`,
      `${attacker.guohao}的「火烧连营」恢复生效`,
    ]);
    expect(restored?.receipts.filter(({ kind }) => kind === "city")).toMatchObject([
      { tileIndex: source.index, holding: { defense: 17 }, cash: [{ seat: 0, amount: 15 }] },
      { tileIndex: neighbor.index, holding: { defense: 17 }, cash: [{ seat: 0, amount: 15 }] },
    ]);
    announce();
    expect(actions()).toHaveLength(2);
    expect(actions()?.[0].source).toEqual(root?.source);
    expect(actions()?.[0].id).not.toBe(root?.id);
    expect(actions()?.[1]).toBe(restored);

    // 两次攻城接在重连前缀之后。重复校准不能重记收支、重放旧牌或覆盖整份归档。
    const updates: GameControllerDiagnosticEvent[] = [];
    controller.subscribeDiagnostics((event) => updates.push(event));
    const { room, online } = recoveryRoom(engine);
    const shot = prepareDownlinkShot(room, online, [], true)(1, logCursor);
    const repeated: SnapshotMsg = JSON.parse(shot.snapshot!);
    expect(repeated.logOffset).toBe(logCursor.publicOffset);
    socket.receive(repeated);
    socket.receive(repeated);
    expect(updates.filter((event) => event.kind === "authorityLog")).toMatchObject([
      { source: "snapshot", offset: 0, count: logCursor.publicOffset },
      { source: "tail", offset: logCursor.publicOffset, count: repeated.log.length },
    ]);
    const current = controller.seatSnapshot!;
    const expected = projectSeatSummary(engine, 1);
    expect(current.log).toEqual(expected.log);
    expect(current.events).toEqual([]);
    expect(actions()).toHaveLength(2);
    const groups = readPublicActions(current, MAP.board, engine.turnNumber);
    const { hits } = readCityDamage(
      groups,
      engine.turnNumber,
      source.index,
      { pending: [], frame: null },
      null,
    );
    expect(hits.map((hit) => hit.actionId)).toEqual([root!.id, actions()![0].id]);
    const board = readSeatBoard(current.players, MAP);
    const income = groups.flatMap((group) =>
      group.actions.flatMap((action) => seatCashEntries(0, board, group, action, current.log)),
    );
    expect(income.filter((row) => row.city === source.index).map((row) => row.amount)).toEqual([
      15, 15,
    ]);
    const archive = await loadArchivedGame(engine.gameId);
    expect(archive?.log?.lines).toEqual(expected.log);
    expect(archive?.archiveFailures).toEqual([]);
  });

  it("断线错过下一座城的拦检窗，重连后抵达仍接回原掷骰", async () => {
    const engine = authority(3);
    finishOpening(engine);
    const [start, firstStop, early, secondStop, late, end] = unownedRoute(engine, 6);
    armPhase(engine, { activeIndex: 0, turnPhase: "Roll" });
    placePlayer(engine, 0, start.index);
    grantProperty(engine, 1, firstStop.propertyId, 1);
    grantProperty(engine, 2, secondStop.propertyId, 1);
    for (const city of [early, late, end]) grantProperty(engine, 0, city.propertyId, 1);
    giveJinnang(engine, 1, ["半路杀出"]);
    giveJinnang(engine, 2, ["半路杀出"]);
    pinDice(engine, "march", [5]);

    serveRoom(roomFields(true, false, 3), 2);
    await controller.joinRoom("SAME");
    const socket = sockets[0]!;
    socket.open();
    hydrate(socket, engine);
    const turn = engine.turnNumber;
    const handCount = controller.seatSnapshot!.players[0].jinnangHandCount;
    const marches = () =>
      controller.publicActions
        .getState()
        .find((group) => group.kind === "turn" && group.turn === turn)
        ?.actions.filter(({ source }) => source.kind === "march");

    submitAndDeliver(socket, engine, { type: "rollAndMove" });
    const first = controller.seatSnapshot!.pendingReaction;
    expect(first?.view).toMatchObject({
      kind: "march",
      userSeat: 0,
      ownerSeat: 1,
      tileIndex: firstStop.index,
    });
    const original = marches()?.[0];
    expect(original?.march).toMatchObject({ die: 5, arrival: null });

    socket.disconnect();
    expect(engine.submitCommand({ type: "respondReaction", seat: 1, use: false })).toBeUndefined();
    controller.reconnect();
    const recovered = sockets[1]!;
    recovered.open();
    hydrate(recovered, engine);
    expect(controller.seatSnapshot).toMatchObject({
      turnNumber: turn,
      turnPhase: "AwaitingReaction",
      pendingReaction: {
        view: { kind: "march", userSeat: 0, ownerSeat: 2, tileIndex: secondStop.index },
      },
    });
    expect(controller.seatSnapshot!.pendingReaction?.seq).not.toBe(first?.seq);
    expect(controller.seatSnapshot!.players[0].jinnangHandCount).toBe(handCount);
    expect(useFxStore.getState().marchReadout).toMatchObject({
      stage: "inspection",
      tileIndex: secondStop.index,
      walked: 3,
      totalSteps: 5,
    });
    expect(
      readWarReport(controller.seatSnapshot!.log).some(({ brief }) =>
        brief.includes(`${engine.players[2].guohao} 的城池，城主可打出【半路杀出】将其拦停`),
      ),
    ).toBe(true);

    submitAndDeliver(recovered, engine, { type: "respondReaction", seat: 2, use: false });
    expect(controller.seatSnapshot!.players[0].jinnangHandCount).toBe(handCount);
    expect(marches()).toMatchObject([
      {
        id: original?.id,
        march: {
          die: 5,
          arrival: { tileIndex: end.index, walked: 5 },
        },
      },
    ]);
  });

  it.each([
    ["保持连接收到摘要", false],
    ["按原座短断重连", true],
  ] as const)(
    "%s时旁观公道买卖，升级、变卖、交割和清偿仍是同一行动",
    async (_connection, reconnect) => {
      const engine = authority(3);
      finishOpening(engine);
      const [sale] = unownedRouteTo(engine, 1, "县");
      const [start, visit] = unownedRouteTo(engine, 2, "名");
      const [treasure] = takeTreasures(engine, "传国玉玺");
      armPhase(engine, { activeIndex: 0, turnPhase: "Roll" });
      placePlayer(engine, 0, start.index);
      grantProperty(engine, 0, sale.propertyId, 1);
      grantProperty(engine, 1, visit.propertyId, 1);
      giveTreasure(engine, 1, [treasure]);
      setCash(engine, 0, 550);
      pinDice(engine, "march", [1]);

      serveRoom(roomFields(true, false, 3), 2);
      await controller.joinRoom("SAME");
      let socket = sockets[0]!;
      socket.open();
      hydrate(socket, engine);
      const turn = engine.turnNumber;
      const trades = () =>
        controller.publicActions
          .getState()
          .find((group) => group.kind === "turn" && group.turn === turn)
          ?.actions.filter(({ source }) => source.kind === "trade");

      submitAndDeliver(socket, engine, { type: "rollAndMove" });
      expect(controller.seatSnapshot?.turnPhase).toBe("AwaitingTreasureOwner");
      submitAndDeliver(socket, engine, {
        type: "resolveTreasureOwner",
        action: { type: "fair", treasureId: treasure.id },
      });
      expect(trades()).toHaveLength(1);
      const upgrade = trades()?.[0];
      expect(upgrade?.receipts).toMatchObject([
        { kind: "city", tileIndex: visit.index, holding: { seat: 1, level: 2 } },
      ]);
      expect(controller.seatView.decisionPoint).toBeNull();

      if (reconnect) {
        socket.disconnect();
        controller.reconnect();
        socket = sockets[1]!;
        socket.open();
      }
      hydrate(socket, engine);
      expect(controller.seatSnapshot?.turnPhase).toBe("AwaitingBankruptcySettle");
      expect(controller.seatView.decisionPoint).toBeNull();
      submitAndDeliver(socket, engine, {
        type: "confirmBankruptcySettle",
        assets: [{ kind: "property", id: sale.propertyId }],
      });

      const buyer = controller.seatView.snapshot.players[0];
      expect(buyer.treasures.map(({ id }) => id)).toContain(treasure.id);
      expect(engine.treasureDeck.map(({ id }) => id)).not.toContain(treasure.id);
      expect(trades()).toHaveLength(1);
      expect(trades()?.[0]).toMatchObject({
        id: upgrade?.id,
        receipts: [
          { kind: "city", tileIndex: visit.index, holding: { seat: 1, level: 2 } },
          { kind: "notice", text: `${engine.players[0].guohao} 变卖「${sale.name}」 +750 两` },
          {
            kind: "trade",
            price: 1200,
            buyerSeat: 0,
            sellerSeat: 1,
            arrival: { tileIndex: visit.index },
          },
          { kind: "bankruptcy", amountPaid: 1200, saleProceeds: 750, cashAfter: 100 },
        ],
      });
    },
  );

  it("额外回合与两侧轮界跟随实际回次，重连补全五回合，跨过第六回合可再读开局", async () => {
    const engine = authority();
    finishOpening(engine, "prop-jinyang");
    const firstSeat = engine.activeIndex;
    const lastSeat = 1 - firstSeat;
    const extra = "挟天子以令诸侯";
    giveJinnang(engine, firstSeat, ["横征暴敛"]);
    giveJinnang(engine, lastSeat, [extra]);
    setJinnangPiles(engine, [], []);
    grantProperty(engine, lastSeat, "prop-jinyang", 1);
    serveRoom(roomFields(true));
    await controller.joinRoom("SAME");
    let socket = sockets[0]!;
    socket.open();
    hydrate(socket, engine);

    function endTurn() {
      armPhase(engine, { turnPhase: "AwaitingDecision" });
      submitAndDeliver(socket, engine, { type: "endDecision" });
    }
    const groups = () =>
      controller.publicActions.getState().map(({ kind, round, turn }) => [kind, round, turn]);
    armPhase(engine, { turnPhase: "AwaitingJinnang" });
    submitAndDeliver(socket, engine, { type: "useJinnang", cardId: "横征暴敛" });
    endTurn();
    submitAndDeliver(socket, engine, { type: "useJinnang", cardId: extra });
    endTurn();
    expect(engine).toMatchObject({ activeIndex: lastSeat, round: 1, turnNumber: 3 });
    expect(groups()).toEqual([
      ["turn", 1, 3],
      ["turn", 1, 2],
      ["turn", 1, 1],
      ["opening", 1, 0],
    ]);
    endTurn();
    expect(engine.turnPhase).toBe("AwaitingRoundSkillDraft");
    const { decisionPoint, decisionOptions, snapshot } = controller.seatView;
    expect(decisionPoint).toBeString();
    expect(decisionOptions).toEqual({ kind: "roundSkillDraft" });
    expect(snapshot.roundSkillDraft!.candidates.length).toBeGreaterThan(0);
    expect(snapshot.nextSkillDraftRound).toBeGreaterThan(engine.round);
    expect(groups()).toEqual([
      ["roundEnd", 1, 3],
      ["turn", 1, 3],
      ["turn", 1, 2],
      ["turn", 1, 1],
      ["opening", 1, 0],
    ]);
    answerRoundSkillDraft(engine, (command) => submitAndDeliver(socket, engine, command));
    expect(engine.turnNumber).toBe(4);
    expect(groups()).toEqual([
      ["turn", 2, 4],
      ["roundStart", 2, 4],
      ["roundEnd", 1, 3],
      ["turn", 1, 3],
      ["turn", 1, 2],
      ["turn", 1, 1],
      ["opening", 1, 0],
    ]);
    const income = controller.publicActions.getState().find((group) => group.kind === "roundEnd");
    expect(income?.actions.flatMap(({ receipts }) => receipts)).toContainEqual(
      expect.objectContaining({ kind: "round", number: 1, complete: true }),
    );

    socket.disconnect();
    armPhase(engine, { turnPhase: "AwaitingDecision" });
    expect(engine.submitCommand({ type: "endDecision" })).toBeUndefined();
    expect(engine.turnNumber).toBe(5);
    armPhase(engine, { turnPhase: "AwaitingJinnang" });
    giveJinnang(engine, engine.activeIndex, ["急行令"]);
    expect(engine.submitCommand({ type: "useJinnang", cardId: "急行令" })).toBeUndefined();
    controller.reconnect();
    socket = sockets[1]!;
    socket.open();
    hydrate(socket, engine);
    expect(groups()).toEqual([
      ["turn", 2, 5],
      ["turn", 2, 4],
      ["roundStart", 2, 4],
      ["roundEnd", 1, 3],
      ["turn", 1, 3],
      ["turn", 1, 2],
      ["turn", 1, 1],
      ["opening", 1, 0],
    ]);
    const recent = controller.publicActions.getState();
    expect(recent[0].actions[0].source).toMatchObject({ kind: "jinnang", cardId: "急行令" });
    expect(recent.find((group) => group.turn === 3 && group.kind === "turn")).toMatchObject({
      seat: lastSeat,
      extra: true,
    });
    endTurn();
    expect(engine).toMatchObject({ round: 3, turnNumber: 6 });
    const live = controller.publicActions.getState();
    expect(live.filter((group) => group.kind === "turn").map((group) => group.turn)).toEqual([
      6, 5, 4, 3, 2,
    ]);
    hydrate(socket, engine);
    const latest = readPublicActions(controller.seatSnapshot!, MAP.board, 2);
    expect(latest.map((group) => group.actions.map((action) => action.id))).toEqual(
      live.map((group) => group.actions.map((action) => action.id)),
    );
    const oldest = readPublicActions(controller.seatSnapshot!, MAP.board, 1, 1);
    expect(oldest.map((group) => group.kind)).toEqual(["turn", "opening"]);
    expect(oldest[0].actions[0].source).toMatchObject({
      kind: "jinnang",
      cardId: "横征暴敛",
    });
  });

  function withOneRetry(mapSource?: MapSource) {
    controller.destroy();
    let retry!: () => void;
    controller = new OnlineController(
      MAP,
      "guanzhong",
      {
        socketFactory,
        maxAttempts: 1,
        random: () => 0.5,
        timer: {
          setTimeout: (fn) => {
            retry = fn;
            return "retry";
          },
          clearTimeout: () => {
            throw new Error("本例已执行退避回调,不应残留退避定时器");
          },
        },
      },
      mapSource,
    );
    return () => retry();
  }

  it("自动重拨后只采纳本次拨号的版本检查，旧响应不能中断当前校准", async () => {
    const retry = withOneRetry();
    serveRoom(roomFields(true));
    await controller.joinRoom("SAME");
    const health = deferred<void>();
    globalThis.fetch = Object.assign(
      async () => {
        await health.promise;
        return Response.json({ ok: true, version: "other" });
      },
      { preconnect: globalThis.fetch.preconnect },
    );
    sockets[0].open();
    sockets[0].onerror!();
    sockets[0].disconnect();
    retry();
    const current = sockets[1];
    current.open();
    health.resolve();
    await Bun.sleep(0);
    expect(current.closes).toBe(0);
    expect(useNetStore.getState().connection).toBe("calibrating");

    // 升级失败时 WebSocket 可能先关闭，同次拨号的版本错误仍须提示。
    current.onerror!();
    current.disconnect();
    await Bun.sleep(0);
    expect(useNetStore.getState().connection).toBe("failed");
    expect(useNetStore.getState().connectionFailure).toContain("服务器 other");
  });

  it("自动重连只建连未收摘要时耗尽，手动恢复后原提交只在校准后重发", async () => {
    const retry = withOneRetry();
    const engine = authority();
    serveRoom(roomFields(true));
    await controller.joinRoom("SAME");
    sockets[0].open();
    hydrate(sockets[0], engine);
    expect(chooseCapital(engine.offeredCapitals[0])).toEqual({ status: "submitted" });
    sockets[0].disconnect();
    retry();
    sockets[1].open();
    sockets[1].receive({ type: "lobby", seatCount: 2, ...roomFields(true) });
    expect(sockets[1].sent).toEqual([]);
    sockets[1].disconnect();
    expect(useNetStore.getState().connection).toBe("gaveUp");

    controller.reconnect();
    sockets[2].open();
    sockets[2].disconnect();
    retry();
    sockets[3].open();
    expect(useNetStore.getState().reconnect).toEqual({ attempt: 1, max: 1 });
    expect(sockets[3].sent).toEqual([]);
    hydrate(sockets[3], engine);
    expect(sockets[3].sent).toEqual(sockets[0].sent);
    expect(useNetStore.getState().reconnect).toBeNull();
    sockets[3].disconnect();
    expect(useNetStore.getState().connection).toBe("closed");
    retry();
    expect(sockets).toHaveLength(5);
  });

  it("自动重连校准或退出后旧地图加载均不能覆盖当前会话", async () => {
    let mapReply = deferred<MapData>();
    let requested = deferred<void>();
    const mapSource: MapSource = {
      listMaps: async () => mapCatalog,
      loadMapData(id) {
        if (id !== "zhongyuan") throw new Error("意外地图 " + id);
        requested.resolve();
        return mapReply.promise;
      },
    };
    const retry = withOneRetry(mapSource);
    serveRoom(roomFields(false));
    await controller.joinRoom("SAME");
    setController(controller);
    const previous = sockets[0]!;
    previous.open();
    previous.receive({ type: "lobby", seatCount: 2, ...roomFields(false), mapId: "zhongyuan" });
    await requested.promise;
    previous.disconnect();
    retry(); // 真正驱动ReconnectingSocket的自动spawn,不走控制器手动reconnect。
    expect(sockets).toHaveLength(2);
    const current = sockets[1]!;
    current.open();
    current.receive({ type: "lobby", seatCount: 2, ...roomFields(false) });
    expect(controller.sessionReady).toBe(true);
    const map = controller.mapContext;
    const snapshot = useGameStore.getState().snapshot;
    mapReply.resolve(zhongyuanData as MapData);
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(controller.mapContext).toBe(map);
    expect(controller.seatSnapshot).toBeNull();
    expect(useGameStore.getState().snapshot).toBe(snapshot);
    expect(useNetStore.getState().mapId).toBe("guanzhong");
    // 同一异步资源边界的退出分支,不再另立重复地图回归。
    for (const outcome of ["resolve", "reject"] as const) {
      serveRoom(roomFields(false));
      await controller.joinRoom("SAME");
      setController(controller);
      const socket = sockets.at(-1)!;
      socket.open();
      mapReply = deferred<MapData>();
      requested = deferred<void>();
      socket.receive({ type: "lobby", seatCount: 2, ...roomFields(false), mapId: "zhongyuan" });
      await requested.promise;
      const replacement = replacementController(mapSource);
      setController(replacement); // 生产换会话入口销毁旧控制器。
      useNetStore.getState().reset();
      useNetStore.getState().pushHint("新会话提示");
      useGameStore.getState().setScreen("setup");
      const snapshot = useGameStore.getState().snapshot;
      if (outcome === "resolve") mapReply.resolve(zhongyuanData as MapData);
      else mapReply.reject(new Error("旧地图加载失败"));
      // 让本次响应的完整微任务链结束;不等待生产时钟或演出。
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      expect(getController()).toBe(replacement);
      expect(replacement.seatSnapshot).toBeNull();
      expect(useGameStore.getState().snapshot).toBe(snapshot);
      expect(useGameStore.getState().screen).toBe("setup");
      expect(useNetStore.getState().roomId).toBe("");
      expect(useNetStore.getState().hint).toBe("新会话提示");
      controller = replacement;
    }
  });

  it("退出后createRoom或joinRoom迟到均明确取消且不重新入座", async () => {
    for (const action of ["create", "join"] as const) {
      const reply = deferred<Response>();
      const sent = deferred<void>();
      globalThis.fetch = Object.assign(
        async (input: string | URL | Request) => {
          if (new URL(String(input)).pathname === "/health")
            return Response.json({ ok: true, version });
          sent.resolve();
          return reply.promise;
        },
        { preconnect: globalThis.fetch.preconnect },
      );
      setController(controller);
      const pending =
        action === "create" ? controller.createRoom({ seats: 2 }) : controller.joinRoom("SAME");
      await sent.promise;
      const replacement = replacementController();
      setController(replacement);
      useNetStore.getState().reset();
      reply.resolve(Response.json({ ok: true, seat: 1, seatToken: "late", ...roomFields(false) }));
      await expect(pending).rejects.toThrow("联机会话已结束");
      expect(getController()).toBe(replacement);
      expect(replacement.seatSnapshot).toBeNull();
      expect(useNetStore.getState().roomId).toBe("");
      expect(useNetStore.getState().mySeat).toBe(-1);
      expect(useNetStore.getState().connection).toBe("idle");
      expect(sockets).toHaveLength(0);
      controller = replacement;
    }
  });

  it("耗尽后复用原凭证,open/events/开局元数据均不解锁,当前摘要才放行上行", async () => {
    const engine = authority();
    expect(engine.currentSetupPlayerIndex).toBe(1);
    serveRoom(roomFields(true));
    await controller.joinRoom("SAME");
    const first = sockets[0]!;
    first.open();
    // 旧实现把 open 当完成:此处先红,不靠 reconnect 方法缺席证明回归。
    expect(useNetStore.getState().connection).toBe("calibrating");
    const opening = hydrate(first, engine);
    expect(controller.sessionReady).toBe(true);
    chooseCapital(engine.offeredCapitals[0]);
    expect(first.sent).toHaveLength(1);
    const original = JSON.parse(first.sent[0]!);
    expect(original).toEqual({
      type: "submit",
      submission: {
        roomId: "SAME",
        seat: 1,
        submissionId: expect.any(String),
        decisionPoint: opening.decisionPoint,
        cmd: { type: "pickCapital", tileIndex: engine.offeredCapitals[0]! },
      },
      requestId: expect.any(Number),
    });
    const readable = controller.seatSnapshot;
    const oldMessage = first.onmessage!;
    first.disconnect();
    expect(useNetStore.getState().connection).toBe("gaveUp");
    expect(controller.sessionReady).toBe(false);
    expect(controller.seatSnapshot).toEqual(readable);

    controller.reconnect();
    controller.reconnect();
    expect(sockets).toHaveLength(2);
    expect(first.readyState).toBe(3);
    expect(useNetStore.getState().connection).toBe("connecting");
    const current = sockets[1]!;
    const identity = new URL(first.url).searchParams.get("claim");
    expect(identity).toBeString();
    expect(new URL(current.url).searchParams.get("resume")).toBe(identity);
    expect(new URL(current.url).searchParams.get("token")).toBe("original-token");
    expect(controller.seat).toBe(1);
    expect(server.requests).toEqual([
      "http://recovery.test/health",
      "http://recovery.test/room/join",
    ]);
    oldMessage({ data: JSON.stringify({ type: "dismissed", roomId: "SAME" }) });
    expect(useNetStore.getState().dismissed).toBe(false);

    current.open();
    current.receive({ type: "lobby", seatCount: 2, ...roomFields(true) });
    current.receive(
      seatEventBatch(engine, 1, [
        { kind: "cashChanged", seat: 1, round: 0, turn: 0, delta: 999, reason: "income" },
      ]),
    );
    expect(useNetStore.getState().connection).toBe("calibrating");
    expect(controller.seatSnapshot).toEqual(readable);
    expect(useNetStore.getState().eventBatchSeq).toBe(0);
    chooseCapital(engine.offeredCapitals[0]);
    controller.setAutoPilot(false);
    expect(current.sent).toEqual([]);

    hydrate(current, engine);
    expect(controller.sessionReady).toBe(true);
    expect(useNetStore.getState().connection).toBe("open");
    expect(controller.diagnosticInteraction.pending).toBe(true);
    chooseCapital(engine.offeredCapitals[0]);
    expect(current.sent).toEqual(first.sent);
    current.receive({
      type: "submissionResult",
      outcome: "accepted",
      requestId: original.requestId,
      submissionId: original.submission.submissionId,
    });

    while (engine.phase === "Setup") {
      const result = engine.pickCapital(engine.currentSetupPlayerIndex, engine.offeredCapitals[0]!);
      expect(result.ok).toBe(true);
    }
    armPhase(engine, { turnPhase: "AwaitingJinnang", activeIndex: controller.seat });
    giveJinnang(engine, controller.seat, ["横征暴敛"]);
    hydrate(current, engine);
    expect(controller.interactive).toBe(true);
    current.disconnect();
    expect(controller.interactive).toBe(false);
    expect(useGameStore.getState().interactive).toBe(false);
    controller.reconnect();
    const third = sockets[2]!;
    third.open();
    expect(controller.dispatchIntent({ type: "pass" }).status).toBe("unavailable");
    controller.setAutoPilot(false);
    expect(third.sent).toEqual([]);
    const managed = hydrate(third, engine, { autoPilot: true, autopilotRevision: 1 });
    expect(controller.sessionReady).toBe(true);
    expect(controller.autoPilotOn).toBe(true);
    expect(controller.interactive).toBe(false);
    controller.setAutoPilot(false);
    const reclaim = JSON.parse(third.sent[0]!) as InboundMsg;
    expect(reclaim).toMatchObject({
      type: "submit",
      submission: {
        roomId: "SAME",
        seat: 1,
        decisionPoint: managed.autopilotDecisionPoint,
        cmd: { type: "setAutoPilot", on: false },
      },
    });
    if (reclaim.type !== "submit") throw new Error("收回操作未提交");
    expect(typeof reclaim.submission.submissionId).toBe("string");
    expect(typeof reclaim.requestId).toBe("number");
    third.receive({
      type: "submissionResult",
      outcome: "accepted",
      requestId: reclaim.requestId,
      submissionId: reclaim.submission.submissionId,
    });
    expect(controller.seatView.autopilotInteractive).toBe(false);
    const manual = hydrate(third, engine, { autopilotRevision: 2 });
    expect(controller.seatView.autopilotInteractive).toBe(true);
    expect(controller.dispatchIntent({ type: "pass" })).toEqual({ status: "submitted" });
    expect(JSON.parse(third.sent[1]!)).toMatchObject({
      type: "submit",
      submission: {
        roomId: "SAME",
        seat: controller.seat,
        decisionPoint: manual.decisionPoint,
        submissionId: expect.any(String),
        cmd: { type: "useJinnang", cardId: null },
      },
      requestId: expect.any(Number),
    });
  });

  it("重连摘要已经换局时，不重发旧局选都与托管，迟到的拒绝不影响新局", async () => {
    const previous = authority();
    serveRoom(roomFields(true));
    await controller.joinRoom("SAME");
    const first = sockets[0];
    first.open();
    hydrate(first, previous);
    expect(chooseCapital(previous.offeredCapitals[0]).status).toBe("submitted");
    controller.setAutoPilot(true);
    expect(first.sent).toHaveLength(2);
    first.disconnect();

    const next = authority();
    controller.reconnect();
    const current = sockets[1];
    current.open();
    hydrate(current, next);
    expect(current.sent).toEqual([]);
    expect(controller.seatView.capital?.selectedOption).toBeNull();
    expect(controller.seatView.autopilotInteractive).toBe(true);
    expect(chooseCapital(next.offeredCapitals[0]).status).toBe("submitted");
    const old = JSON.parse(first.sent[0]) as InboundMsg;
    current.receive({
      type: "submissionResult",
      submissionId: old.submission.submissionId,
      outcome: "rejected",
      reasonCode: "staleDecisionPoint",
      reason: "旧局选都已结束",
    });
    expect(useGameStore.getState().hint).toContain("上一局的操作已失效");
    expect(controller.interactive).toBe(false);
    expect(current.sent).toHaveLength(1);
  });

  it("原端在校准时才得知被替换，停止重发，点重新连接后主动取回", async () => {
    const engine = authority();
    serveRoom(roomFields(true));
    await controller.joinRoom("SAME");
    const first = sockets[0]!;
    first.open();
    hydrate(first, engine);
    chooseCapital(engine.offeredCapitals[0]);
    expect(first.sent).toHaveLength(1);
    first.disconnect();
    controller.reconnect();
    const retry = sockets[1]!;
    retry.open();
    retry.receive({ type: "replaced" });
    retry.disconnect();
    expect(useNetStore.getState()).toMatchObject({
      connection: "failed",
      dismissed: false,
      connectionFailure: expect.stringContaining("其他设备"),
    });
    expect(controller.diagnosticInteraction.pending).toBe(false);
    controller.reconnect();
    const current = sockets[2]!;
    const claim = new URL(current.url).searchParams.get("claim");
    expect(claim).toBeString();
    expect(claim).not.toBe(new URL(first.url).searchParams.get("claim"));
    current.open();
    hydrate(current, engine);
    expect(current.sent).toEqual([]);
    expect(controller.sessionReady).toBe(true);
  });

  it("校准期间锁住选都草稿，摘要保留仍能建都的候选", async () => {
    const engine = authority();
    serveRoom(roomFields(true));
    await controller.joinRoom("SAME");
    const first = sockets[0]!;
    first.open();
    hydrate(first, engine);
    const tileIndex = engine.offeredCapitals[0];
    expect(controller.dispatchIntent({ type: "selectCapital", tileIndex })).toEqual({
      status: "draft",
    });

    first.disconnect();
    controller.reconnect();
    const second = sockets[1]!;
    second.open();
    expect(controller.dispatchIntent({ type: "cancel" })).toEqual({
      status: "unavailable",
      reason: "连接未就绪",
    });
    hydrate(second, engine);
    expect(controller.seatView.capital).toMatchObject({
      selectedOption: { tileIndex },
      canConfirm: true,
    });

    second.disconnect();
    controller.reconnect();
    const third = sockets[2]!;
    third.open();
    setCash(engine, controller.seat, 0);
    const openings: (typeof controller.seatView.capital)[] = [];
    const unsubscribe = useNetStore.subscribe((state, previous) => {
      if (state.connection === "open" && previous.connection !== "open") {
        openings.push(controller.seatView.capital);
      }
    });
    try {
      hydrate(third, engine);
    } finally {
      unsubscribe();
    }
    expect(
      controller.seatView.capital?.options.find((option) => option.tileIndex === tileIndex),
    ).toMatchObject({ available: false, reason: "银两不足" });
    expect(openings).toMatchObject([{ selectedOption: null, canConfirm: false }]);
    expect(third.sent).toEqual([]);
  });

  async function beforeLevy() {
    const engine = authority();
    armPhase(engine, { phase: "Playing", turnPhase: "AwaitingJinnang", activeIndex: 0 });
    giveJinnang(engine, 0, ["横征暴敛"]);
    giveJinnang(engine, 1, ["识破诡计"]);
    serveRoom(roomFields(true));
    await controller.joinRoom("SAME");
    const socket = sockets[0]!;
    socket.open();
    return { engine, socket, ...hydrate(socket, engine) };
  }

  it("横征开窗事件先交出手答权，随后校准不续期也不重开已提交的应答", async () => {
    const { engine, socket, snapshot, logCursor } = await beforeLevy();
    expect(engine.submitCommand({ type: "useJinnang", cardId: "横征暴敛" })).toBeUndefined();
    const { room, online } = recoveryRoom(engine);
    const batch = engine.gameEvents;
    const calibrate = shouldCalibrate(engine, snapshot.turnPhase, batch);
    const shot = prepareDownlinkShot(room, online, batch, calibrate)(controller.seat, logCursor);
    if (shot.events === null || shot.snapshot === null) throw new Error("横征开窗缺少校准拍");
    socket.receive(JSON.parse(shot.events));
    const { reactionDeadlineAt, seatView } = useGameStore.getState();
    expect(seatView?.reaction?.canConfirm).toBe(true);
    expect(reactionDeadlineAt).toBeNumber();
    expect(controller.dispatchIntent({ type: "confirm" }).status).toBe("submitted");
    socket.receive(JSON.parse(shot.snapshot));
    expect(useGameStore.getState().reactionDeadlineAt).toBe(reactionDeadlineAt);
    expect(controller.dispatchIntent({ type: "confirm" }).status).toBe("unavailable");
    expect(socket.sent).toHaveLength(1);
  });

  it("开窗事件立即交出手答权，随后战报更新保留同一份应答选择和时限", async () => {
    const { engine, socket, logCursor } = await beforeLevy();
    submitAndDeliver(socket, engine, { type: "useJinnang", cardId: "横征暴敛" });
    const before = useGameStore.getState();
    expect(before.seatView?.reaction?.canConfirm).toBe(true);
    expect(before.reactionDeadlineAt).toBeNumber();

    const { message } = assembleGameLogDelta(engine, logCursor, Date.now());
    if (message === null) throw new Error("开窗缺少公开战报");
    socket.receive(message);
    const { seatView, snapshot } = useGameStore.getState();
    expect(snapshot!.log).toEqual([...before.snapshot!.log, ...message.lines]);
    expect(snapshot).toBe(controller.seatSnapshot);
    expect(seatView).toBe(controller.seatView);
    expect(seatView!.snapshot).toBe(snapshot!);
    expect(seatView?.reaction).toBe(before.seatView?.reaction);
    expect(controller.dispatchIntent({ type: "confirm" }).status).toBe("submitted");
  });

  it("托管受问席凭授权更新恢复手答，已答后等另一席时关闭交互", async () => {
    const engine = authority(3);
    armPhase(engine, { phase: "Playing", turnPhase: "AwaitingJinnang", activeIndex: 0 });
    giveJinnang(engine, 0, ["横征暴敛"]);
    for (const seat of [1, 2]) giveJinnang(engine, seat, ["识破诡计"]);
    engine.submitCommand({ type: "useJinnang", cardId: "横征暴敛" });
    serveRoom(roomFields(true, true, 3));
    await controller.joinRoom("SAME");
    const socket = sockets[0]!;
    socket.open();
    const managed = hydrate(socket, engine, { autoPilot: true, autopilotRevision: 1 });
    expect(useGameStore.getState().interactive).toBe(false);
    const { seat } = controller;
    const { room, online } = recoveryRoom(engine, { autopilotRevision: 2 });
    const { events, decisionCursor } = assembleDownlinkShot(room, online, seat, [], false, managed);
    if (events === null) throw new Error("收回托管后缺少授权更新");
    const update: EventBatchMsg = JSON.parse(events);
    expect(update.events).toEqual([]);
    expect(update.reactionTiming).toEqual({
      seq: engine.pendingReaction!.seq,
      remainingMs: engine.pendingReaction!.view.windowMs,
    });
    const point = update.decisionPoint;
    if (point === null) throw new Error("收回托管后缺少应答决策点");
    // 房间先送按席授权，再送大厅元数据。本席收到空批即可手答。
    expect(update.autopilot).toMatchObject({ on: false });
    socket.receive(update);
    expect(useGameStore.getState().interactive).toBe(true);
    socket.receive(lobbyView(room, online));
    expect(controller.seatView).toMatchObject({ decisionPoint: point, interactive: true });
    expect(controller.dispatchIntent({ type: "pass" })).toEqual({ status: "submitted" });
    const sent = JSON.parse(socket.sent.at(-1)!) as Extract<InboundMsg, { type: "submit" }>;
    expect(sent.submission.decisionPoint).toBe(point);
    if (sent.submission.cmd.type !== "respondReaction") throw new Error("缺少反应应答提交");
    engine.submitCommand(sent.submission.cmd);
    const shot = assembleDownlinkShot(room, online, seat, engine.gameEvents, false, decisionCursor);
    if (shot.events === null) throw new Error("手答后缺少事件批");
    socket.receive(JSON.parse(shot.events));
    expect(controller.seatView).toMatchObject({
      autopilot: update.autopilot,
      decisionPoint: null,
      interactive: false,
      reaction: { answered: true, canRespond: false },
    });
    expect(useGameStore.getState().interactive).toBe(false);
  });

  it("错误牌位只解除对应应答的提交锁，原窗可立即重答", async () => {
    const engine = authority();
    armPhase(engine, { phase: "Playing", turnPhase: "AwaitingJinnang", activeIndex: 0 });
    giveJinnang(engine, 0, ["横征暴敛"]);
    giveJinnang(engine, 1, ["识破诡计"]);
    engine.submitCommand({ type: "useJinnang", cardId: "横征暴敛" });

    serveRoom(roomFields(true));
    await controller.joinRoom("SAME");
    const socket = sockets[0]!;
    socket.open();
    hydrate(socket, engine);
    const reaction = controller.seatView.snapshot.pendingReaction?.view;
    expect(reaction).toMatchObject({
      targets: { kind: "seat", ids: [1] },
    });
    const latest = () => JSON.parse(socket.sent.at(-1)!) as Extract<InboundMsg, { type: "submit" }>;
    const observations: GameControllerDiagnosticEvent[] = [];
    controller.subscribeDiagnostics((event) => observations.push(event));
    const outcomes = () =>
      observations.filter((event) => event.kind === "command" && event.stage === "result");

    expect(controller.dispatchIntent({ type: "confirm" }).status).toBe("submitted");
    expect(controller.diagnosticInteraction.pending).toBe(true);
    socket.receive({ type: "error", error: "另一条消息失败" });
    expect(controller.diagnosticInteraction.pending).toBe(true);

    const { requestId } = latest();
    expect(requestId).toBeDefined();
    const rejectedFrame = {
      type: "submissionResult",
      submissionId: latest().submission.submissionId,
      outcome: "rejected",
      reasonCode: "invalidCandidate",
      reason: "所选反应锦囊不在该位置",
      requestId,
    } as const;
    socket.receive(rejectedFrame);
    expect(controller.diagnosticInteraction.pending).toBe(false);
    expect(useGameStore.getState().interactive).toBe(true);
    expect(controller.seatView.snapshot.pendingReaction?.view).toEqual(reaction);
    expect(outcomes()).toMatchObject([
      { id: requestId, outcome: "rejected", reason: "所选反应锦囊不在该位置" },
    ]);

    expect(controller.dispatchIntent({ type: "confirm" }).status).toBe("submitted");
    socket.receive(rejectedFrame);
    expect(controller.diagnosticInteraction.pending).toBe(true);
    const accepted = latest();
    const logOffset = engine.log.length;
    if (accepted.submission.cmd.type !== "respondReaction") throw new Error("缺少反应应答提交");
    submitAndDeliver(socket, engine, accepted.submission.cmd);
    expect(controller.seatView.snapshot.pendingReaction).toBeNull();
    expect(controller.seatSnapshot!.players[1].jinnangHand).toEqual([]);
    expect(outcomes()).toHaveLength(1);
    socket.receive({
      type: "submissionResult",
      submissionId: accepted.submission.submissionId,
      requestId: accepted.requestId!,
      outcome: "accepted",
      logOffset,
    });
    expect(outcomes()).toMatchObject([
      { id: requestId, outcome: "rejected" },
      { id: accepted.requestId, outcome: "accepted", logOffset },
    ]);
  });

  it.each(["断线", "传输失败"])("%s后从原座摘要重发", async (mode) => {
    const engine = authority(3);
    armPhase(engine, { phase: "Playing", turnPhase: "AwaitingJinnang", activeIndex: 1 });
    giveJinnang(engine, 1, ["兵粮寸断", "火烧连营", "兵粮寸断"]);
    serveRoom(roomFields(true, false, 3));
    await controller.joinRoom("SAME");
    const first = sockets[0]!;
    first.open();
    const opening = hydrate(first, engine);
    expect(controller.dispatchIntent({ type: "selectCard", handIndex: 2 }).status).toBe("draft");
    expect(controller.dispatchIntent({ type: "confirm" }).status).toBe("submitted");
    const sent = JSON.parse(first.sent[0]!) as Extract<InboundMsg, { type: "submit" }>;
    const results: GameControllerDiagnosticEvent[] = [];
    controller.subscribeDiagnostics((event) => {
      if (event.kind === "command" && event.stage === "result") results.push(event);
    });
    expect(sent).toMatchObject({
      type: "submit",
      submission: {
        roomId: "SAME",
        seat: 1,
        decisionPoint: opening.decisionPoint,
      },
    });
    expect(typeof sent.submission.submissionId).toBe("string");

    if (mode === "断线") {
      first.disconnect();
    } else {
      first.receive({ type: "error", requestId: sent.requestId! + 1, error: "另一条消息失败" });
      expect(controller.sessionReady).toBe(true);
      expect(controller.diagnosticInteraction.pending).toBe(true);
      first.receive({ type: "error", requestId: sent.requestId, error: "磁盘已满" });
      expect(useNetStore.getState()).toMatchObject({
        connection: "failed",
        connectionFailure: "磁盘已满",
      });
      expect(controller.diagnosticInteraction.pending).toBe(true);
      expect(first.closes).toBe(1);
    }
    controller.reconnect();
    const current = sockets[1]!;
    current.open();
    expect(current.sent).toHaveLength(0);
    const next = hydrate(current, engine, { decisionRevision: 1 });
    expect(next.decisionPoint).not.toBe(opening.decisionPoint);
    current.receive(next.snapshot);
    expect(current.sent).toEqual(first.sent);
    expect(controller.seatView.decisionPoint).toBe(next.decisionPoint);
    current.receive({
      type: "submissionResult",
      submissionId: sent.submission.submissionId,
      requestId: sent.requestId,
      outcome: "accepted",
      logOffset: 8,
    });
    expect(controller.diagnosticInteraction.pending).toBe(false);
    expect(results).toMatchObject([{ outcome: "accepted", logOffset: 8 }]);
    current.disconnect();
    controller.reconnect();
    sockets[2]!.open();
    sockets[2]!.receive(next.snapshot);
    expect(sockets[2]!.sent).toHaveLength(0);
  });

  it("缺少本席的大厅信息不能完成校准，完整的未选图大厅才恢复重试次数", async () => {
    const retry = withOneRetry();
    const lobby = { ...roomFields(false), mapId: null, type: "lobby" as const, seatCount: 2 };
    serveRoom(lobby);
    await controller.joinRoom("SAME");
    sockets[0].open();
    sockets[0].receive({ ...lobby, seats: lobby.seats.slice(0, 1) });
    expect(controller.sessionReady).toBe(false);
    expect(useNetStore.getState().connection).toBe("failed");
    controller.reconnect();
    sockets[1].disconnect();
    retry();
    sockets[2].open();
    sockets[2].receive(lobby);
    expect(controller.sessionReady).toBe(true);
    expect(useNetStore.getState().reconnect).toBeNull();
    sockets[2].disconnect();
    retry();
    expect(sockets).toHaveLength(4);
  });

  it("未开局大厅以当前lobby完成校准,再次耗尽仍可恢复且销毁后不复活", async () => {
    serveRoom(roomFields(false), 0);
    await controller.createRoom({ seats: 2 });
    sockets[0]!.open();
    expect(useNetStore.getState().connection).toBe("calibrating");
    await expect(controller.pickMap("zhongyuan")).rejects.toThrow("本席连接未就绪");
    sockets[0]!.receive({ type: "lobby", seatCount: 2, ...roomFields(false) });
    expect(controller.sessionReady).toBe(true);
    sockets[0]!.disconnect();
    await expect(controller.startGame()).rejects.toThrow("本席连接未就绪");
    controller.reconnect();
    sockets[1]!.disconnect();
    expect(useNetStore.getState().connection).toBe("gaveUp");
    controller.reconnect();
    expect(sockets).toHaveLength(3);
    const current = sockets[2]!;
    const open = current.onopen!;
    const message = current.onmessage!;
    controller.destroy();
    open();
    message({ data: JSON.stringify({ type: "lobby", seatCount: 2, ...roomFields(false) }) });
    controller.reconnect();
    expect(controller.sessionReady).toBe(false);
    expect(sockets).toHaveLength(3);
    expect(current.closes).toBe(1);
    expect(server.requests).toEqual([
      "http://recovery.test/health",
      "http://recovery.test/room/new",
    ]);
  });
});
