import { afterAll, beforeAll, expect, test } from "bun:test";
import { LOBBY_VERSION_HEADER, LobbyApi } from "@dafung/core/protocol/lobby-api";
import type { WireRoomFields } from "@dafung/core/protocol/wire";
import { version } from "../../package.json";
import { HeadlessLobby } from "../../scripts/headless-lobby";
import { HeadlessPlayer } from "../../scripts/headless-player";
import type { DualClientObservation } from "./dual-client-observation";
import { DualClientProcess } from "./dual-client-process";
import { startProductionRoomServer } from "./production-server";

const WAIT_MS = 5_000;
let server: Awaited<ReturnType<typeof startProductionRoomServer>>;
let serverBase: string;

async function waitForAndroid(
  client: DualClientProcess,
  matches: (view: DualClientObservation) => boolean,
  expected: string,
): Promise<DualClientObservation> {
  const deadline = performance.now() + WAIT_MS;
  for (;;) {
    const view = await client.observe();
    if (matches(view)) return view;
    if (performance.now() >= deadline)
      throw new Error(`安卓端未收到${expected}，已收下行 ${view.wire.receivedTypes.join(",")}`);
    await Bun.sleep(10);
  }
}

beforeAll(async () => {
  server = await startProductionRoomServer();
  serverBase = server.base;
});

afterAll(async () => {
  await server?.close();
});

test("房主调整指定电脑席位，来宾同步占席变化后可加入释放的座位", async () => {
  const api = new LobbyApi(
    () => serverBase,
    (url, init) => fetch(url, init),
    version,
  );
  const host = await HeadlessLobby.createRoom(serverBase, { seats: 4, seed: 0, bot: "" });
  let guest: HeadlessLobby | undefined;
  try {
    const { roomId } = host.room;
    guest = await HeadlessLobby.joinRoom(serverBase, roomId);
    await expect(guest.setBotSeat(2, true)).rejects.toMatchObject({ status: 403 });
    await expect(host.setBotSeat(1, true)).rejects.toMatchObject({ status: 409 });

    await host.setBotSeat(2, true);
    const filled = await guest.waitForLobby((room) => room.seats[2].kind === "bot");
    expect(filled.seats[2]).toMatchObject({ taken: true, online: false });
    expect((await api.joinRoom(roomId)).seat).toBe(3);
    await expect(host.setBotSeat(3, true)).rejects.toMatchObject({ status: 409 });
    await expect(api.joinRoom(roomId)).rejects.toMatchObject({ status: 409 });

    await host.setBotSeat(2, false);
    await guest.waitForLobby(
      (room) => room.seats[3].taken && room.seats[2].kind === "human" && !room.seats[2].taken,
    );
    expect((await api.joinRoom(roomId)).seat).toBe(2);
    await host.pickMap("guanzhong");
    await host.startGame();
    await expect(host.setBotSeat(2, false)).rejects.toMatchObject({ status: 409 });
  } finally {
    host.close();
    guest?.close();
  }
});

function postRoom(body: string) {
  return fetch(serverBase + "/room/new", {
    method: "POST",
    headers: { "content-type": "application/json", [LOBBY_VERSION_HEADER]: version },
    body,
  });
}

test("建房参数无效时指出字段，不创建房间", async () => {
  const before = await (await fetch(serverBase + "/health")).json();
  async function reject(field: string, body: string) {
    const response = await postRoom(body);
    expect(response.status, body).toBe(400);
    expect(await response.json()).toMatchObject({
      ok: false,
      error: expect.stringContaining(field),
    });
  }
  // 直接发数字原文。先转成 JS number 会提前舍入或下溢，掩盖非法输入。
  await reject("seed", '{"seed":4503599627370496.5}');
  await reject("seed", '{"seed":1e-400}');
  await reject("seats", '{"seats":2.0000000000000001}');
  await reject("target", '{"target":3900.0000000000001}');
  for (const [field, values] of Object.entries({
    seed: [1.5, "12", "12abc", null, Number.MAX_SAFE_INTEGER + 1],
    bot: ["1x", "1.5", "1,,2", "1,", "-1", "0", "1,3", [1], null],
    target: [3900.5],
  })) {
    for (const value of values) await reject(field, JSON.stringify({ seats: 3, [field]: value }));
  }
  expect(await (await fetch(serverBase + "/health")).json()).toMatchObject({ rooms: before.rooms });
});

