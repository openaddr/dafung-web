import { expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readVictoryTurns } from "@app/fx/victory-turns";
import { createMemorySocketPair } from "@dafung/core/room/memory-transport";
import { submissionMsg, type SubmissionResultMsg } from "@dafung/core/protocol/wire";
import { SeatConnections } from "@dafung/core/room/seat-connections";
import { RoomRegistry } from "@dafung/core/room/room";
import { FileRoomPersistence } from "../../apps/server/src/room-persistence";
import { MAP } from "../../scripts/engine-helpers";
import { HeadlessLobby } from "../../scripts/headless-lobby";
import { HeadlessPlayer } from "../../scripts/headless-player";
import { OnlineClient } from "../../scripts/online-client";
import { GUEST_LEVY_SEED } from "./guanzhong-opening";
import { startProductionRoomServer } from "./production-server";
import { eventFrame, isReceipt } from "./seat-frames";

const opening = { seats: 2, seed: GUEST_LEVY_SEED, target: 3100 };
const mapId = "guanzhong";
const timeoutMs = 3_000;

interface PlayerRoom {
  roomId: string;
  sockets: [OnlineClient, OnlineClient];
}

/** 两种传输只需要提供原座连接。每一步的选项、路线和真值经下行读取。 */
async function playToTheEnd({ roomId, sockets }: PlayerRoom) {
  const players = await Promise.all(
    sockets.map(async (socket, seat) => {
      const player = new HeadlessPlayer(roomId, seat);
      await player.connect(socket, timeoutMs);
      const summary = socket.snapshot;
      expect(summary).toMatchObject({ roomId, mapId, started: true });
      expect(summary).not.toHaveProperty("treasureDeck");
      expect(summary).not.toHaveProperty("rngState");
      expect(summary).not.toHaveProperty("events");
      expect(player.view.snapshot).not.toHaveProperty("treasureDeck");
      return player;
    }),
  );
  const points = new Map<string, number>();
  function numberPoint(point: string | null) {
    if (point === null) return null;
    const known = points.get(point);
    if (known !== undefined) return known;
    const next = points.size + 1;
    points.set(point, next);
    return next;
  }
  const trace: unknown[] = [];
  const readOffsets = sockets.map(() => 0);
  function record(step: string, receipt?: SubmissionResultMsg) {
    const states = players.map((player) => {
      const view = player.view;
      // 日志可由独立帧交付，等末行到达后再对账整份战报。
      const {
        gameId: _game,
        log: _log,
        logCount: _logCount,
        events: _events,
        ...state
      } = view.snapshot;
      return {
        state,
        point: numberPoint(view.decisionPoint),
        options: view.decisionOptions,
        interactive: view.interactive,
        autopilot: view.autopilot && {
          point: numberPoint(view.autopilot.decisionPoint),
          on: view.autopilot.on,
          interactive: view.autopilotInteractive,
        },
        chosenCapital: view.capital?.selectedOption,
      };
    });
    const events = sockets.map(({ frames }, seat) => {
      const batch = frames
        .slice(readOffsets[seat])
        .flatMap((frame) => (frame.type === "events" ? frame.events : []));
      readOffsets[seat] = frames.length;
      return batch;
    });
    const { requestId: _request, submissionId: _submission, ...outcome } = receipt ?? {};
    trace.push(structuredClone({ step, states, events, outcome }));
  }
  const waitReceipt = (seat: number, label: string) =>
    sockets[seat].waitFor(isReceipt, label, timeoutMs);
  async function accepted(seat: number, label: string) {
    const receipt = await waitReceipt(seat, label);
    expect(receipt.outcome).toBe("accepted");
    expect(Number.isSafeInteger(receipt.requestId)).toBe(true);
    return receipt;
  }

  record("开局");
  for (let index = 0; index < opening.seats; index++) {
    const seat = players[0].view.snapshot.currentSetupPlayerIndex;
    const actor = players[seat];
    const observer = players[1 - seat];
    const { decisionPoint, capital } = actor.view;
    const candidate = capital?.options.find((option) => option.available);
    if (decisionPoint === null || candidate === undefined)
      throw new Error(`座位 ${seat} 缺少选都授权`);
    expect(actor.view.interactive).toBe(true);
    expect(observer.view).toMatchObject({ decisionPoint: null, interactive: false, capital: null });
    expect(observer.view.decisionOptions).toBeUndefined();
    expect(actor.act({ type: "selectCapital", tileIndex: candidate.tileIndex })).toEqual({
      status: "draft",
    });
    record(`草选都城 ${seat}`);
    expect(actor.act({ type: "confirm" })).toEqual({ status: "submitted" });
    const receipt = await accepted(seat, "选都回执");
    await Promise.all(
      sockets.map((socket) =>
        socket.waitSnapshot(
          (frame) => frame.currentDraftIndex === index + 1,
          "选都落定",
          timeoutMs,
        ),
      ),
    );
    for (const player of players) {
      expect(player.view.snapshot.players[seat]).toMatchObject({
        capitalIndex: candidate.tileIndex,
        position: candidate.tileIndex,
      });
      expect(player.view.decisionPoint).not.toBe(decisionPoint);
    }
    record(`确认都城 ${seat}`, receipt);
    if (index === 0) {
      const late = {
        roomId,
        seat,
        submissionId: "迟到的首城",
        decisionPoint,
        cmd: { type: "pickCapital", tileIndex: candidate.tileIndex },
      } as const;
      sockets[seat].sendRaw(submissionMsg(late, 101));
      const rejected = await waitReceipt(seat, "迟到选都");
      expect(rejected).toEqual({
        type: "submissionResult",
        submissionId: late.submissionId,
        requestId: 101,
        outcome: "rejected",
        reasonCode: "staleDecisionPoint",
        reason: "这一步已经结束，无法再选择都城",
      });
      const nextPoint = observer.view.decisionPoint;
      expect(nextPoint).not.toBeNull();
      sockets[seat].sendRaw(submissionMsg(late, 102));
      expect(await waitReceipt(seat, "重发迟到选都")).toEqual({ ...rejected, requestId: 102 });
      expect(observer.view.decisionPoint).toBe(nextPoint);
      expect(sockets[1 - seat].frames.some(isReceipt)).toBe(false);
      record("迟到选都及重发", rejected);
    }
  }

  const actor = players[1];
  // 首动席从所选都城走四步，终点须是可购的名城。
  const { cities, seats } = actor.queries.board;
  const from = seats[1].capitalIndex;
  const { tile: destination, owner, property } = cities[(from + 4) % cities.length];
  expect(owner).toBeNull();
  expect(property.tier).toBe("名");
  expect(players[0].view.snapshot.players[1]).toMatchObject({
    jinnangHand: [],
    jinnangHandCount: 4,
  });
  const originalHand = [...actor.view.snapshot.players[1].jinnangHand];
  expect(originalHand[1]).toBe("投石");
  expect(actor.act({ type: "selectCard", handIndex: 1 })).toEqual({ status: "draft" });
  for (const type of ["confirm", "cancel"] as const) {
    expect(actor.act({ type })).toEqual({ status: "submitted" });
    const receipt = await accepted(1, "投石目标段回执");
    await sockets[1].waitFor(eventFrame("jinnangTargetStepChanged"), "投石目标段", timeoutMs);
    expect(actor.view.jinnang?.stage).toBe(type === "confirm" ? "target" : "hand");
    expect(actor.view.snapshot.pendingJinnang).toEqual(
      type === "confirm" ? { cardId: "投石", handIndex: 1 } : null,
    );
    expect(players[0].view.snapshot.pendingJinnang).toBeNull();
    record(`投石目标段 ${type}`, receipt);
  }
  const cashBeforeLevy = actor.view.snapshot.players.map(({ cash }) => cash);
  expect(actor.view.snapshot.activeIndex).toBe(1);
  const levy = actor.view.jinnang?.options.find(({ id }) => id === "横征暴敛");
  if (levy?.handIndex === undefined) throw new Error("首动席没有横征暴敛");
  expect(actor.act({ type: "selectCard", handIndex: levy.handIndex })).toEqual({ status: "draft" });
  expect(actor.act({ type: "confirm" })).toEqual({ status: "submitted" });
  const levyReceipt = await accepted(1, "横征暴敛回执");
  await Promise.all(
    sockets.map((socket) =>
      socket.waitSnapshot(
        (frame) => frame.jinnangDiscard.includes("横征暴敛"),
        "横征暴敛结算",
        timeoutMs,
      ),
    ),
  );
  for (const player of players) {
    expect(player.view.snapshot.players.map(({ cash }) => cash)).toEqual([
      cashBeforeLevy[0] - 20,
      cashBeforeLevy[1] + 20,
    ]);
  }
  expect(originalHand).toEqual(["横征暴敛", ...actor.view.snapshot.players[1].jinnangHand]);
  record("横征暴敛", levyReceipt);

  expect(actor.act({ type: "pass" })).toEqual({ status: "submitted" });
  const passReceipt = await accepted(1, "停止出牌回执");
  await Promise.all(
    sockets.map((socket) =>
      socket.waitFor(
        (frame) =>
          frame.type === "events" &&
          frame.events.some(
            (event) => event.kind === "jinnangPhaseResumed" && event.turnPhase === "Roll",
          ),
        "自动起摇前的事件批",
        timeoutMs,
      ),
    ),
  );
  for (const player of players) expect(player.view.decisionPoint).toBeNull();
  record("停止出牌", passReceipt);

  const marches = await Promise.all(
    sockets.map((socket) => socket.waitFor(eventFrame("landingResolved"), "公开行军", timeoutMs)),
  );
  for (const [seat, player] of players.entries()) {
    expect(player.view.snapshot.lastLandOutcome).toMatchObject({
      kind: "PropertyAvailable",
      propertyId: destination.propertyId,
    });
    expect(player.marches).toEqual(
      marches[seat].events.filter((event) => event.kind === "marchArrived"),
    );
    expect(player.marches).toHaveLength(1);
    expect(player.marches[0]).toMatchObject({
      seat: 1,
      tileIndex: destination.index,
      path: { from, landIndex: destination.index },
    });
  }
  const buyerCash = actor.view.snapshot.players[1].cash;
  const land = actor.view.decisionOptions;
  if (land?.kind !== "landDecision") throw new Error("行军后首动席缺少购城选项");
  expect(land.options.find(({ command }) => command === "buyProperty")).toMatchObject({
    cost: 2300,
    available: true,
  });
  expect(players[0].view.decisionOptions).toBeUndefined();
  record(`${destination.name}行军及购城选项`);

  expect(actor.act({ type: "chooseLand", command: "buyProperty" })).toEqual({
    status: "submitted",
  });
  const bought = await accepted(1, "购城回执");
  for (const [seat, player] of players.entries()) {
    const end = await sockets[seat].waitFor(eventFrame("gameOver"), "公开终局", timeoutMs);
    expect(end.events.find((event) => event.kind === "propertyBought")).toMatchObject({
      seat: 1,
      propertyId: destination.propertyId,
      price: 2300,
    });
    expect(end.events.find((event) => event.kind === "gameOver")).toMatchObject({
      seat: 0,
      reason: "TargetNetWorth",
    });
    expect(player.view.snapshot).toMatchObject({
      phase: "GameOver",
      isOver: true,
      winner: "p0",
      winReason: "TargetNetWorth",
    });
    expect(player.view.snapshot.players[0].netWorth).toBe(3480);
    expect(player.queries.warlords[1].cash).toBe(buyerCash - 2300);
    expect(player.queries.board.cities[destination.index].owner).toMatchObject({
      seat: 1,
      level: 1,
      defense: 40,
    });
    expect(player.view.decisionPoint).toBeNull();
  }
  record("购城结算及终局", bought);
  const reports = await Promise.all(
    sockets.map(async (socket, seat) => {
      await socket.waitFor(
        (frame) =>
          frame.type === "gameLog" && frame.lines.some((line) => line.category === "final"),
        "终局日志",
        timeoutMs,
      );
      let offset = 0;
      for (const frame of socket.frames) {
        if (frame.type === "snapshot") {
          expect(frame.logOffset).toBe(offset);
          offset += frame.log.length;
          expect(frame.logCount).toBe(offset);
        }
        if (frame.type === "gameLog") {
          expect(frame.offset).toBe(offset);
          offset += frame.lines.length;
        }
      }
      expect(players[seat].view.snapshot.logCount).toBe(offset);
      return players[seat].queries.warReport;
    }),
  );
  expect(reports[0]).toEqual(reports[1]);
  expect(sockets[0].frames.some(eventFrame("jinnangTargetStepChanged"))).toBe(false);
  const reviews = players.map((player) =>
    readVictoryTurns(player.view.snapshot.log, MAP.board.tiles),
  );
  expect(reviews[0]).toEqual(reviews[1]);
  expect(reviews[0].victor.cash).toBe(3480);
  expect(reviews[0].turns).toMatchObject([{ actor: 1, round: 1, turn: 1 }]);
  return { trace, reports, review: reviews[0] };
}

