import { version } from "../../package.json";
import { LobbyApi } from "@dafung/core/protocol/lobby-api";
import type { HeldSkill } from "@dafung/core/engine/held-skills";
// 双端对跑(ADR-0065):每端独立 Bun 子进程,各装配生产
// OnlineController + gameStore/netStore,经生产 ReconnectingSocket 的真 WebSocket
// 连进程内服务器。IPC 只承载具体测试意图与同拍读数,零 DOM/几何/像素/演出泵。
//
// 装配与收摊:PORT=0/专属临时目录/零扩展/关闭决策看门狗;固定 seed 经既有
// REST/adoptRoom 缝布场。每例先解散房间,再两端 destroy/reset/断 IPC/有界等退出;
// suite stop(true)、还原 env、清临时目录。失败同样清理,不以 reset 促成收敛。
// 健康/恢复的公开状态读取两端座位摘要与各自 store 对账,私密手牌和询问集逐端核对。
// 恢复仅在 guest 的公开 socketFactory/timer/random 边界控制真 WS 与退避回调,
// 不替换 socket 语义或全局时钟。稳定读数停在固定种子的注册真人门,零弃试重跑。
// 响应窗 seed 89_269 的固定谱验证生产默认宽窗(长于本例总超时),每次有效手答/拒重复均
// 以真实下行事件或 error 历史立屏障,超时代答无法在本例预算内替代手答。
//
// 纯传输故障归 protocol-online;真实设备交互由用户在 APK 验收。
// 退避由生产 timer 接缝推进,无墙钟等待。
import { afterAll, beforeAll, describe, expect, it, spyOn } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { MovePath } from "@dafung/core/engine/board";
import type { GameSnapshot } from "@dafung/core/engine/snapshot";
import type { SeatSnapshot } from "@dafung/core/protocol/seat-record";
import type { NetSeatMeta } from "@app/store/netStore";
import { HeadlessLobby } from "../../scripts/headless-lobby";
import { HeadlessPlayer } from "../../scripts/headless-player";
import { OnlineClient } from "../../scripts/online-client";
import { DualClientProcess } from "./dual-client-process";
import type { DualClientObservation, DualClientRetryMode } from "./dual-client-observation";

type ServerModule = typeof import("../../apps/server/src/server");
let serverMod: ServerModule | null = null;
let tmpDir: string | null = null;
let serverBase = "";
const savedEnv = new Map<string, string | undefined>();
function setEnv(key: string, value: string | undefined): void {
  savedEnv.set(key, process.env[key]);
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}
let roomId = "";

// 公共字段在双方座位摘要及游戏状态中应一致。
interface PlayerRowLike {
  id: string;
  name: string;
  guohao: string;
  isBot: boolean;
  cash: number;
  position: number;
  capitalIndex: number;
  isBankrupt: boolean;
  jinnangHandCount: number;
  properties: { propertyId: string; level: number }[];
  heldSkills: HeldSkill[];
  treasures: { id: string }[];
}
interface PublicPlayerRow {
  id: string;
  name: string;
  isBot: boolean;
  cash: number;
  position: number;
  capitalIndex: number;
  isBankrupt: boolean;
  jinnangHandCount: number;
  properties: { propertyId: string; level: number }[];
  heldSkills: HeldSkill[];
  treasures: string[];
}
interface PublicProjection {
  phase: string;
  turnPhase: string;
  round: number;
  turnNumber: number;
  activeIndex: number;
  roundAnchor: number;
  decisionOwner: number;
  isOver: boolean;
  jinnangDeckCount: number;
  lastRollDie: number | null;
  lastMove: MovePath | null;
  takenCapitals: number[];
  lastLandOutcome: SeatSnapshot["lastLandOutcome"];
  pendingLandKind: string | null;
  players: PublicPlayerRow[];
}

function publicPlayerOf(p: PlayerRowLike): PublicPlayerRow {
  return {
    id: p.id,
    name: p.name,
    isBot: p.isBot,
    cash: p.cash,
    position: p.position,
    capitalIndex: p.capitalIndex,
    isBankrupt: p.isBankrupt,
    jinnangHandCount: p.jinnangHandCount,
    properties: p.properties
      .map((h) => ({ propertyId: h.propertyId, level: h.level }))
      .sort((a, b) => (a.propertyId < b.propertyId ? -1 : a.propertyId > b.propertyId ? 1 : 0)),
    heldSkills: p.heldSkills.map((skill) => ({ ...skill })),
    treasures: p.treasures.map((t) => t.id).sort(),
  };
}

function snapshotProjection(s: SeatSnapshot): PublicProjection {
  return {
    phase: s.phase,
    turnPhase: s.turnPhase,
    round: s.round,
    turnNumber: s.turnNumber,
    activeIndex: s.activeIndex,
    roundAnchor: s.roundAnchor,
    decisionOwner: s.decisionOwner,
    isOver: s.isOver,
    jinnangDeckCount: s.jinnangDeckCount,
    lastRollDie: s.lastRoll?.die ?? null,
    lastMove: s.lastMove ?? null,
    takenCapitals: [...s.takenCapitalIndices].sort((a, b) => a - b),
    lastLandOutcome: s.lastLandOutcome,
    pendingLandKind: s.pendingLand?.kind ?? null,
    players: s.players.map(publicPlayerOf),
  };
}