test("建房允许小数点和指数写法表示的安全整数", async () => {
  const response = await postRoom('{"seats":3.0,"seed":-120E-1,"target":3.9e3}');
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ ok: true, seatCount: 3 });
});

test("服务端在建房前拒绝版本缺失或不同的客户端", async () => {
  const before = await (await fetch(serverBase + "/health")).json();
  const preflight = await fetch(serverBase + "/room/new", {
    method: "OPTIONS",
    headers: {
      origin: "http://tauri.localhost",
      "access-control-request-method": "POST",
      "access-control-request-headers": "content-type, x-dafung-version",
    },
  });
  expect(preflight.status).toBe(204);
  expect(preflight.headers.get("access-control-allow-headers")).toContain("x-dafung-version");
  for (const clientVersion of [null, "2026.12.10"]) {
    const headers = new Headers({ "content-type": "application/json" });
    if (clientVersion !== null) headers.set("x-dafung-version", clientVersion);
    const response = await fetch(serverBase + "/room/new", {
      method: "POST",
      headers,
      body: JSON.stringify({ seats: 2 }),
    });
    expect(response.status).toBe(409);
    const error = await response.json();
    expect(error.error).toContain(version);
    expect(error.error).toContain(clientVersion ?? "未报告");
  }
  expect(await (await fetch(serverBase + "/health")).json()).toMatchObject({
    version,
    rooms: before.rooms,
  });
});

test("安卓端在占座前提示未报告发版号的服务器", async () => {
  const requests: string[] = [];
  const legacy = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname;
      requests.push(`${request.method} ${path}`);
      if (path === "/health") return Response.json({ ok: true, rooms: 1 });
      return Response.json({ ok: false, error: "房间不存在" }, { status: 404 });
    },
  });
  const android = new DualClientProcess("安卓来宾", legacy.url.origin);
  try {
    await expect(android.request({ kind: "joinRoom", roomId: "QNAM" })).rejects.toThrow(
      `客户端 ${version}，服务器 未报告`,
    );
    expect(requests).toEqual(["GET /health"]);
    const state = await android.observe();
    expect(state.net.roomId).toBe("");
    expect(state.wire.urls).toHaveLength(0);
  } finally {
    try {
      await android.close();
    } finally {
      await legacy.stop(true);
    }
  }
});

test("原座凭证有效时仍拒绝不同版本的 WebSocket", async () => {
  const host = await HeadlessLobby.createRoom(serverBase, { seats: 2 });
  try {
    const url = new URL(host.connection.url);
    url.protocol = "http:";
    url.searchParams.set("version", "2026.12.10");
    const response = await fetch(url, {
      headers: {
        connection: "Upgrade",
        upgrade: "websocket",
        "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
        "sec-websocket-version": "13",
      },
      signal: AbortSignal.timeout(WAIT_MS),
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      ok: false,
      version,
      error: expect.stringContaining("2026.12.10"),
    });
  } finally {
    try {
      await host.dismissRoom();
    } finally {
      host.close();
    }
  }
});

test("安卓漏收替换通知，已排队的自动重连不挤走无界面玩家，明确取回后才换座", async () => {
  const host = await HeadlessLobby.createRoom(serverBase, { seats: 2, seed: 1 });
  const { roomId } = host.room;
  const android = new DualClientProcess("安卓来宾", serverBase, "held");
  let next: HeadlessLobby | undefined;
  try {
    const { credentials, seat } = await android.request({ kind: "joinRoom", roomId });
    await host.pickMap("guanzhong");
    await host.startGame();
    await waitForAndroid(android, (v) => v.hydrated, "选都摘要");
    await android.request({ kind: "closeSocket" });
    await waitForAndroid(android, (v) => v.wire.retryPending === 1, "排队重连");
    next = await HeadlessLobby.reconnect(serverBase, { ...credentials!, seat });
    const player = new HeadlessPlayer(roomId, seat);
    await player.connect(next.connection);
    await android.request({ kind: "advanceReconnect" });
    const stopped = await waitForAndroid(
      android,
      (v) => v.net.connection === "failed" || v.sessionReady,
      "重连结果",
    );
    expect(stopped.net.connectionFailure).toContain("其他设备");
    expect(stopped.wire.retryPending).toBe(0);
    expect(player.act({ type: "setAutoPilot", on: true })).toEqual({ status: "submitted" });
    await player.readUntil((m) => m.type === "submissionResult", "托管回执");
    await android.request({ kind: "reconnect" });
    const taken = await waitForAndroid(android, (v) => v.sessionReady, "主动取回原座");
    expect(taken.net.seats[seat]).toMatchObject({ online: true, autoPilot: true });
    await next.connection.waitClosed(WAIT_MS);
    expect(player.connectionFailure).toContain("其他设备");
    expect(player.view.autopilotInteractive).toBe(false);
  } finally {
    next?.close();
    await android.close();
    host.close();
  }
});