async function playViaWebSocket() {
  const server = await startProductionRoomServer();
  const lobbies: HeadlessLobby[] = [];
  try {
    const host = await HeadlessLobby.createRoom(server.base, opening);
    lobbies.push(host);
    const { roomId } = host.room;
    const guest = await HeadlessLobby.joinRoom(server.base, roomId);
    lobbies.push(guest);
    await host.pickMap(mapId);
    await host.startGame();
    return await playToTheEnd({ roomId, sockets: [host.connection, guest.connection] });
  } finally {
    for (const lobby of lobbies) lobby.close();
    await server.close();
  }
}

async function playViaMemorySocket() {
  const directory = mkdtempSync(join(tmpdir(), "dafung-parity-"));
  const registry = new RoomRegistry(new FileRoomPersistence(directory));
  const { seats: seatCount, ...hostConfig } = opening;
  const { room, token } = registry.createRoom({ seatCount, botIdx: new Set(), hostConfig });
  const { roomId } = room;
  const sockets: OnlineClient[] = [];
  const connections = new SeatConnections(registry);
  function connect(seat: number, token: string) {
    const pair = createMemorySocketPair(seat);
    const url = `ws://localhost/ws?room=${roomId}&seat=${seat}&token=${token}`;
    const connection = OnlineClient.attach(url, pair.client);
    sockets.push(connection);
    connections.connect(roomId, seat, token, pair.host);
    return connection;
  }
  try {
    const guest = registry.joinSeat(roomId);
    const seated: PlayerRoom["sockets"] = [connect(0, token), connect(1, guest.token)];
    registry.setMap(roomId, mapId, token, new Set([mapId]));
    await registry.startGame(roomId, token, connections.broadcast, () => MAP);
    return await playToTheEnd({ roomId, sockets: seated });
  } finally {
    connections.dismissRoom(roomId, token);
    for (const socket of sockets) socket.close();
    rmSync(directory, { recursive: true, force: true });
  }
}

it("同一开局在生产 WebSocket 和内存双工逐步对账，购城达成资产终局", async () => {
  const [websocket, memory] = await Promise.allSettled([playViaWebSocket(), playViaMemorySocket()]);
  if (websocket.status === "rejected") throw websocket.reason;
  if (memory.status === "rejected") throw memory.reason;
  expect(memory.value).toEqual(websocket.value);
}, 10_000);