const sameProjection = (x: PublicProjection | null, y: PublicProjection | null): boolean =>
  JSON.stringify(x) === JSON.stringify(y);

type ClientPair = [DualClientObservation, DualClientObservation];
interface IsolatedPair {
  clients: [DualClientProcess, DualClientProcess];
  read(): Promise<ClientPair>;
  wait(
    desc: string,
    condition: (pair: ClientPair) => boolean,
    timeoutMs?: number,
  ): Promise<ClientPair>;
}

/** 每例一房、两端完整隔离栈;解散权仍在在线 host 时先解散,失败也有界收进程。 */
async function withIsolatedPair(
  retryMode: DualClientRetryMode,
  body: (pair: IsolatedPair) => Promise<void>,
): Promise<void> {
  const clients: IsolatedPair["clients"] = [
    new DualClientProcess("host", serverBase),
    new DualClientProcess("guest", serverBase, retryMode),
  ];
  const read = (): Promise<ClientPair> =>
    Promise.all(clients.map((client) => client.observe())) as Promise<ClientPair>;
  const wait: IsolatedPair["wait"] = async (desc, condition, timeoutMs = 5_000) => {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const pair = await read();
      if (condition(pair)) return pair;
      if (Date.now() > deadline)
        throw new Error(`隔离双端等待超时:${desc}\n${JSON.stringify(pair)}`);
      await Bun.sleep(10);
    }
  };
  const closeClients = async (): Promise<void> => {
    const closed = await Promise.allSettled(clients.map((client) => client.close()));
    const errors = closed
      .filter((result) => result.status === "rejected")
      .map((result) => result.reason);
    if (errors.length > 0) throw new AggregateError(errors, "隔离双端收摊失败");
  };
  try {
    await body({ clients, read, wait });
  } finally {
    try {
      if (roomId !== "") await clients[0].request({ kind: "dismissRoom" });
      roomId = "";
    } finally {
      await closeClients();
    }
  }
}

async function startIsolatedPair(
  pair: IsolatedPair,
  seats: number,
  seed: number,
  guohao?: string,
): Promise<ClientPair> {
  const [host, guest] = pair.clients;
  const created = await host.request({
    kind: "createRoom",
    seats,
    seed,
    ...(guohao === undefined ? {} : { guohao }),
  });
  if (created.credentials === null) throw new Error("host 建房未返回凭证");
  roomId = created.credentials.roomId;
  await guest.request({ kind: "joinRoom", roomId });
  await pair.wait("两端各自大厅校准", (views) =>
    views.every(
      (view) =>
        view.sessionReady &&
        view.net.seats.length === seats &&
        view.net.seats.slice(0, 2).every((seat) => seat.online),
    ),
  );
  await host.request({ kind: "pickMap", mapId: "guanzhong" });
  await host.request({ kind: "startGame" });
  return pair.wait("双端 Setup 选都门", (views) =>
    views.every(
      (view) =>
        view.sessionReady &&
        view.hydrated &&
        view.snapshot!.phase === "Setup" &&
        view.snapshot!.setupPhase === "PickCapital",
    ),
  );
}

async function finishIsolatedSetup(pair: IsolatedPair): Promise<ClientPair> {
  for (let picked = 0; picked < 2; picked++) {
    const views = await pair.wait("轮到本端选都", (current) =>
      current.some(
        (view) =>
          view.snapshot!.phase === "Setup" &&
          view.snapshot!.setupPhase === "PickCapital" &&
          view.snapshot!.currentSetupPlayerIndex === view.net.mySeat,
      ),
    );
    const seat = views.findIndex(
      (view) => view.snapshot!.currentSetupPlayerIndex === view.net.mySeat,
    );
    const tileIndex = views[seat].snapshot!.offeredCapitals[0];
    if (tileIndex === undefined) throw new Error(`座位 ${seat} 没有选都候选`);
    await pair.clients[seat].request({ kind: "pickCapital", tileIndex });
    await pair.wait(`座位 ${seat} 选都落账`, (current) =>
      current.every(
        (view) =>
          view.snapshot!.phase === "Playing" || view.snapshot!.currentSetupPlayerIndex !== seat,
      ),
    );
  }
  return pair.wait("双端进 Playing", (current) =>
    current.every(
      (view) => view.snapshot!.phase === "Playing" && view.game.snapshot!.phase === "Playing",
    ),
  );
}

/** 和健康范例同谱:只放首掷前的锦囊门,首掷后注册真人门就是冻结屏障。 */
async function firstPlayingDecision(pair: IsolatedPair): Promise<ClientPair> {
  const deadline = Date.now() + 5_000;
  for (;;) {
    const views = await pair.read();
    const projections = views.flatMap((view) => [
      snapshotProjection(view.snapshot!),
      snapshotProjection(view.game.snapshot!),
    ]);
    if (
      views.every(
        (view) =>
          view.snapshot!.lastRoll !== null &&
          view.snapshot!.lastMove !== null &&
          view.snapshot!.choices.length > 0 === (view.snapshot!.decisionOwner === view.seat),
      ) &&
      views.some((view) => view.snapshot!.choices.length > 0) &&
      projections.every((view) => sameProjection(projections[0], view))
    )
      return views;
    if (Date.now() > deadline) throw new Error(`首掷后真人决策门未收敛\n${JSON.stringify(views)}`);
    for (const [seat, view] of views.entries()) {
      if (view.snapshot!.lastRoll === null || view.snapshot!.lastMove === null)
        await pair.clients[seat].request({ kind: "declineJinnang" });
    }
    await Bun.sleep(10);
  }
}