test("无界面与安卓经真实房间入座、开局，安卓主动离开后保留原座", async () => {
  let host: HeadlessLobby | undefined;
  let guest: HeadlessLobby | undefined;
  let android: DualClientProcess | undefined;
  try {
    host = await HeadlessLobby.createRoom(serverBase, { seats: 3, seed: 4, target: 4300 });
    const { roomId } = host.room;
    await host.pickMap("zhongyuan");
    guest = await HeadlessLobby.joinRoom(serverBase, roomId.toLowerCase());
    const mapId = "guanzhong";
    await host.pickMap(mapId);
    android = new DualClientProcess("安卓来宾", serverBase, "held");
    const admitted = await android.request({ kind: "joinRoom", roomId });
    expect(host.room).toMatchObject({ seat: 0, host: 0, started: false, mapId: null });
    expect(guest.room).toMatchObject({
      roomId,
      seat: 1,
      host: 0,
      mapId: "zhongyuan",
      customTarget: 4300,
    });
    expect(admitted.net.mySeat).toBe(2);
    expect(admitted.credentials).toMatchObject({ roomId, seatToken: expect.any(String) });
    expect(
      new Set([host.room.seatToken, guest.room.seatToken, admitted.credentials!.seatToken]).size,
    ).toBe(3);

    const wrongSeat = new URL(host.connection.url);
    wrongSeat.protocol = "http:";
    wrongSeat.searchParams.set("seat", String(guest.room.seat));
    const upgrade = await fetch(wrongSeat, {
      headers: {
        connection: "Upgrade",
        upgrade: "websocket",
        "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
        "sec-websocket-version": "13",
      },
      signal: AbortSignal.timeout(WAIT_MS),
    });
    expect(upgrade.status).toBe(401);
    await expect(guest.pickMap("zhongyuan")).rejects.toMatchObject({
      status: 403,
      message: "仅 host 可选图",
    });

    const mapVisible = (room: WireRoomFields) =>
      room.roomId === roomId &&
      room.mapId === mapId &&
      !room.started &&
      room.seats.length === 3 &&
      room.seats.every((seat) => seat.taken && seat.online);
    const seats = [host, guest];
    const lobbies = await Promise.all(
      seats.map((member) => member.waitForLobby(mapVisible, WAIT_MS)),
    );
    for (const room of lobbies) expect(room).toMatchObject({ customTarget: 4300 });
    const ready = await waitForAndroid(
      android,
      (view) => view.sessionReady && mapVisible(view.net),
      "大厅地图",
    );
    expect(ready.net.customTarget).toBe(4300);
    await expect(guest.startGame()).rejects.toMatchObject({
      status: 403,
      message: "仅 host 可开局",
    });
    await host.startGame();

    const opened = await waitForAndroid(
      android,
      (view) => view.sessionReady && view.hydrated && view.net.started,
      "开局摘要",
    );
    expect(opened.net).toMatchObject({ roomId, mapId, mySeat: 2 });
    const setup = { phase: "Setup", setupPhase: "PickCapital", targetNetWorth: 4300 };
    expect(opened.game.snapshot).toMatchObject(setup);
    expect(opened.wire.receivedTypes).toContain("snapshot");
    const { gameId } = opened.game.snapshot!;
    await Promise.all(
      seats.map(async ({ room, connection }) => {
        const player = new HeadlessPlayer(room.roomId, room.seat);
        await player.connect(connection, WAIT_MS);
        expect(connection.frames.find((frame) => frame.type === "snapshot")).toMatchObject({
          ...setup,
          gameId,
          roomId,
          mapId,
          started: true,
        });
        expect(player.view).toMatchObject({
          seat: room.seat,
          snapshot: { ...setup, gameId },
        });
      }),
    );

    // 独立安卓端经生产 destroy 关闭连接，房间内仍保留该座位。
    await android.request({ kind: "reset" });
    const [offline, left] = await Promise.all([
      host.connection.waitSnapshot(
        (snapshot) => !snapshot.seats[2].online,
        "安卓来宾离线摘要",
        WAIT_MS,
      ),
      waitForAndroid(android, (view) => view.wire.readyStates[0] === WebSocket.CLOSED, "主动关闭"),
    ]);
    expect(offline).toMatchObject({ gameId, host: 0 });
    expect(offline.seats[2]).toMatchObject({ taken: true, online: false });
    expect(left.net).toMatchObject({ mySeat: -1, connection: "idle" });
    expect(left.wire).toMatchObject({ retryPending: 0, retryDelays: [] });
  } finally {
    host?.close();
    guest?.close();
    await android?.close();
  }
}, 15_000);

test("安卓与无界面原座恢复已确认选都和托管，移交后的房主解散并通知各席", async () => {
  let host: HeadlessLobby | undefined;
  let guest: HeadlessLobby | undefined;
  let restored: HeadlessLobby | undefined;
  let android: DualClientProcess | undefined;
  try {
    // 固定选都顺序为 2 → 1 → 0，座位 1 留在真人选都处。
    host = await HeadlessLobby.createRoom(serverBase, { seats: 3, seed: 5 });
    const { roomId, seat, seatToken } = host.room;
    guest = await HeadlessLobby.joinRoom(serverBase, roomId);
    android = new DualClientProcess("安卓来宾", serverBase, "held");
    await android.request({ kind: "joinRoom", roomId });

    await host.pickMap("guanzhong");
    await host.startGame();
    const hostPlayer = new HeadlessPlayer(roomId, seat);
    await hostPlayer.connect(host.connection, WAIT_MS);
    const opening = await waitForAndroid(
      android,
      (view) => view.sessionReady && view.hydrated,
      "选都摘要",
    );
    expect(opening.game.snapshot).toMatchObject({ currentSetupPlayerIndex: 2 });
    const capital = opening.game.snapshot!.offeredCapitals[0];
    await android.request({ kind: "pickCapital", tileIndex: capital });

    const confirmed = await host.connection.waitSnapshot(
      (snapshot) => snapshot.currentDraftIndex === 1,
      "座位 2 已确认选都",
      WAIT_MS,
    );
    expect(confirmed.players[2].capitalIndex).toBe(capital);
    expect(hostPlayer.act({ type: "setAutoPilot", on: true })).toEqual({ status: "submitted" });
    expect(
      await hostPlayer.readUntil(
        (message) => message.type === "submissionResult",
        "房主托管回执",
        WAIT_MS,
      ),
    ).toMatchObject({ outcome: "accepted" });
    await android.request({ kind: "setAutoPilot", on: true });
    await host.connection.waitSnapshot(
      (snapshot) => snapshot.seats[seat].autoPilot && snapshot.seats[2].autoPilot,
      "两席开启托管",
      WAIT_MS,
    );

    await android.request({ kind: "closeSocket" });
    await Promise.all([
      host.connection.waitSnapshot(
        (snapshot) => snapshot.seats[2].autoPilot && !snapshot.seats[2].online,
        "安卓原座带托管离线",
        WAIT_MS,
      ),
      waitForAndroid(android, (view) => view.wire.retryPending === 1, "自动重连排期"),
    ]);
    await android.request({ kind: "advanceReconnect" });
    const recovered = await waitForAndroid(
      android,
      (view) => view.sessionReady && view.net.seats[2].online,
      "安卓原座恢复",
    );
    expect(opening.wire.urls).toHaveLength(1);
    const [originalUrl] = opening.wire.urls;
    expect(recovered.wire.urls).toHaveLength(2);
    expect(new URL(recovered.wire.urls[1]).searchParams.get("resume")).toBe(
      new URL(originalUrl).searchParams.get("claim"),
    );
    expect(recovered.net).toMatchObject({ roomId, mySeat: 2 });
    expect(recovered.net.seats[2].autoPilot).toBe(true);
    expect(recovered.game.snapshot).toMatchObject({
      gameId: confirmed.gameId,
      currentDraftIndex: 1,
    });
    expect(recovered.game.snapshot!.players[2].capitalIndex).toBe(capital);
    await android.request({ kind: "setAutoPilot", on: false });
    await waitForAndroid(android, (view) => !view.net.seats[2].autoPilot, "安卓收回原座");

    const closed = { roomId, seatToken, connectionToken: host.connection.connectionToken };
    host.close();
    await expect(host.dismissRoom()).rejects.toThrow("本席连接未就绪");
    const transferred = (room: WireRoomFields) => room.host === 1 && !room.seats[seat].online;
    const [newHost] = await Promise.all([
      guest.connection.waitSnapshot(transferred, "原房主离线后向最低在线席移交", WAIT_MS),
      waitForAndroid(android, (view) => transferred(view.net), "安卓收到房主移交"),
    ]);
    expect(newHost.seats[seat]).toMatchObject({ taken: true, autoPilot: true });
    await expect(
      new LobbyApi(() => serverBase, fetch, version).dismissRoom(closed),
    ).rejects.toMatchObject({ status: 401 });

    restored = await HeadlessLobby.reconnect(serverBase, { roomId, seat, seatToken });
    const player = new HeadlessPlayer(roomId, seat);
    await player.connect(restored.connection, WAIT_MS);
    expect(player.view).toMatchObject({
      seat,
      autopilotOn: true,
      snapshot: { gameId: confirmed.gameId, currentDraftIndex: 1 },
    });
    expect(player.queries.warlords[2]).toMatchObject({ capitalIndex: capital, position: capital });
    expect(player.queries.board.cities[capital]).toMatchObject({
      capital: { seat: 2 },
      owner: { seat: 2, level: 1, defense: 40 },
    });
    expect(player.act({ type: "setAutoPilot", on: false })).toEqual({ status: "submitted" });
    expect(
      await player.readUntil(
        (message) => message.type === "submissionResult",
        "无界面收回回执",
        WAIT_MS,
      ),
    ).toMatchObject({ outcome: "accepted" });
    await player.readUntil(
      (message) => message.type === "snapshot" && !message.seats[seat].autoPilot,
      "原座已恢复本人控制",
      WAIT_MS,
    );
    expect(player.view.autopilotOn).toBe(false);

    await expect(restored.dismissRoom()).rejects.toMatchObject({
      status: 403,
      message: "仅 host 可解散",
    });
    await guest.dismissRoom();
    const dismissal = { type: "dismissed", roomId } as const;
    const [androidDismissed] = await Promise.all([
      waitForAndroid(
        android,
        (view) =>
          view.wire.receivedTypes.includes("dismissed") &&
          view.wire.readyStates[1] === WebSocket.CLOSED,
        "解散通知与关连",
      ),
      ...[guest, restored].map(async (member) => {
        expect(await member.waitForDismissal(WAIT_MS)).toEqual(dismissal);
        expect(member.connection.frames.filter((frame) => frame.type === "dismissed")).toEqual([
          dismissal,
        ]);
        expect(member.connection.isClosed).toBe(true);
      }),
    ]);
    expect(androidDismissed.net).toMatchObject({ connection: "idle" });
    expect(androidDismissed.game.screen).toBe("lobby");
    expect(androidDismissed.wire.retryPending).toBe(0);
    expect(androidDismissed.wire.receivedTypes.filter((type) => type === "dismissed")).toEqual([
      "dismissed",
    ]);
    await expect(HeadlessLobby.joinRoom(serverBase, roomId)).rejects.toMatchObject({
      status: 404,
      message: "房间不存在",
    });
  } finally {
    host?.close();
    guest?.close();
    restored?.close();
    await android?.close();
  }
}, 15_000);