function assertLocalSeats(pair: ClientPair): void {
  for (const [seat, view] of pair.entries()) {
    expect(view.seat).toBe(seat);
    expect(view.net.mySeat).toBe(seat);
    expect(view.game.viewSeat).toBe(seat);
    expect(view.net.roomId).toBe(roomId);
  }
}

function assertPrivateHands(pair: ClientPair): void {
  for (const [seat, view] of pair.entries()) {
    const players = view.game.snapshot!.players;
    expect(players.map((player) => player.jinnangHand)).toEqual(
      view.snapshot!.players.map((player) => player.jinnangHand),
    );
    for (const [owner, player] of players.entries()) {
      if (owner === seat) {
        expect(player.jinnangHand).toHaveLength(player.jinnangHandCount);
        expect(player.jinnangHandCount).toBeGreaterThan(0);
      } else expect(player.jinnangHand).toEqual([]);
    }
  }
}

function assertFourProjections(pair: ClientPair): PublicProjection {
  const expected = snapshotProjection(pair[0].snapshot!);
  for (const view of pair) {
    expect(snapshotProjection(view.snapshot!)).toEqual(expected);
    expect(snapshotProjection(view.game.snapshot!)).toEqual(expected);
  }
  return expected;
}

describe("双端对跑(#1283):双客户端栈 × 真 WS × 进程内引擎服务器", () => {
  beforeAll(async () => {
    tmpDir = mkdtempSync(join(tmpdir(), "dafung-dual-run-"));
    mkdirSync(join(tmpDir, "extensions"), { recursive: true });
    setEnv("PORT", "0");
    setEnv("HOST", "127.0.0.1");
    setEnv("ROOMS_DIR", join(tmpDir, "rooms"));
    setEnv("LOGS_DIR", join(tmpDir, "logs"));
    setEnv("EXTENSIONS_DIR", join(tmpDir, "extensions"));
    setEnv("E2E_BOT_STEP_MS", "0");
    setEnv("E2E_REACTION_MS", undefined); // 实测生产默认,清除外部覆盖并在 afterAll 还原
    setEnv("DECISION_TIMEOUT_MS", "0");
    setEnv("RETENTION_WINDOW_MS", "0");
    serverMod = await import("../../apps/server/src/server");
    serverBase = `http://127.0.0.1:${serverMod.engineServer.port}`;
  }, 15_000);

  afterAll(async () => {
    try {
      await serverMod?.engineServer.stop(true);
    } finally {
      for (const [key, value] of savedEnv) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      if (tmpDir !== null) rmSync(tmpDir, { recursive: true, force: true });
    }
  }, 15_000);

  it("房间码复用后，公开诊断只显示新房间的事件", async () => {
    const lobby = new LobbyApi(() => serverBase, fetch, version);
    const create = async (guohao: string) => {
      // 只固定建房时生成房间码的随机数，座位凭证仍由宿主签发。
      const draw = crypto.getRandomValues.bind(crypto);
      const fixed = spyOn(crypto, "getRandomValues").mockImplementation(
        <T extends ArrayBufferView>(buffer: T) => {
          if (!(buffer instanceof Uint32Array) || buffer.length !== 1) return draw(buffer);
          buffer.fill(0);
          return buffer;
        },
      );
      try {
        return await lobby.createRoom({ guohao });
      } finally {
        fixed.mockRestore();
      }
    };
    const first = await create("魏");
    const id = crypto.randomUUID();
    const previous = await OnlineClient.connect(lobby.wsUrl(first, first.seat, { claim: id }));
    await previous.waitFor((msg) => msg.type === "lobby", "首次归座", 2000);
    const beforeResume = {
      roomId: first.roomId,
      seatToken: first.seatToken,
      connectionToken: previous.connectionToken,
    };
    // 同一端恢复也必须重新取得管理授权。
    const recovered = await OnlineClient.connect(lobby.wsUrl(first, first.seat, { resume: id }));
    await recovered.waitFor((msg) => msg.type === "lobby", "原端闪断恢复", 2000);
    await previous.waitClosed(2000);
    expect(previous.frames.at(-1)).toEqual({ type: "replaced" });
    await expect(lobby.dismissRoom(beforeResume)).rejects.toMatchObject({ status: 401 });
    const socket = await OnlineClient.connect(lobby.wsUrl(first, first.seat));
    await socket.waitFor((msg) => msg.type === "lobby", "新连接已归座", 2000);
    await recovered.waitClosed(2000);
    const late = await OnlineClient.connect(lobby.wsUrl(first, first.seat, { resume: id }));
    expect(await late.next(2000)).toEqual({ type: "replaced" });
    await late.waitClosed(2000);
    const previousAuth = {
      roomId: first.roomId,
      seatToken: first.seatToken,
      connectionToken: socket.connectionToken,
    };
    await lobby.dismissRoom(previousAuth);
    await socket.waitClosed(2000);
    expect(socket.frames.at(-1)).toMatchObject({ type: "dismissed" });
    const next = await create("吴");
    let nextHost: HeadlessLobby | undefined;
    try {
      expect(next.roomId).toBe(first.roomId);
      // 同席重连替代了旧连接。其迟到命令不得写入复用房间码的新房间。
      expect(() =>
        previous.sendSubmission(
          {
            roomId: first.roomId,
            seat: first.seat,
            submissionId: "迟到托管",
            decisionPoint: "原房间授权",
            cmd: { type: "setAutoPilot", on: true },
          },
          1,
        ),
      ).toThrow("连接已不在开放态");
      await expect(
        OnlineClient.connect(lobby.wsUrl(first, first.seat, { resume: id })),
      ).rejects.toThrow("WS 建连失败");
      const saved = JSON.parse(readFileSync(join(tmpDir!, "rooms", `${next.roomId}.json`), "utf8"));
      expect(saved.submissions.entries).toEqual([]);
      const debug = await fetch(`${serverBase}/room/debug?room=${next.roomId}`);
      expect(await debug.json()).toMatchObject({ events: [{ ev: "room-new", guohao: "吴" }] });
      nextHost = await HeadlessLobby.reconnect(serverBase, next);
      await expect(lobby.dismissRoom(previousAuth)).rejects.toMatchObject({ status: 401 });
      await nextHost.dismissRoom();
    } finally {
      nextHost?.close();
    }
  });

  it("两个无界面玩家从真房本席选项定都，双席观察各自起点与满防", async () => {
    const host = await HeadlessLobby.createRoom(serverBase, { seats: 2, seed: 1 });
    const { roomId } = host.room;
    const players = [new HeadlessPlayer(roomId, 0), new HeadlessPlayer(roomId, 1)];
    let guest: HeadlessLobby | undefined;
    try {
      guest = await HeadlessLobby.joinRoom(serverBase, roomId);
      await host.pickMap("guanzhong");
      await host.startGame();
      const sockets = [host.connection, guest.connection];
      for (const player of players) await player.connect(sockets[player.seat]);

      const capitals: number[] = [];
      for (let draft = 0; draft < 2; draft++) {
        const actor = players.find((player) => player.view.capital !== null)!;
        const observer = players[1 - actor.seat];
        expect(observer.view.capital).toBeNull();
        expect(observer.view.snapshot.offeredCapitals).toEqual(actor.view.snapshot.offeredCapitals);
        const option = actor.view.capital!.options.find((candidate) => candidate.available)!;
        const before = actor.view.snapshot.players[actor.seat].cash;
        expect(actor.act({ type: "selectCapital", tileIndex: option.tileIndex })).toEqual({
          status: "draft",
        });
        expect(actor.act({ type: "confirm" })).toEqual({ status: "submitted" });
        expect(
          await sockets[actor.seat].waitFor(
            (msg) => msg.type === "submissionResult",
            "选都回执",
            5000,
          ),
        ).toMatchObject({
          outcome: "accepted",
        });
        capitals[actor.seat] = option.tileIndex;
        for (const viewer of players) {
          const event = await viewer.readUntil(
            (msg) =>
              msg.type === "events" &&
              msg.events.some((ev) => ev.kind === "capitalSelected" && ev.seat === actor.seat),
            "公开建都事件",
          );
          expect(event).toMatchObject({
            events: expect.arrayContaining([
              expect.objectContaining({
                kind: "capitalSelected",
                tileIndex: option.tileIndex,
                cost: option.cost,
              }),
            ]),
          });
          await viewer.readUntil(
            (msg) => msg.type === "snapshot" && msg.currentDraftIndex === draft + 1,
            "建都后的座位摘要",
          );
          expect(viewer.view.snapshot.players[actor.seat]).toMatchObject({
            capitalIndex: option.tileIndex,
            position: option.tileIndex,
            cash: before - option.cost,
            properties: [{ level: 1, defense: 40 }],
          });
        }
      }
      for (const { view } of players) {
        expect(view.snapshot.phase).toBe("Playing");
        expect(view.snapshot.players.map((player) => player.position)).toEqual(capitals);
      }
    } finally {
      try {
        await host.dismissRoom();
      } finally {
        for (const player of players) player.close();
        host.close();
        guest?.close();
      }
    }
  });

  // 守住完整客户端隔离与事件折算;固定 seed,本体预算为首掷生产延迟加进程装配。
  // 红证明:原共享装配在 guest 入座后,host 的 netStore.mySeat 实测由 0 变成 1。
  it("双栈真 WS 对跑:建房→入座→选图→开局→双端选都→事件折算推进,每端 store 独立收敛", async () => {
    await withIsolatedPair("automatic", async (pair) => {
      const { clients, wait } = pair;
      const [a, b] = clients;
      const created = await a.request({ kind: "createRoom", seats: 2, seed: 1 });
      if (created.credentials === null) throw new Error("host 建房未返回凭证");
      roomId = created.credentials.roomId;
      await b.request({ kind: "joinRoom", roomId });
      const lobby = await wait("双方各自 store 入座并在线", (pair) =>
        pair.every(
          (v) =>
            v.net.roomId === roomId &&
            v.net.connection === "open" &&
            v.net.seats.length === 2 &&
            v.net.seats.every((seat) => seat.online),
        ),
      );
      for (const [seat, endpoint] of lobby.entries()) {
        expect(endpoint.net.mySeat, `端 ${seat} 的真实 netStore 座位`).toBe(seat);
        expect(endpoint.game.viewSeat, `端 ${seat} 的真实 gameStore 视角`).toBe(seat);
        expect(endpoint.net.connection).toBe("open");
        expect(endpoint.net.connectionFailure).toBeNull();
      }

      await a.request({ kind: "pickMap", mapId: "guanzhong" });
      await a.request({ kind: "startGame" });
      await wait("两端首帧摘要水合进 Setup", (pair) =>
        pair.every((v) => v.hydrated && v.snapshot!.phase === "Setup"),
      );
      const playing = await finishIsolatedSetup(pair);
      // 凭本座摘要看自己的锦囊，其他座位只见手牌张数。
      const assertPrivateView = (pair: ClientPair): void => {
        for (const [seat, endpoint] of pair.entries()) {
          const live = endpoint.snapshot!.players;
          const projected = endpoint.game.snapshot!.players;
          expect(
            projected.map((p) => p.jinnangHand),
            `端 ${seat} 座位摘要与本端 store 私密数据`,
          ).toEqual(live.map((p) => p.jinnangHand));
          expect(projected[seat].jinnangHand.length).toBeGreaterThan(0);
          expect(projected[seat].jinnangHand).toHaveLength(projected[seat].jinnangHandCount);
          expect(projected[1 - seat].jinnangHand).toEqual([]);
          expect(projected[1 - seat].jinnangHandCount).toBeGreaterThan(0);
          expect(projected[seat].jinnangHand).not.toEqual(
            pair[1 - seat].game.snapshot!.players[seat].jinnangHand,
          );
        }
      };
      assertPrivateView(playing);

      const final = await firstPlayingDecision(pair);
      const view = snapshotProjection(final[0].snapshot!);
      expect(snapshotProjection(final[0].game.snapshot!)).toEqual(view);
      expect(snapshotProjection(final[1].snapshot!)).toEqual(view);
      expect(snapshotProjection(final[1].game.snapshot!)).toEqual(view);
      expect(view.phase).toBe("Playing");
      expect(view.turnNumber).toBeGreaterThanOrEqual(1);
      expect(view.lastRollDie).not.toBeNull();
      expect(view.lastMove).not.toBeNull();
      expect(view.players.some((p) => p.position !== p.capitalIndex)).toBe(true);
      expect(view.takenCapitals).toHaveLength(2);
      assertPrivateView(final);
      for (const [seat, endpoint] of final.entries()) {
        expect(endpoint.net.mySeat).toBe(seat);
        expect(endpoint.game.viewSeat).toBe(seat);
        expect(endpoint.net.connection).toBe("open");
        expect(endpoint.net.host).toBe(0);
        expect(endpoint.net.started).toBe(true);
        expect(endpoint.net.mapId).toBe("guanzhong");
      }

      // guest 单独销毁/重置,host 的每端字段和私密内容仍保留本端值。
      const resetGuest = await b.request({ kind: "reset" });
      const hostAfterReset = await a.observe();
      expect(resetGuest.net.mySeat).toBe(-1);
      expect(resetGuest.net.connection).toBe("idle");
      expect(resetGuest.game.viewSeat).toBe(-1);
      expect(resetGuest.game.snapshot).toBeNull();
      expect(hostAfterReset.net.mySeat).toBe(0);
      expect(hostAfterReset.net.connection).toBe("open");
      expect(hostAfterReset.game.viewSeat).toBe(0);
      expect(hostAfterReset.game.snapshot!.players[0].jinnangHand).toEqual(
        final[0].game.snapshot!.players[0].jinnangHand,
      );
      expect(snapshotProjection(hostAfterReset.game.snapshot!)).toEqual(view);
    });
  }, 60_000);

  // #1421/#1422 的真 REST/WS 原座恢复覆盖迁至独立端。固定 seed1 停在 host 选都门,
  // guest maxAttempts=0 确定性耗尽;恢复不清托管,仅显式收回才关。零生产退避墙钟。
  it("隔离原座手动恢复Setup摘要", async () => {
    await withIsolatedPair("exhausted", async (pair) => {
      const [, guest] = pair.clients;
      let views = await startIsolatedPair(pair, 2, 1);
      if (views[1].snapshot!.currentSetupPlayerIndex === 1) {
        await guest.request({
          kind: "pickCapital",
          tileIndex: Math.min(...views[1].snapshot!.offeredCapitals),
        });
        views = await pair.wait("guest 选都后停在 host 真人门", (current) =>
          current.every((view) => view.snapshot!.currentSetupPlayerIndex === 0),
        );
      }
      expect(views[0].snapshot!.currentSetupPlayerIndex).toBe(0);
      expect(views[1].snapshot!.currentSetupPlayerIndex).toBe(0);
      assertLocalSeats(views);
      const readServerGuest = async (): Promise<NetSeatMeta> => {
        const response = await fetch(`${serverBase}/room/debug?room=${roomId}`);
        expect(response.ok).toBe(true);
        const debug = (await response.json()) as { room: { roomId: string; seats: NetSeatMeta[] } };
        expect(debug.room.roomId).toBe(roomId);
        return debug.room.seats[1]!;
      };
      expect((await readServerGuest()).autoPilot).toBe(false);
      await guest.request({ kind: "setAutoPilot", on: true });
      views = await pair.wait("guest 托管在各自广播中落账", (current) =>
        current.every((view) => view.net.seats[1]!.autoPilot),
      );
      expect(await readServerGuest()).toMatchObject({ seat: 1, online: true, autoPilot: true });
      const before = assertFourProjections(views);
      const offered = views[0].snapshot!.offeredCapitals;
      expect(views[1].snapshot!.offeredCapitals).toEqual(offered);
      expect(views[1].wire.urls).toHaveLength(1);
      expect(views[1].wire.readyStates).toEqual([WebSocket.OPEN]);

      await guest.request({ kind: "closeSocket" });
      views = await pair.wait(
        "guest 耗尽且 host 独立连接见证离线",
        (current) =>
          current[0].net.connection === "open" &&
          !current[0].net.seats[1]!.online &&
          current[1].net.connection === "gaveUp",
        2_000,
      );
      assertLocalSeats(views);
      expect(views[0].sessionReady).toBe(true);
      expect(views[0].net.reconnect).toBeNull();
      expect(views[1].sessionReady).toBe(false);
      expect(views[1].pending).toBe(false);
      expect(views[1].wire.readyStates).toEqual([WebSocket.CLOSED]);
      expect(await readServerGuest()).toMatchObject({ online: false, autoPilot: true });
      expect(snapshotProjection(views[1].snapshot!)).toEqual(before);
      expect(snapshotProjection(views[1].game.snapshot!)).toEqual(before);
      const originalUrl = views[1].wire.urls[0]!;
      const originalCredentials = views[1].credentials!;
      await guest.request({ kind: "reconnect" });
      await guest.request({ kind: "reconnect" });
      views = await pair.wait("原座权威 Setup 摘要恢复", (current) =>
        current.every(
          (view) =>
            view.sessionReady &&
            view.net.connection === "open" &&
            view.net.seats[1]!.online &&
            view.net.seats[1]!.autoPilot,
        ),
      );
      assertLocalSeats(views);
      expect(views[1].wire.urls).toHaveLength(2);
      const recoveredUrl = new URL(views[1].wire.urls[1]!);
      expect(recoveredUrl.searchParams.get("resume")).toBe(
        new URL(originalUrl).searchParams.get("claim"),
      );
      expect(recoveredUrl.searchParams.get("room")).toBe(originalCredentials.roomId);
      expect(recoveredUrl.searchParams.get("seat")).toBe("1");
      expect(recoveredUrl.searchParams.get("token")).toBe(originalCredentials.seatToken);
      expect(assertFourProjections(views)).toEqual(before);
      for (const view of views) {
        expect(view.snapshot!.currentSetupPlayerIndex).toBe(0);
        expect(view.snapshot!.offeredCapitals).toEqual(offered);
        expect(view.snapshot!.setupPhase).toBe("PickCapital");
        expect(view.pending).toBe(false);
        expect(view.net.connectionFailure).toBeNull();
        expect(view.game.snapshot!.players.map((player) => player.jinnangHand)).toEqual(
          view.snapshot!.players.map((player) => player.jinnangHand),
        );
      }
      expect(await readServerGuest()).toMatchObject({ seat: 1, online: true, autoPilot: true });
      await guest.request({ kind: "setAutoPilot", on: false });
      views = await pair.wait("guest 显式收回在两端广播落账", (current) =>
        current.every((view) => !view.net.seats[1]!.autoPilot),
      );
      expect(await readServerGuest()).toMatchObject({ online: true, autoPilot: false });
      expect(assertFourProjections(views)).toEqual(before);
      expect(views[1].snapshot!.offeredCapitals).toEqual(offered);
    });
  }, 15_000);

  // 固定 seed 30 真人门 + 只冻结 guest 的生产退避回调。真 WS 断开后先读每端
  // closed/open/进度,显式释放回调再真重拨,不靠 ±30% 时序也不弃试重来。
  it("隔离Playing自动重连:单端断线、生产退避与摘要水合、四向收敛后续局", async () => {
    await withIsolatedPair("held", async (pair) => {
      const [host, guest] = pair.clients;
      await startIsolatedPair(pair, 2, 30);
      await finishIsolatedSetup(pair);
      let views = await firstPlayingDecision(pair);
      assertLocalSeats(views);
      assertPrivateHands(views);
      const before = assertFourProjections(views);
      expect(before.turnPhase).toBe("AwaitingDecision");
      expect(views[0].snapshot!.decisionOwner).toBe(1);
      expect(views[1].snapshot!.decisionOwner).toBe(1);
      const ownHands = views.map((view, seat) => view.game.snapshot!.players[seat].jinnangHand);
      const hostSeq = views[0].net.eventBatchSeq;
      expect(views[1].net.eventBatchSeq).toBeGreaterThan(0);
      const originalUrl = views[1].wire.urls[0]!;
      const snapshotsBefore = views[1].wire.receivedTypes.filter(
        (type) => type === "snapshot",
      ).length;
      await guest.request({ kind: "closeSocket" });
      views = await pair.wait(
        "guest 退避被冻结且 host 连续在线",
        (current) =>
          current[0].net.connection === "open" &&
          !current[0].net.seats[1]!.online &&
          current[1].net.connection === "closed" &&
          current[1].wire.retryPending === 1,
      );
      assertLocalSeats(views);
      expect(views[0].sessionReady).toBe(true);
      expect(views[0].net.reconnect).toBeNull();
      expect(views[0].wire.readyStates).toEqual([WebSocket.OPEN]);
      expect(views[0].net.eventBatchSeq).toBe(hostSeq);
      expect(views[1].sessionReady).toBe(false);
      expect(views[1].pending).toBe(false);
      expect(views[1].net.reconnect).toEqual({ attempt: 1, max: 10 });
      expect(views[1].wire.readyStates).toEqual([WebSocket.CLOSED]);
      expect(views[1].wire.retryDelays).toEqual([1_000]);
      expect(assertFourProjections(views)).toEqual(before);
      await guest.request({ kind: "advanceReconnect" });
      views = await pair.wait(
        "真重拨后当前摘要校准完成",
        (current) =>
          current.every(
            (view) =>
              view.sessionReady && view.net.connection === "open" && view.net.seats[1]!.online,
          ),
        2_000,
      );
      assertLocalSeats(views);
      expect(views[0].wire.urls).toHaveLength(1);
      expect(views[1].wire.urls).toHaveLength(2);
      expect(new URL(views[1].wire.urls[1]).searchParams.get("resume")).toBe(
        new URL(originalUrl).searchParams.get("claim"),
      );
      expect(views[1].wire.readyStates).toEqual([WebSocket.CLOSED, WebSocket.OPEN]);
      expect(views[1].wire.retryPending).toBe(0);
      expect(views[1].net.reconnect).toBeNull();
      expect(views[1].net.eventBatchSeq).toBe(0);
      expect(views[1].net.lastEvents).toBeNull();
      expect(
        views[1].wire.receivedTypes.filter((type) => type === "snapshot").length,
      ).toBeGreaterThan(snapshotsBefore);
      expect(assertFourProjections(views)).toEqual(before);
      assertPrivateHands(views);
      for (const [seat, view] of views.entries()) {
        expect(view.game.snapshot!.players[seat].jinnangHand).toEqual(ownHands[seat]);
        expect(view.pending).toBe(false);
        expect(view.net.connectionFailure).toBeNull();
      }
      // 固定 seed 30 首门为 guest 的购地决策，原座恢复后经生产交互提交不取。
      const turn = before.turnNumber;
      const eventsBeforeContinuation = views[1].wire.events.length;
      await guest.request({ kind: "chooseLand", command: "endDecision" });
      views = await pair.wait("恢复后 guest 应答经服务器推进新回合", (current) =>
        current.every((view) => view.snapshot!.turnNumber > turn),
      );
      views = await pair.wait("新回合四向公开投影收敛", (current) => {
        const projected = current.flatMap((view) => [
          snapshotProjection(view.snapshot!),
          snapshotProjection(view.game.snapshot!),
        ]);
        return projected.every((view) => sameProjection(projected[0], view));
      });
      expect(views[0].snapshot!.turnNumber).toBeGreaterThan(turn);
      expect(views[1].snapshot!.turnNumber).toBeGreaterThan(turn);
      expect(views[1].net.eventBatchSeq).toBeGreaterThan(0);
      expect(
        // turnStarted 首部在回次自增前盖章;新增事件片段证明续流,新回次另由状态断言。
        views[1].wire.events
          .slice(eventsBeforeContinuation)
          .some((event) => event.kind === "turnStarted"),
      ).toBe(true);
      assertPrivateHands(views);
      expect((await host.observe()).net.connection).toBe("open");
    });
  }, 15_000);

  // #453/#1316 的落盘腿迁至独立端,补齐原共享装配无法成立的每端座位/私密询问集。
  // 红证明:共享装配 guest 入座即把 host 的真实 netStore.mySeat 从0覆为1。
  // 生产默认窗30s > 本例总预算15s,手答后等事件屏障再发重复;不允许超时代答冒充有效手答。
  it("隔离双人类响应窗:有效应答、明确拒重复、两座恰一次与结算落盘", async () => {
    await withIsolatedPair("automatic", async (pair) => {
      const [host, guest] = pair.clients;
      // 首席人机出横征暴敛时，两名真人的起手均有识破诡计。
      await startIsolatedPair(pair, 3, 213, "魏");
      await finishIsolatedSetup(pair);
      let views = await pair.wait("横征暴敛双人类响应窗", (current) =>
        current.every(({ snapshot }) => {
          const reaction = snapshot?.pendingReaction?.view;
          return reaction?.kind === "jinnang" && reaction.cardId === "横征暴敛";
        }),
      );
      assertLocalSeats(views);
      assertPrivateHands(views);
      assertFourProjections(views);
      const { seq, view: root } = views[0].snapshot!.pendingReaction!;
      const announcedCard = root.cardId;
      const guestHintBefore = views[1].game.hint;
      const ownHands = views.map((view, seat) => view.game.snapshot!.players[seat].jinnangHand);
      const eventOffsets = views.map((view) => view.wire.events.length);
      for (const [seat, view] of views.entries()) {
        expect(view.net.connection).toBe("open");
        expect(view.wire.errors).toEqual([]);
        for (const snapshot of [view.snapshot!, view.game.snapshot!]) {
          const pending = snapshot.pendingReaction;
          if (pending === null || pending.view.kind !== "jinnang")
            throw new Error("本座缺少锦囊响应窗");
          const { view: reaction } = pending;
          expect(pending.seq).toBe(seq);
          expect(pending.answers).toEqual([]);
          expect(reaction.windowMs).toBe(30_000);
          expect(reaction.queriedBySeat).toEqual(seat === 0 ? [0, -1] : [-1, 1]);
        }
        expect(view.wire.events.filter((event) => event.kind === "reactionAnswered")).toEqual([]);
        const opened = view.wire.events.find((event) => event.kind === "reactionOpened");
        if (opened?.view.kind !== "jinnang") throw new Error("缺少真实锦囊开窗事件");
        expect(opened.view.queriedBySeat).toEqual(seat === 0 ? [0, -1] : [-1, 1]);
      }
      await host.request({ kind: "passReaction" });
      views = await pair.wait("host 有效应答在两端事件与挂起窗恰记一次", (current) =>
        current.every(
          (view) =>
            view.wire.events.filter(
              (event) => event.kind === "reactionAnswered" && event.seat === 0,
            ).length === 1 &&
            view.snapshot!.pendingReaction?.seq === seq &&
            view.snapshot!.pendingReaction.answers.length === 1,
        ),
      );
      const assertHostAnsweredOnce = (current: ClientPair): void => {
        for (const [seat, view] of current.entries()) {
          expect(
            view.wire.events
              .filter((event) => event.kind === "reactionAnswered")
              .map((event) => ({ seat: event.seat, use: event.use })),
          ).toEqual([{ seat: 0, use: false }]);
          for (const snapshot of [view.snapshot!, view.game.snapshot!]) {
            expect(snapshot.pendingReaction!.seq).toBe(seq);
            expect(snapshot.pendingReaction!.answers).toEqual([{ seat: 0, use: false }]);
            expect(snapshot.turnPhase).toBe("AwaitingReaction");
            expect(snapshot.pendingReaction!.view).toMatchObject({
              queriedBySeat: seat === 0 ? [0, -1] : [-1, 1],
            });
          }
        }
      };
      assertHostAnsweredOnce(views);
      await host.request({ kind: "repeatReaction" });
      views = await pair.wait(
        "同窗重复应答收到生产 error",
        (current) => current[0].wire.errors.length === 1,
      );
      expect(views[0].wire.errors).toEqual(["原响应窗已结束或本席已应答"]);
      expect(views[1].game.hint).toBe(guestHintBefore);
      expect(views[1].wire.errors).toEqual([]);
      assertLocalSeats(views);
      assertHostAnsweredOnce(views);
      assertFourProjections(views);
      assertPrivateHands(views);

      await guest.request({ kind: "passReaction" });
      views = await pair.wait("guest 有效应答与横征暴敛结算事件到两端", (current) =>
        current.every(
          (view) =>
            view.snapshot!.pendingReaction?.seq !== seq &&
            view.wire.events.filter((event) => event.kind === "reactionAnswered").length === 2 &&
            view.wire.events.some(
              (event) => event.kind === "cashChanged" && event.reason === "levyAll",
            ),
        ),
      );
      await host.request({ kind: "repeatReaction" });
      views = await pair.wait("窗后重复仍明确拒绝且四向公开收敛", (current) => {
        const projected = current.flatMap((view) => [
          snapshotProjection(view.snapshot!),
          snapshotProjection(view.game.snapshot!),
        ]);
        return (
          current[0].wire.errors.length === 2 &&
          projected.every((view) => sameProjection(projected[0], view))
        );
      });
      assertFourProjections(views);
      assertLocalSeats(views);
      assertPrivateHands(views);
      for (const [seat, view] of views.entries()) {
        expect(
          view.wire.events
            .filter((event) => event.kind === "reactionAnswered")
            .map((event) => ({ seat: event.seat, use: event.use })),
        ).toEqual([
          { seat: 0, use: false },
          { seat: 1, use: false },
        ]);
        expect(view.snapshot!.pendingReaction?.seq).not.toBe(seq);
        expect(view.game.snapshot!.pendingReaction?.seq).not.toBe(seq);
        const drawnAfterWindow = view.wire.events.slice(eventOffsets[seat]).flatMap((event) => {
          if (event.kind !== "jinnangDrawn") return [];
          if (event.seat === seat) {
            expect(event.cardIds).toHaveLength(event.count);
            return event.cardIds!;
          }
          expect(event.cardIds).toBeUndefined();
          return [];
        });
        expect(view.game.snapshot!.players[seat].jinnangHand).toEqual([
          ...ownHands[seat],
          ...drawnAfterWindow,
        ]);
      }
      expect(views[0].wire.errors).toEqual(Array(2).fill("原响应窗已结束或本席已应答"));
      expect(views[1].wire.errors).toEqual([]);
      // 权威持久化是本例独立的最终账,真实手答已经由上面的事件屏障证明。
      const recordLog = (): string[] => {
        const record = JSON.parse(
          readFileSync(join(tmpDir!, "rooms", `${roomId}.json`), "utf8"),
        ) as { snapshot: GameSnapshot };
        return record.snapshot.log.map((entry) => entry.detail);
      };
      const answeredBy = (details: string[], seat: number): string[] =>
        details.filter((detail) => detail.startsWith(`reactionRespond seat=p${seat} `));
      const deadline = Date.now() + 5_000;
      let details = recordLog();
      while (
        !details.some((detail) => detail.includes("jinnangUse") && detail.includes(announcedCard))
      ) {
        if (Date.now() > deadline)
          throw new Error(`横征暴敛未落权威结算账:${JSON.stringify(details)}`);
        await Bun.sleep(10);
        details = recordLog();
      }
      expect(answeredBy(details, 0)).toEqual(["reactionRespond seat=p0 use=0 card=-"]);
      expect(answeredBy(details, 1)).toEqual(["reactionRespond seat=p1 use=0 card=-"]);
      expect(
        details.some((detail) => detail.includes("jinnangUse") && detail.includes(announcedCard)),
      ).toBe(true);
    });
  }, 15_000);
});
