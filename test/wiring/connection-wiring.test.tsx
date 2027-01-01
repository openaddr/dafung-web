// 恢复接线(ADR-0065):真实横幅、store 与 OnlineController 的公共恢复行为。
// socket/fetch 仅在系统边界布场;验证恢复、防重及摘要校准撤条,不等退避墙钟。
import {
  afterAll,
  afterEach,
  aroundEach,
  beforeAll,
  beforeEach,
  expect,
  it,
  spyOn,
} from "bun:test";
import type { Window as HappyDomWindow } from "happy-dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { GameEngine } from "@dafung/core/engine/authority";
import { readWarReport } from "@dafung/core/protocol/seat-queries";
import { loadMap } from "@dafung/core/engine/board-loader";
import { createDice } from "@dafung/core/engine/dice";
import { createTreasureDeck } from "@dafung/core/engine/treasures";
import { beginGameEventBatch, type GameEvent } from "@dafung/core/engine/game-events";
import { Motion } from "@dafung/core/engine/theme";
import { AUTO_ROLL_DELAY_MS } from "@dafung/core/engine/timings";
import {
  armBankrupt,
  armDebt,
  armFirstTrend,
  armPhase,
  armVisitor,
  giveJinnang,
  giveTreasure,
  grantProperty,
  pinDice,
  placePlayer,
  setCash,
  setDefense,
  setJinnangPiles,
  setTreasureDeck,
} from "@dafung/core/engine/planter";
import { bankruptcyDecisionOf } from "@dafung/core/room/bankruptcy-decisions";
import { reactionChoicesForSeat } from "@dafung/core/room/reaction-decisions";
import { roundSkillDecisionPointOf } from "@dafung/core/room/round-skill-decisions";
import { treasureDecisionOf } from "@dafung/core/room/treasure-decisions";
import { loadArchivedGame, waitForGameArchive } from "@app/gameLogArchive";
import { checkpointGameDiagnostics } from "@app/game-diagnostics";
import type { GameControllerDiagnosticEvent } from "@app/controllers/controller";
import { useGameStore } from "@app/store/gameStore";
import { useNetStore, type NetRoomFields } from "@app/store/netStore";
import { BACKGROUND_MUSIC_TRACKS } from "@app/fx/background-music-tracks";
import { useFxStore } from "@app/fx/fxStore";
import { visibleStrikeAction } from "@app/fx/action-visibility";
import { setSnapPin } from "@app/fx/catchup";
import { setAudio } from "@app/fx/audio";
import {
  cardImpactMs,
  CEREMONY,
  CITY_STRIKE,
  DUEL,
  FX,
  LAG,
  MARCH,
  nextFrame,
  PUBLIC_CARDS,
  setCatchupScale,
  UI,
} from "@app/fx/timings";
import { BoundarySocket } from "./boundary-socket";
import { SCROLL_TESTIDS } from "@app/screens/game/scroll/testids";
import { TESTIDS } from "@app/screens/game/testids";
import { LID } from "@app/screens/lobby/testids";
import { TID } from "@app/screens/setup/testids";
import { grantIncomeCity, unownedRoute, unownedRouteTo } from "../city-route";
import { finishRound, finishTurn } from "../turn-end";
import { answerRoundSkillDraft } from "../round-skill-answers";
import { takeTreasures } from "../treasure-deck";
import { measureBroadcast } from "./broadcast-viewport";
import { installControlledClock } from "./controlled-clock";
import { androidBack } from "./android-back";
import { changeMotion, ensureGameDom, releaseHappyDom } from "./happy-dom-register";
import { recordAudio } from "./record-audio";
import pkg from "../../package.json";
import guanzhongData from "../../packages/core/maps/guanzhong.json";
import zhongyuanData from "../../packages/core/maps/zhongyuan.json";
import maps from "../../packages/core/maps/index.json";
import { projectSeatSummary } from "@dafung/core/room/seat-projection";
import { reactionFrame, seatEventBatch } from "./seat-summary";
import { encodeDownlink, type ServerMsg } from "@dafung/core/protocol/wire";
import { withIndexedDb } from "../infra/indexed-db";

aroundEach(withIndexedDb);

type BannerModule = typeof import("@app/screens/shared/ConnectionBanner");
type OnlineModule = typeof import("@app/controllers/online");
type RegistryModule = typeof import("@app/controllers/registry");
let ConnectionBanner: BannerModule["ConnectionBanner"];
let ConnectionFailureSound: BannerModule["ConnectionFailureSound"];
let LobbyScreen: (typeof import("@app/screens/lobby/LobbyScreen"))["LobbyScreen"];
let OnlineController: OnlineModule["OnlineController"];
let setController: RegistryModule["setController"];
let getController: RegistryModule["getController"];
let returnHome: (typeof import("@app/screens/shared/return-home"))["returnHome"];
let controller: import("@app/controllers/online").OnlineController;
let root: Root | null = null;
let container: HTMLDivElement;
let sockets: BoundarySocket[];
let originalFetch: typeof fetch;
let connectionClock: ReturnType<typeof installControlledClock> | undefined;
const device = () => (window as unknown as HappyDomWindow).happyDOM.settings.device;

const ROOM = {
  roomId: "RETRY",
  host: 0,
  mapId: "guanzhong",
  customTarget: null,
  started: false,
  seats: [0, 1].map((seat) => ({
    seat,
    kind: "human",
    taken: true,
    online: true,
    autoPilot: false,
    guohao: null,
  })),
} satisfies NetRoomFields;

beforeAll(async () => {
  ensureGameDom();
  // Base UI 必须在 DOM 注册后求值。
  ({ ConnectionBanner, ConnectionFailureSound } =
    await import("@app/screens/shared/ConnectionBanner"));
  ({ LobbyScreen } = await import("@app/screens/lobby/LobbyScreen"));
  ({ OnlineController } = await import("@app/controllers/online"));
  ({ setController, getController } = await import("@app/controllers/registry"));
  ({ returnHome } = await import("@app/screens/shared/return-home"));
});

beforeEach(() => {
  useGameStore.getState().reset();
  useNetStore.getState().reset();
  useFxStore.getState().resetFx();
  localStorage.setItem("dafung.server-base", "http://connection.test");
  originalFetch = globalThis.fetch;
  globalThis.fetch = Object.assign(
    async (input: string | URL | Request) =>
      new URL(String(input)).pathname === "/health"
        ? Response.json({ ok: true, version: pkg.version })
        : Response.json({ ok: true, seat: 1, seatToken: "same-seat", ...ROOM }),
    { preconnect: originalFetch.preconnect },
  );
  sockets = [];
  controller = createController();
  setController(controller);
  container = document.createElement("div");
  document.body.append(container);
});

function createController(mapId = "guanzhong") {
  return new OnlineController(
    loadMap(mapId === "zhongyuan" ? zhongyuanData : guanzhongData),
    mapId,
    {
      maxAttempts: 0,
      socketFactory: () => {
        const socket = new BoundarySocket();
        sockets.push(socket);
        return socket;
      },
    },
  );
}

afterEach(() => {
  if (root !== null) act(() => root!.unmount());
  device().prefersReducedMotion = "no-preference";
  root = null;
  container.remove();
  setController(null);
  useGameStore.getState().reset();
  useNetStore.getState().reset();
  useFxStore.getState().resetFx();
  setAudio(null);
  connectionClock?.restore();
  connectionClock = undefined;
  globalThis.fetch = originalFetch;
  localStorage.clear();
});

afterAll(async () => {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await releaseHappyDom();
});

it("耗尽后恢复入口与校准忙碌", async () => {
  await controller.joinRoom(ROOM.roomId);
  sockets[0]!.open();
  sockets[0]!.lobby(ROOM);
  expect(controller.sessionReady).toBe(true);
  sockets[0]!.disconnect();
  expect(useNetStore.getState().connection).toBe("gaveUp");
  act(() => {
    root = createRoot(container);
    root.render(<ConnectionBanner onReconnect={() => controller.reconnect()} onExit={() => {}} />);
  });
  const banner = () => container.querySelector(`[data-testid="${TESTIDS.connectionBanner}"]`);
  const retry = banner()!.querySelector("button");
  // 从横幅公开交互入口验证恢复行为。
  expect(retry).not.toBeNull();
  expect(retry!.textContent).toBe("重新连接");
  act(() => retry!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
  expect(sockets).toHaveLength(2);
  expect(useNetStore.getState().connection).toBe("connecting");
  expect(retry!.disabled).toBe(true);
  act(() => retry!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
  expect(sockets).toHaveLength(2);
  act(() => sockets[1]!.open());
  expect(useNetStore.getState().connection).toBe("calibrating");
  expect(controller.sessionReady).toBe(false);
  expect(banner()!.textContent).toContain("正在同步");
  expect(retry!.disabled).toBe(true);
  act(() => sockets[1]!.lobby(ROOM));
  expect(controller.sessionReady).toBe(true);
  expect(banner()).toBeNull();
});

it("恢复失败可重试与返回首页", async () => {
  const sounds = recordAudio();
  await controller.joinRoom(ROOM.roomId);
  sockets[0]!.open();
  sockets[0]!.lobby(ROOM);
  sockets[0]!.disconnect();
  useGameStore.getState().setScreen("game");
  act(() => {
    root = createRoot(container);
    root.render(
      <>
        <ConnectionBanner onReconnect={() => controller.reconnect()} onExit={returnHome} />
        <ConnectionFailureSound />
      </>,
    );
  });
  expect(sounds).toEqual(["reconnectFailure"]);
  const retry = () =>
    container.querySelector<HTMLButtonElement>(`[data-testid="${TESTIDS.connectionRetry}"]`)!;
  const clickRetry = () =>
    act(() => retry().dispatchEvent(new MouseEvent("click", { bubbles: true })));
  clickRetry();
  expect(sounds).toEqual(["reconnectFailure"]);
  act(() => {
    sockets[1]!.open();
    sockets[1]!.onmessage!({ data: JSON.stringify({ type: "error", error: "原座恢复被拒绝" }) });
  });
  expect(useNetStore.getState().connection).toBe("failed");
  expect(container.textContent).toContain("原座恢复被拒绝");
  expect(sounds).toEqual(["reconnectFailure", "reconnectFailure"]);
  expect(sockets[1]!.readyState).toBe(3);
  act(() => useGameStore.getState().pushHint(null));
  expect(container.textContent).toContain("原座恢复被拒绝");
  expect(retry().disabled).toBe(false);
  clickRetry();
  act(() => sockets[2]!.disconnect());
  expect(container.textContent).toContain("自动重连失败");
  expect(sounds).toEqual(["reconnectFailure", "reconnectFailure", "reconnectFailure"]);
  expect(retry().disabled).toBe(false);
  clickRetry();
  expect(sockets).toHaveLength(4);
  const lateOpen = sockets[3]!.onopen!;
  const lateMessage = sockets[3]!.onmessage!;
  act(() => {
    container
      .querySelector<HTMLButtonElement>(`[data-testid="${TESTIDS.connectionExit}"]`)!
      .dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  expect(getController()).toBeNull();
  expect(useGameStore.getState().screen).toBe("setup");
  expect(useNetStore.getState().roomId).toBe("");
  expect(useNetStore.getState().connection).toBe("idle");
  expect(controller.diagnosticInteraction.pending).toBe(false);
  act(() => {
    lateOpen();
    lateMessage({ data: JSON.stringify({ type: "lobby", ...ROOM }) });
    controller.reconnect();
  });
  expect(getController()).toBeNull();
  expect(useGameStore.getState().screen).toBe("setup");
  expect(useNetStore.getState().roomId).toBe("");
  expect(sockets).toHaveLength(4);
});

async function mountLobby(
  respond: (
    path: string,
    body: unknown,
    signal: RequestInit["signal"],
  ) => Response | Promise<Response>,
  render = () => <LobbyScreen onExit={returnHome} />,
): Promise<void> {
  globalThis.fetch = Object.assign(
    async (url: string | URL | Request, init?: RequestInit) => {
      const path = new URL(String(url), "http://connection.test").pathname;
      switch (path) {
        case "/health":
          return Response.json({ ok: true, version: pkg.version });
        case "/maps/index.json":
          return Response.json(maps);
        case "/maps/guanzhong.json":
          return Response.json(guanzhongData);
        case "/maps/zhongyuan.json":
          return Response.json(zhongyuanData);
        default:
          return respond(path, JSON.parse(String(init?.body)), init?.signal);
      }
    },
    { preconnect: originalFetch.preconnect },
  );
  await act(async () => {
    useGameStore.getState().setScreen("lobby");
    root = createRoot(container);
    root.render(render());
  });
}

function control<T extends HTMLElement = HTMLButtonElement>(id: string): T {
  const element = document.querySelector<T>(`[data-testid="${id}"]`);
  if (element === null) throw new Error(`缺少联机控件 ${id}`);
  return element;
}

async function click(id: string): Promise<void> {
  await act(async () => control(id).click());
}

it.each(["联机入口", "房间内"])("安卓从%s返回首页，已入房先确认再离开", async (screen) => {
  const joined = screen === "房间内";
  using back = androidBack();
  await mountLobby((path) => {
    if (path !== "/room/new") throw new Error(`意外请求 ${path}`);
    return Response.json({ ok: true, seat: 0, seatToken: "host-seat", ...ROOM });
  });
  if (joined) {
    await click(LID.create);
    act(() => {
      sockets[0].open();
      sockets[0].lobby(ROOM);
    });
  }
  back.press();
  if (joined) {
    expect(control(SCROLL_TESTIDS.confirmDialog)).toBeDefined();
    back.press();
    expect(useNetStore.getState().roomId).toBe(ROOM.roomId);
    expect(getController()).toBe(controller);
    await click(LID.leave);
    await click(SCROLL_TESTIDS.confirmOk);
  }
  expect(useGameStore.getState().screen).toBe("setup");
  expect(getController()).toBeNull();
});

it("电脑席位按钮提交目标席号，按大厅广播更新并随房主移交收起", async () => {
  const emptySeat = { ...ROOM.seats[1], seat: 2, taken: false, online: false };
  const room = { ...ROOM, seats: [...ROOM.seats, emptySeat] };
  const requested: unknown[] = [];
  await mountLobby((path, body) => {
    if (path === "/room/new")
      return Response.json({ ok: true, seat: 0, seatToken: "host-seat", ...room });
    if (path === "/room/bot-seat") {
      requested.push(body);
      return Response.json({ ok: true });
    }
    throw new Error(`意外请求 ${path}`);
  });
  await click(LID.create);
  const botSeat = LID.botSeat(2);
  expect(container.querySelector(`[data-testid="${botSeat}"]`)).toBeNull();
  await act(async () => {
    sockets[0].open();
    sockets[0].lobby(room);
  });
  expect(control(botSeat).textContent).toBe("添加电脑");
  await click(botSeat);
  expect(control(botSeat).textContent).toBe("添加电脑");
  await act(async () =>
    sockets[0].lobby({
      ...room,
      seats: [...ROOM.seats, { ...emptySeat, kind: "bot", taken: true }],
    }),
  );
  expect(control(botSeat).textContent).toBe("移除电脑");
  await click(botSeat);
  expect(requested).toEqual([
    {
      roomId: room.roomId,
      seatToken: "host-seat",
      connectionToken: sockets[0].connectionToken,
      seat: 2,
      bot: true,
    },
    {
      roomId: room.roomId,
      seatToken: "host-seat",
      connectionToken: sockets[0].connectionToken,
      seat: 2,
      bot: false,
    },
  ]);
  await click(LID.selectMap);
  expect(control(TID.mapConfirm).disabled).toBe(false);
  await act(async () => sockets[0].lobby({ ...room, host: 1 }));
  expect(container.querySelector(`[data-testid="${botSeat}"]`)).toBeNull();
  expect(document.querySelector(`[data-testid="${TID.mapPanel}"]`) === null).toBe(true);
});

it("开局失败后调整电脑席位，显示最近一次失败的原因", async () => {
  const room = {
    ...ROOM,
    seats: [ROOM.seats[0], { ...ROOM.seats[1], taken: false, online: false }],
  };
  await mountLobby((path) => {
    if (path === "/room/new")
      return Response.json({ ok: true, seat: 0, seatToken: "host-seat", ...room });
    if (path === "/room/start")
      return Response.json({ ok: false, error: "当前地图无法开局" }, { status: 409 });
    if (path === "/room/bot-seat")
      return Response.json({ ok: false, error: "该座位已有真人玩家" }, { status: 409 });
    throw new Error(`意外请求 ${path}`);
  });
  await click(LID.create);
  await act(async () => {
    sockets[0].open();
    sockets[0].lobby(room);
  });
  await click(LID.start);
  expect(container.textContent).toContain("当前地图无法开局");
  await click(LID.botSeat(1));
  expect(container.textContent).toContain("该座位已有真人玩家");
});

it("已收到电脑占席广播时，迟到的 HTTP 回执超时后恢复大厅操作", async () => {
  const clock = installControlledClock();
  connectionClock = clock;
  const emptySeat = { ...ROOM.seats[1], taken: false, online: false };
  const room = { ...ROOM, seats: [ROOM.seats[0], emptySeat] };
  await mountLobby((path, _body, signal) => {
    if (path === "/room/new")
      return Response.json({ ok: true, seat: 0, seatToken: "host-seat", ...room });
    if (path === "/room/bot-seat")
      return new Promise<Response>((_resolve, reject) => {
        signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
    throw new Error(`意外请求 ${path}`);
  });
  await click(LID.create);
  await act(async () => {
    sockets[0].open();
    sockets[0].lobby(room);
  });
  const botSeat = LID.botSeat(1);
  await click(botSeat);
  await act(async () =>
    sockets[0].lobby({
      ...room,
      seats: [ROOM.seats[0], { ...emptySeat, kind: "bot", taken: true }],
    }),
  );
  expect(control(botSeat).textContent).toBe("移除电脑");
  expect(control(botSeat).disabled).toBe(true);
  await clock.advance(6_000);
  expect(control(botSeat).disabled).toBe(false);
  expect(container.textContent).toContain("未收到电脑座位操作回执");
});

function startAuthority(seed = 2, names = ["甲", "乙"]): GameEngine {
  const map = loadMap(guanzhongData);
  const authority = new GameEngine(map.board, map.catalog, createDice(seed), {
    seats: names.map((name) => ({ name, isBot: false })),
    seed,
    mapId: ROOM.mapId,
    targetNetWorth: map.targetNetWorth,
    startingCash: map.startingCash,
    startingTreasures: map.startingTreasures,
  });
  authority.beginCapitalSelection();
  return authority;
}

it("选都时循环对局配乐，全员定都后继续播放同一曲目", async () => {
  const { AudioProvider } = await import("@app/fx/AudioProvider");
  const { GameScreen } = await import("@app/screens/game/GameScreen");
  const authority = startAuthority();
  await controller.joinRoom(ROOM.roomId);
  const socket = sockets[0];
  connectionClock = installControlledClock({ monotonic: true });
  const publishSnapshot = () =>
    socket.receive({
      type: "snapshot",
      ...ROOM,
      seatCount: authority.players.length,
      ...projectSeatSummary(authority, 1),
      started: true,
      decisionPoint: null,
    });

  await act(async () => {
    socket.open();
    publishSnapshot();
    root = createRoot(container);
    root.render(
      <AudioProvider musicTracks={BACKGROUND_MUSIC_TRACKS}>
        <GameScreen />
      </AudioProvider>,
    );
  });

  expect(useGameStore.getState().snapshot?.setupPhase).toBe("PickCapital");
  const player = container.querySelector("audio");
  if (player === null) throw new Error("选都界面缺少背景音乐播放器");
  expect(player.getAttribute("src")).toBe(BACKGROUND_MUSIC_TRACKS.match);
  expect(player.loop).toBe(true);
  expect(player.paused).toBe(false);
  using pause = spyOn(player, "pause");

  await act(async () => {
    while (authority.phase === "Setup") {
      expect(
        authority.pickCapital(authority.currentSetupPlayerIndex, authority.offeredCapitals[0]).ok,
      ).toBe(true);
    }
    publishSnapshot();
  });
  expect(useGameStore.getState().snapshot?.phase).toBe("Playing");
  expect(container.querySelector("audio")).toBe(player);
  expect(player.paused).toBe(false);
  expect(pause).not.toHaveBeenCalled();
});

it("新反识破先于旧窗回执时就地接管，重连重发各笔应答，最后回到原查阅", async () => {
  const { GameScreen } = await import("@app/screens/game/GameScreen");
  const authority = startAuthority();
  while (authority.phase === "Setup") {
    expect(
      authority.pickCapital(authority.currentSetupPlayerIndex, authority.offeredCapitals[0]).ok,
    ).toBe(true);
  }
  armPhase(authority, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
  giveJinnang(authority, 0, ["横征暴敛", "识破诡计"]);
  giveJinnang(authority, 1, ["识破诡计", "军情密探", "识破诡计"]);
  await controller.joinRoom(ROOM.roomId);
  const socket = sockets[0];
  const clock = installControlledClock({ monotonic: true });
  connectionClock = clock;
  await act(async () => {
    socket.open();
    socket.receive({
      type: "snapshot",
      ...ROOM,
      seatCount: authority.players.length,
      ...projectSeatSummary(authority, 1),
      started: true,
      decisionPoint: null,
    });
    root = createRoot(container);
    root.render(<GameScreen />);
  });
  await act(async () => {
    control(TESTIDS.topbarOverview).click();
    authority.submitCommand({ type: "useJinnang", cardId: "横征暴敛", handIndex: 0 });
    const seq = authority.pendingReaction?.seq;
    if (seq === undefined) throw new Error("权威未开反应窗");
    socket.receive({
      type: "snapshot",
      ...ROOM,
      seatCount: authority.players.length,
      ...projectSeatSummary(authority, 1),
      started: true,
      decisionPoint: `反应/${seq}/1`,
      decisionOptions: reactionChoicesForSeat(authority, 1),
      reactionTiming: { seq, remainingMs: 6000 },
    });
  });
  const overview = control<HTMLElement>(TESTIDS.warlordsOverview);
  const entry = control(TESTIDS.reactionEntry);
  expect(
    entry.closest("header")?.contains(overview.querySelector('[data-slot="dialog-title"]')),
  ).toBe(true);
  expect(entry.textContent).toContain(authority.players[0].guohao);
  expect(entry.textContent).toContain("横征暴敛");
  const urgent = overview.querySelector('[aria-live="assertive"]');
  expect(urgent?.textContent).toContain("横征暴敛");
  expect(urgent?.contains(control(TESTIDS.reactionTimer))).toBe(false);
  expect(control(TESTIDS.reactionTimer).textContent).toBe("6");
  expect(document.querySelector(`[data-testid="${TESTIDS.reactionBanner}"]`)).toBeNull();
  const viewport = overview.querySelector<HTMLElement>('[data-slot="scroll-area-viewport"]');
  if (viewport === null) throw new Error("诸侯详情缺少正文");
  viewport.scrollTop = 29;
  await click(TESTIDS.reactionEntry);
  await click(TESTIDS.reactionConfirm);
  const sent = socket.sent.at(-1);
  if (sent === undefined) throw new Error("客户端未发送反应应答");
  const { cmd, submissionId } = sent.submission;
  expect(cmd).toEqual({
    type: "respondReaction",
    seat: 1,
    use: true,
    cardId: "识破诡计",
    handIndex: 0,
  });
  if (cmd.type !== "respondReaction") throw new Error("预期反应应答");
  expect(authority.submitCommand(cmd)).toBeUndefined();
  const counterAnnounced = seatEventBatch(authority, 1);
  expect(
    authority.submitCommand({
      type: "respondReaction",
      seat: 0,
      use: true,
      cardId: "识破诡计",
      handIndex: 0,
    }),
  ).toBeUndefined();
  const next = authority.pendingReaction;
  if (next === null) throw new Error("权威未开下一反识破窗");
  using incoming = spyOn(HTMLHeadingElement.prototype, "animate");
  await act(async () => {
    socket.receive(counterAnnounced);
    socket.receive({
      ...seatEventBatch(authority, 1),
      decisionPoint: `反识破/${next.seq}/1`,
      decisionOptions: reactionChoicesForSeat(authority, 1),
      reactionTiming: { seq: next.seq, remainingMs: 11000 },
    });
  });
  expect(controller.seatView.reaction).toMatchObject({ seq: next.seq, asked: true });
  expect(controller.seatView.snapshot.players[1].jinnangHand).toEqual(["军情密探", "识破诡计"]);
  expect(overview.closest("[hidden]") !== null).toBe(true);
  // 本环针对上一张识破，原计的影响范围还在。
  const current = control(TESTIDS.reactionText).textContent;
  expect(current).toContain(`目标 ${authority.players[1].guohao} 的「识破诡计」`);
  expect(current).toContain(`恢复 ${authority.players[0].guohao} 的「横征暴敛」`);
  const focusedRange = document.activeElement!.getAttribute("aria-describedby");
  expect(document.getElementById(focusedRange!)?.textContent).toContain(
    `目标 ${authority.players[1].guohao}`,
  );
  expect(control(TESTIDS.reactionTimer).textContent).toBe("11");
  expect(control(TESTIDS.reactionDecline).disabled).toBe(false);
  expect(control(TESTIDS.reactionConfirm).disabled).toBe(false);
  await clock.advance(1100);
  expect(incoming).toHaveBeenCalledTimes(1);
  expect(control(TESTIDS.reactionTimer).textContent).toBe("10");
  await click(TESTIDS.reactionConfirm);
  const second = socket.sent.at(-1);
  if (second?.submission.cmd.type !== "respondReaction") throw new Error("未提交反识破");
  expect(second.submission.cmd).toEqual({ ...cmd, handIndex: 1 });
  act(() => socket.disconnect());
  await act(async () => {
    controller.reconnect();
    sockets[1].open();
    sockets[1].receive({
      type: "snapshot",
      ...ROOM,
      seatCount: authority.players.length,
      ...projectSeatSummary(authority, 1),
      started: true,
      decisionPoint: `反识破/${next.seq}/1`,
      decisionOptions: reactionChoicesForSeat(authority, 1),
      reactionTiming: { seq: next.seq, remainingMs: 9900 },
    });
  });
  expect(sockets[1].sent).toEqual([sent, second]);
  expect(incoming).toHaveBeenCalledTimes(1);
  await act(async () =>
    sockets[1].receive({ type: "submissionResult", outcome: "accepted", submissionId }),
  );
  expect(control(TESTIDS.reactionDecline).disabled).toBe(true);
  expect(authority.submitCommand(second.submission.cmd)).toBeUndefined();
  await act(async () => sockets[1].receive(seatEventBatch(authority, 1)));
  expect(overview.closest("[hidden]") !== null).toBe(true);
  expect(document.querySelector(`[data-testid="${TESTIDS.reactionTimer}"]`)).toBeNull();
  await act(async () =>
    sockets[1].receive({
      type: "submissionResult",
      outcome: "accepted",
      submissionId: second.submission.submissionId,
    }),
  );
  expect(document.querySelector(`[data-testid="${TESTIDS.reactionBanner}"]`)).toBeNull();
  expect(control<HTMLElement>(TESTIDS.warlordsOverview)).toBe(overview);
  expect(overview.closest("[hidden]")).toBeNull();
  expect(viewport.scrollTop).toBe(29);
  expect(document.querySelector(`[data-testid="${TESTIDS.reactionEntry}"]`)).toBeNull();
});

it("归座后上一窗识破的拒绝只记原笔，下一窗仍防连点，同窗被拒可原位重试", async () => {
  const game = playingAuthority(128113, ["甲", "乙"]);
  armPhase(game, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
  giveJinnang(game, 0, ["横征暴敛", "横征暴敛"]);
  giveJinnang(game, 1, ["识破诡计", "识破诡计"]);
  const { socket, summary, clock } = await mountSettlement(game);
  const results: GameControllerDiagnosticEvent[] = [];
  controller.subscribeDiagnostics((event) => {
    if (event.kind === "command" && event.stage === "result") results.push(event);
  });
  const ask = (target: BoundarySocket) => {
    game.submitCommand({ type: "useJinnang", cardId: "横征暴敛", handIndex: 0 });
    const seq = game.pendingReaction!.seq;
    target.receive({
      ...summary(),
      decisionPoint: `询问/${seq}`,
      decisionOptions: reactionChoicesForSeat(game, 1),
      reactionTiming: { seq, remainingMs: 30000 },
    });
  };
  await act(async () => ask(socket));
  await clock.advance(29900);
  await click(TESTIDS.reactionConfirm);
  const original = socket.sent[0];
  act(() => socket.disconnect());
  game.submitCommand({ type: "respondReaction", seat: 1, use: false });
  await clock.advance(249);
  await act(async () => {
    controller.reconnect();
    sockets[1].open();
    ask(sockets[1]);
  });
  const resumed = sockets[1];
  expect(resumed.sent).toEqual([original]);
  const deadline = useGameStore.getState().reactionDeadlineAt;
  const hand = control(TESTIDS.reactionHand);
  await act(async () => hand.querySelector<HTMLButtonElement>('[data-hand-index="1"]')!.click());
  const late = {
    type: "submissionResult",
    submissionId: original.submission.submissionId,
    requestId: original.requestId,
    outcome: "rejected",
    reasonCode: "staleDecisionPoint",
    reason: "本次应答已结束或你已应答",
  } as const;
  await act(async () => resumed.receive(late));
  const alert = () => control(TESTIDS.reactionBanner).querySelector('[role="alert"]');
  expect(alert()?.textContent).toBeUndefined();
  expect(results).toMatchObject([
    { id: original.requestId, outcome: "rejected", reason: late.reason },
  ]);
  await click(TESTIDS.reactionConfirm);
  expect(resumed.sent).toHaveLength(1);
  await clock.advance(1);
  const confirm = control(TESTIDS.reactionConfirm);
  using _hit = spyOn(document, "elementFromPoint").mockReturnValue(confirm);
  const touch = { bubbles: true, pointerType: "touch", isPrimary: true, pointerId: 1 };
  await act(async () => {
    confirm.dispatchEvent(new PointerEvent("pointerdown", touch));
    confirm.dispatchEvent(new PointerEvent("pointerup", touch));
  });
  expect(resumed.sent).toHaveLength(2);
  const next = resumed.sent[1];
  expect(next.submission.decisionPoint).not.toBe(original.submission.decisionPoint);
  expect(next.submission.cmd).toMatchObject({ type: "respondReaction", use: true, handIndex: 1 });
  await act(async () => {
    resumed.receive({
      type: "submissionResult",
      submissionId: next.submission.submissionId,
      requestId: next.requestId,
      outcome: "rejected",
      reasonCode: "invalidCandidate",
      reason: "本窗牌位无效",
    });
    resumed.receive(late);
  });
  expect(results).toHaveLength(2);
  expect(alert()?.textContent).toBe("本窗牌位无效");
  expect(useGameStore.getState().reactionDeadlineAt).toBe(deadline);
  await click(TESTIDS.reactionConfirm);
  expect(resumed.sent[2].submission.cmd).toEqual(next.submission.cmd);
});

it("归座托管仍开，收回沿用原截止，房间先判应答结束时不再开放重答", async () => {
  const game = playingAuthority(128113, ["甲", "乙"]);
  armPhase(game, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
  giveJinnang(game, 0, ["横征暴敛", "横征暴敛"]);
  giveJinnang(game, 1, ["识破诡计"]);
  const { socket, summary, clock, sounds } = await mountSettlement(game);
  const ask = (target: BoundarySocket) => {
    game.submitCommand({ type: "useJinnang", cardId: "横征暴敛", handIndex: 0 });
    target.receive({ ...summary(), ...reactionFrame(game, 1, 4000) });
  };
  await act(async () => ask(socket));
  act(() => socket.disconnect());
  await clock.advance(1000);
  await click(TESTIDS.connectionRetry);
  const resumed = sockets[1];
  await act(async () => {
    resumed.open();
    resumed.receive({
      ...summary(),
      seats: ROOM.seats.map((row) => ({ ...row, autoPilot: row.seat === 1 })),
      autopilot: { decisionPoint: "代打", on: true },
      reactionTiming: reactionFrame(game, 1, 3000).reactionTiming,
    });
  });
  const timer = () => container.querySelector(`[data-testid="${TESTIDS.reactionTimer}"]`);
  expect(timer()).toBeNull();
  expect(controller.interactive).toBe(false);
  await act(async () =>
    resumed.receive({
      ...seatEventBatch(game, 1, []),
      ...reactionFrame(game, 1, 3000),
      autopilot: { decisionPoint: "收回", on: false },
    }),
  );
  expect(timer()?.textContent).toBe("3");
  expect(sounds.filter((event) => event === "reactionOpen")).toHaveLength(1);
  await clock.advance(2990);
  await click(TESTIDS.reactionConfirm);
  // 服务端已到截止，代答批尚未送达。本机余下的 10 毫秒不能变成一次新操作。
  await act(async () =>
    resumed.receive({
      type: "submissionResult",
      submissionId: resumed.sent[0].submission.submissionId,
      outcome: "rejected",
      reasonCode: "staleDecisionPoint",
      reason: "本次应答已结束",
    }),
  );
  expect(control(TESTIDS.reactionBanner).querySelector('[role="alert"]')?.textContent).toBe(
    "本次应答已结束",
  );
  expect(control(TESTIDS.reactionConfirm).disabled).toBe(true);
  expect(controller.dispatchIntent({ type: "pass" }).status).toBe("unavailable");
  expect(resumed.sent).toHaveLength(1);
  expect(timer()).toBeNull();
  await clock.advance(10);
  game.submitCommand({ type: "respondReaction", seat: 1, use: false });
  await act(async () => ask(resumed));
  expect(control(TESTIDS.reactionBanner).querySelector('[role="alert"]')).toBeNull();
  expect(control(TESTIDS.reactionConfirm).disabled).toBe(false);
});

it("受理回执先于拦检结算时，原查阅在接续本席交易前保持收起", async () => {
  const { GameScreen } = await import("@app/screens/game/GameScreen");
  const authority = startAuthority();
  while (authority.phase === "Setup") {
    expect(
      authority.pickCapital(authority.currentSetupPlayerIndex, authority.offeredCapitals[0]).ok,
    ).toBe(true);
  }
  armPhase(authority, { activeIndex: 0, turnPhase: "Roll" });
  const [start, checkpoint] = unownedRoute(authority, 3);
  placePlayer(authority, 0, start.index);
  grantProperty(authority, 1, checkpoint.propertyId, 1);
  giveJinnang(authority, 1, ["半路杀出"]);
  pinDice(authority, "march", [2]);
  pinDice(authority, "duel", [6, 1]);
  await controller.joinRoom(ROOM.roomId);
  const socket = sockets[0];
  connectionClock = installControlledClock({ monotonic: true });
  await act(async () => {
    socket.open();
    socket.receive({
      type: "snapshot",
      ...ROOM,
      seatCount: authority.players.length,
      ...projectSeatSummary(authority, 1),
      started: true,
      decisionPoint: null,
    });
    root = createRoot(container);
    root.render(<GameScreen />);
  });
  await click(TESTIDS.settingsButton);
  const settings = control(TESTIDS.settingsDialog);
  authority.submitCommand({ type: "rollAndMove" });
  const seq = authority.pendingReaction?.seq;
  if (seq === undefined) throw new Error("权威未开拦检窗");
  await act(async () => {
    socket.receive({
      type: "snapshot",
      ...ROOM,
      seatCount: authority.players.length,
      ...projectSeatSummary(authority, 1),
      started: true,
      decisionPoint: `拦检/${seq}/1`,
      decisionOptions: reactionChoicesForSeat(authority, 1),
      reactionTiming: { seq, remainingMs: 6000 },
    });
  });
  const entry = control(TESTIDS.reactionEntry);
  expect(settings.contains(entry)).toBe(true);
  expect(entry.textContent).toContain(`途经${checkpoint.name}`);
  await click(TESTIDS.reactionEntry);
  // 第一格就拦检，决策所见仍是行军者掷出的两点。
  expect(control(TESTIDS.reactionText).textContent).toContain("原骰 2 点");
  await click(TESTIDS.reactionConfirm);
  const sent = socket.sent.at(-1);
  if (sent?.submission.cmd.type !== "respondReaction") throw new Error("客户端未发送拦检应答");
  const { cmd, submissionId } = sent.submission;
  expect(control(TESTIDS.reactionBanner).textContent).toContain("正在提交");
  expect(authority.submitCommand(cmd)).toBeUndefined();
  expect(authority.turnPhase).toBe("AwaitingTreasureOwner");
  await act(async () =>
    socket.receive({ type: "submissionResult", outcome: "accepted", submissionId }),
  );
  expect(control(TESTIDS.reactionBanner).textContent).toContain("已受理");
  expect(container.querySelector(`[data-testid="${TESTIDS.reactionTimer}"]`)).toBeNull();
  expect(control(TESTIDS.reactionConfirm).hasAttribute("disabled")).toBe(true);
  expect(settings.closest("[inert]") !== null).toBe(true);
  await act(async () =>
    socket.receive({
      ...seatEventBatch(authority, 1),
      decisionPoint: "拦检接交易",
      decisionOptions: treasureDecisionOf(authority),
    }),
  );
  expect(controller.seatView.treasure?.decision.visitorSeat).toBe(0);
  expect(control(TESTIDS.topbarOverview).textContent).toContain(authority.players[0].guohao);
  expect(control(TESTIDS.topbarOverview).getAttribute("aria-label")).toContain(
    `当前行动，${authority.players[1].guohao}`,
  );
  expect(control(TESTIDS.seatLocate(1)).getAttribute("aria-current")).toBe("true");
  expect(control(TESTIDS.treasureTrade).textContent).toContain(authority.players[0].guohao);
  expect(document.querySelector(`[data-testid="${TESTIDS.reactionBanner}"]`) === null).toBe(true);
  expect(settings.closest("[inert]") !== null).toBe(true);
});

function playingAuthority(seed: number, names: string[]) {
  const authority = startAuthority(seed, names);
  while (authority.phase === "Setup")
    expect(
      authority.pickCapital(authority.currentSetupPlayerIndex, authority.offeredCapitals[0]).ok,
    ).toBe(true);
  return authority;
}

const eightSeats = ["甲", "乙", "丙", "丁", "戊", "己", "庚", "辛"];

async function mountSettlement(authority: GameEngine, { withBroadcast = false } = {}) {
  const { GameScreen } = await import("@app/screens/game/GameScreen");
  await controller.joinRoom(ROOM.roomId);
  connectionClock = installControlledClock({ monotonic: true });
  const sounds = recordAudio();
  const socket = sockets[0];
  const summary = (game = authority): Extract<ServerMsg, { type: "snapshot" }> => ({
    type: "snapshot",
    ...ROOM,
    mapId: game.mapId,
    seatCount: game.players.length,
    seats: game.players.map((_, seat) => ({ ...ROOM.seats[0], seat })),
    ...projectSeatSummary(game, 1),
    started: true,
    decisionPoint: null,
  });
  await act(async () => {
    socket.open();
    socket.receive(summary());
    root = createRoot(container);
    root.render(<GameScreen withBroadcast={withBroadcast} />);
  });
  const deliver = async (events: GameEvent[]) => {
    await act(async () => socket.receive(seatEventBatch(authority, 1, events)));
  };
  return { socket, sounds, summary, deliver, clock: connectionClock };
}

it("联机交易只沿用本人获受理的方式，改选被拒后拒售不改记忆，同房间新局清空", async () => {
  using back = androidBack();
  const game = playingAuthority(2, ["甲", "乙"]);
  const { socket, summary } = await mountSettlement(game);
  const deck = createTreasureDeck();
  const [first, second] = deck.filter(({ name }) => name === "胡饼");
  const hat = deck.find(({ name }) => name === "草帽")!;
  const visit = (current: GameEngine, decisionPoint: string, items: typeof deck) =>
    act(async () => {
      const city = current.board.at(current.players[1].capitalIndex);
      giveTreasure(current, 1, items);
      placePlayer(current, 0, city.index);
      armVisitor(current, city.propertyId, 1);
      armPhase(current, { activeIndex: 0, turnPhase: "AwaitingTreasureOwner" });
      socket.receive({
        ...summary(current),
        decisionPoint,
        decisionOptions: treasureDecisionOf(current),
      });
    });
  const accept = (submissionId: string) =>
    act(async () =>
      socket.receive({ type: "submissionResult", submissionId, outcome: "accepted" }),
    );
  const premium = TESTIDS.treasureTradeMode("premium");
  const confirm = TESTIDS.treasureTradeConfirm;
  await visit(game, "初次交易", [first, second]);
  await click(premium);
  await act(async () => {
    control(confirm).click();
    control(confirm).click();
  });
  expect(socket.sent).toHaveLength(1);
  const sale = socket.sent[0].submission;
  expect(sale.cmd).toEqual({
    type: "resolveTreasureOwner",
    action: { type: "premium", treasureId: first.id },
  });
  await accept(sale.submissionId);

  await visit(game, "再次交易", [second]);
  expect(control(premium).getAttribute("aria-pressed")).toBe("true");
  expect(control(confirm).disabled).toBe(false);
  back.press();
  await click(TESTIDS.modalRestore);
  expect(control(confirm).disabled).toBe(false);
  expect(socket.sent).toHaveLength(1);
  await click(TESTIDS.treasureTradeMode("fair"));
  await click(confirm);
  const refused = socket.sent[1].submission;
  expect(refused.cmd).toEqual({
    type: "resolveTreasureOwner",
    action: { type: "fair", treasureId: second.id },
  });
  await act(async () =>
    socket.receive({
      type: "submissionResult",
      submissionId: refused.submissionId,
      outcome: "rejected",
      reasonCode: "invalidCandidate",
      reason: "本次报价未受理",
    }),
  );
  await click(TESTIDS.treasureTradeSkip);
  const skip = socket.sent[2].submission;
  expect(skip.cmd).toEqual({ type: "resolveTreasureOwner", action: { type: "skip" } });
  await accept(skip.submissionId);

  await visit(game, "比价", [hat, second]);
  expect(control(confirm).disabled).toBe(true);
  await click(TESTIDS.treasureTradeItem(hat.id));
  expect(control(premium).getAttribute("aria-pressed")).toBe("true");
  expect(control(confirm).disabled).toBe(false);
  await click(TESTIDS.treasureTradeItem(second.id));
  await visit(game, "比价", [hat, second]);
  expect(control(premium).getAttribute("aria-pressed")).toBe("false");
  expect(control(confirm).disabled).toBe(true);
  await click(TESTIDS.treasureTradeSkip);
  const previous = socket.sent.at(-1)!.submission;
  await visit(game, "新交易", [hat]);
  await act(async () =>
    socket.receive({
      type: "submissionResult",
      submissionId: previous.submissionId,
      outcome: "rejected",
      reasonCode: "staleDecisionPoint",
      reason: "原决策点已结束，请按当前步骤重新选择",
    }),
  );
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(control(confirm).disabled).toBe(false);
  const next = playingAuthority(3, ["甲", "乙"]);
  await visit(next, "初次交易", [first]);
  expect(controller.seatView.treasure).toMatchObject({ mode: null, canConfirm: false });
  await waitForGameArchive(next.gameId);
});

it("旁观席收到牌库最后一张的消息，播放摸牌时才更新张数", async () => {
  const game = playingAuthority(2, ["甲", "乙"]);
  giveJinnang(game, 0, []);
  setJinnangPiles(game, ["急行令"], []);
  armPhase(game, { turnPhase: "EndTurn" });
  const { socket, clock } = await mountSettlement(game);
  const count = () => control(TESTIDS.seatAttr(0, "hand")).textContent;
  finishTurn(game);
  act(() => socket.receive(seatEventBatch(game, 1)));
  expect(count()).toBe("0");
  await clock.settle();
  expect(count()).toBe("1");
});

const turnOpening = () => container.querySelector(`[data-testid="${TESTIDS.turnOpening}"]`);

it("最后一席建都后首动交给本席，减动也只提醒一次，切页和校准不重播", async () => {
  device().prefersReducedMotion = "reduce";
  const game = startAuthority(2);
  game.pickCapital(game.currentSetupPlayerIndex, game.offeredCapitals[0]);
  const { deliver, clock, socket, summary } = await mountSettlement(game);
  expect(turnOpening()).toBeNull();
  game.pickCapital(game.currentSetupPlayerIndex, game.offeredCapitals[0]);
  await deliver(game.gameEvents);
  expect(turnOpening()?.textContent).toBe("你的回合");
  expect(liveNotices("你的回合")).toHaveLength(1);
  await clock.advance(UI.turnOpeningMs / 2);
  changeMotion("no-preference");
  expect(turnOpening()?.hasAttribute("data-motion")).toBe(false);
  await clock.advance(UI.turnOpeningMs / 2);
  expect(turnOpening()).toBeNull();
  expect(liveNotices("你的回合")).toHaveLength(1);
  await click(TESTIDS.pileTreasures);
  await act(async () => socket.receive(summary()));
  expect(turnOpening()).toBeNull();
});

it("托管中开始的本席回合，收回操作权也不补报", async () => {
  const game = playingAuthority(1, ["甲", "乙"]);
  const { socket } = await mountSettlement(game);
  beginGameEventBatch(game);
  game.endTurn();
  await act(async () =>
    socket.receive({
      ...seatEventBatch(game, 1),
      autopilot: { decisionPoint: "代打", on: true },
    }),
  );
  expect(turnOpening()).toBeNull();
  await act(async () =>
    socket.receive({
      ...seatEventBatch(game, 1, []),
      autopilot: { decisionPoint: "收回", on: false },
    }),
  );
  expect(turnOpening()).toBeNull();
  expect(liveNotices("你的回合")).toHaveLength(0);
});

it("上席行军追帧时交棒仍只报一次，轮中托管和收回都保留回合旗并撤下提示", async () => {
  const game = playingAuthority(1, ["甲", "乙"]);
  const [start] = unownedRoute(game, 2);
  placePlayer(game, 0, start.index);
  armPhase(game, { turnPhase: "Roll" });
  pinDice(game, "march", [1]);
  giveJinnang(game, 1, ["急行令"]);
  const { socket, clock } = await mountSettlement(game);
  expect(game.submitCommand({ type: "rollAndMove" })).toBeUndefined();
  await act(async () => {
    socket.receive(seatEventBatch(game, 1));
    await clock.advance(LAG.ageMs, { stalled: true });
  });
  expect(controller.fxBusy).toBe(true);
  expect(game.submitCommand({ type: "buyProperty" })).toBeUndefined();
  const manual = {
    decisionPoint: "本席出牌",
    decisionOptions: { kind: "playJinnang" },
  } as const;
  await act(async () => socket.receive({ ...seatEventBatch(game, 1), ...manual }));
  expect(turnOpening()?.textContent).toBe("你的回合");
  expect(liveNotices("你的回合")).toHaveLength(1);
  await act(async () =>
    socket.receive({
      ...seatEventBatch(game, 1, []),
      autopilot: { decisionPoint: "代打", on: true },
    }),
  );
  expect(controller.interactive).toBe(false);
  expect(control(TESTIDS.seatLocate(1)).getAttribute("aria-label")).toContain("当前回合 2");
  expect(turnOpening()).toBeNull();
  expect(liveNotices("你的回合")).toHaveLength(0);
  await act(async () =>
    socket.receive({
      ...seatEventBatch(game, 1, []),
      ...manual,
      autopilot: { decisionPoint: "收回", on: false },
    }),
  );
  expect(controller.interactive).toBe(true);
  await act(nextFrame);
  await clock.frames(MARCH.maxSegMs);
  await clock.advance(UI.turnOpeningMs);
  expect(control(TESTIDS.seatLocate(0)).getAttribute("aria-label")).toContain(
    `现金 ${game.players[0].cash} 两`,
  );
  expect(control(TESTIDS.actionbarPass).disabled).toBe(false);
  expect(liveNotices("你的回合")).toHaveLength(0);
});

it("出牌授权交棒时演出中断，仍交还本席操作并提示已同步", async () => {
  const game = playingAuthority(1, ["甲", "乙"]);
  const { socket } = await mountSettlement(game);
  using _log = spyOn(console, "error").mockImplementationOnce(() => {});
  beginGameEventBatch(game);
  game.endTurn();
  const unsubscribe = useFxStore.subscribe(
    (state) => state.turnOpening,
    (opening) => {
      if (opening) throw new Error("开场接收失败");
    },
  );
  try {
    await act(async () =>
      socket.receive({
        ...seatEventBatch(game, 1),
        decisionPoint: "交棒出牌",
        decisionOptions: { kind: "playJinnang" },
      }),
    );
    expect(useGameStore.getState().hint).toContain("动画播放中断");
    expect(controller.fxBusy).toBe(false);
    expect(control(TESTIDS.actionbarPass).disabled).toBe(false);
  } finally {
    unsubscribe();
  }
});

it("快查跨过交棒时只报本席开场，关闭快查沿用同一条读屏", async () => {
  const game = playingAuthority(1, ["甲", "乙"]);
  const { deliver } = await mountSettlement(game);
  act(() =>
    container
      .querySelector(TESTIDS.city(0))!
      .dispatchEvent(new MouseEvent("click", { bubbles: true })),
  );
  const title = control(SCROLL_TESTIDS.scrollTitle);
  expect(document.activeElement === title).toBe(true);
  beginGameEventBatch(game);
  game.endTurn();
  await deliver(game.gameEvents);
  expect(document.activeElement === title).toBe(true);
  expect(turnOpening()?.textContent).toBe("你的回合");
  const notices = liveNotices("你的回合");
  expect(notices).toHaveLength(1);
  await click(SCROLL_TESTIDS.scrollClose);
  expect(liveNotices("你的回合")[0]).toBe(notices[0]);
});

function reservedExtraTurn(seed: number, deck: string[]) {
  const game = playingAuthority(seed, ["甲", "乙"]);
  const actor = game.activeIndex;
  const owner = 1 - actor;
  giveJinnang(game, actor, ["挟天子以令诸侯"]);
  giveJinnang(game, owner, []);
  giveTreasure(game, owner, []);
  const [start, landing] = unownedRoute(game, 2);
  placePlayer(game, actor, start.index);
  grantProperty(game, owner, landing.propertyId, 1);
  pinDice(game, "march", [1]);
  setJinnangPiles(game, deck, []);
  game.submitCommand({ type: "useJinnang", cardId: "挟天子以令诸侯" });
  return game;
}

it("同席额外回合随新手牌交棒，首触直接选牌，撤选不重播", async () => {
  const game = reservedExtraTurn(2, ["急行令", "寻宝"]);
  const { socket } = await mountSettlement(game);
  expect(turnOpening()).toBeNull();
  game.submitCommand({ type: "rollAndMove" });
  await act(async () =>
    socket.receive({
      ...seatEventBatch(game, 1),
      decisionPoint: "再动出牌",
      decisionOptions: { kind: "playJinnang" },
    }),
  );
  expect(turnOpening()?.textContent).toBe("你的额外回合");
  expect(liveNotices("你的额外回合")).toHaveLength(1);
  const card = TESTIDS.jinnangCard("急行令");
  await click(card);
  expect(control(card).getAttribute("aria-pressed")).toBe("true");
  expect(turnOpening()).toBeNull();
  await click(card);
  expect(turnOpening()).toBeNull();
});

it("上席最后一批追帧后已排空，本席收到出牌授权立即提示交棒", async () => {
  const game = playingAuthority(1, ["甲", "乙"]);
  giveJinnang(game, 0, ["急行令"]);
  giveJinnang(game, 1, []);
  const { socket, clock } = await mountSettlement(game);
  expect(game.submitCommand({ type: "useJinnang", cardId: "急行令" })).toBeUndefined();
  await act(async () => {
    socket.receive(seatEventBatch(game, 1));
    await clock.advance(LAG.ageMs, { stalled: true });
  });
  expect(controller.fxBusy).toBe(false);
  beginGameEventBatch(game);
  game.endTurn();
  await act(async () =>
    socket.receive({
      ...seatEventBatch(game, 1),
      decisionPoint: "交棒出牌",
      decisionOptions: { kind: "playJinnang" },
    }),
  );
  expect(turnOpening()?.textContent).toBe("你的回合");
});

it("上席还在行军，本席直接结束出牌后回合旗和读屏不再退回上席", async () => {
  const game = playingAuthority(1, ["甲", "乙"]);
  const [start, landing] = unownedRoute(game, 2);
  placePlayer(game, 0, start.index);
  grantProperty(game, 1, landing.propertyId, 1);
  giveTreasure(game, 1, []);
  giveJinnang(game, 1, ["急行令"]);
  armPhase(game, { turnPhase: "Roll" });
  pinDice(game, "march", [1]);
  const { socket, clock, deliver } = await mountSettlement(game);
  expect(game.submitCommand({ type: "rollAndMove" })).toBeUndefined();
  await act(async () =>
    socket.receive({
      ...seatEventBatch(game, 1),
      decisionPoint: "交棒出牌",
      decisionOptions: { kind: "playJinnang" },
    }),
  );
  const turn = () => control(TESTIDS.seatLocate(1)).getAttribute("aria-label");
  expect(turn()).toContain("当前回合 2");
  expect(turnOpening()?.textContent).toBe("你的回合");
  const notices = liveNotices("你的回合");
  expect(notices).toHaveLength(1);
  await click(TESTIDS.actionbarPass);
  expect(game.submitCommand({ type: "useJinnang", cardId: null })).toBeUndefined();
  await deliver(game.gameEvents);
  expect(turn()).toContain("当前回合 2");
  expect(liveNotices("你的回合")[0]).toBe(notices[0]);
  await act(nextFrame);
  await clock.frames(MARCH.maxSegMs);
  expect(liveNotices("你的回合")[0]).toBe(notices[0]);
  expect(turnOpening()).toBeNull();
});

it("行军后接额外回合，合批摸到寻宝和略胜一筹并打完，旁观席依次读到空手、两张、空手", async () => {
  // 由第 1 席实际首动。首回合的 turnStarted 也要能从归座日志还原。
  const game = reservedExtraTurn(1, ["略胜一筹", "寻宝"]);
  const { deliver, clock } = await mountSettlement(game);
  const actor = () => control(TESTIDS.seatLocate(0)).getAttribute("aria-label");
  expect(actor()).toContain("已预约额外回合");
  expect(controller.seatView.decisionPoint).toBeNull();
  expect(control(TESTIDS.seatRail).querySelector("[aria-current]")).toBeNull();
  game.submitCommand({ type: "rollAndMove" });
  const events = [...game.gameEvents];
  expect(game.submitCommand({ type: "useJinnang", cardId: "寻宝" })).toBeUndefined();
  events.push(...game.gameEvents);
  expect(
    game.submitCommand({ type: "respondReaction", seat: 0, use: true, cardId: "略胜一筹" }),
  ).toBeUndefined();
  await deliver(events.concat(game.gameEvents));
  const expectHand = (count: number) => {
    expect(control(TESTIDS.seatAttr(0, "hand")).textContent).toBe(String(count));
    expect(control(TESTIDS.seatLocate(0)).getAttribute("aria-label")).toContain(`锦囊 ${count} 张`);
  };
  expect(useFxStore.getState().marchReadout?.stage).toBe("moving");
  expectHand(0);
  expect(actor()).toContain("已预约额外回合");
  expect(control(TESTIDS.seatRail).querySelector("[aria-current]")).toBeNull();
  await act(nextFrame);
  await clock.frames(MARCH.maxSegMs);
  expectHand(2);
  expect(actor()).toContain("当前回合 2，额外回合");
  expect(turnOpening()).toBeNull();
  expect(liveNotices("你的额外回合")).toHaveLength(0);
  expect(actor()).not.toContain("已预约");
  expect(control(TESTIDS.seatRail).querySelector("[aria-current]")).toBeNull();
  await clock.advance(FX.handDrawMs);
  expectHand(0);
});

it.each([
  { seed: 2, hand: ["急行令"], viewer: "旁观席" },
  { seed: 1, hand: [], viewer: "本席" },
  { seed: 1, hand: [], viewer: "本席已自动掷骰" },
])("兵粮寸断合批，落位才交棒并显示跳过摸牌（$viewer）", async ({ seed, hand, viewer }) => {
  const crossBatch = viewer === "本席已自动掷骰";
  const game = playingAuthority(seed, crossBatch ? ["甲", "乙", "丙"] : ["甲", "乙"]);
  const actor = game.activeIndex;
  const target = 1 - actor;
  giveJinnang(game, actor, ["兵粮寸断"]);
  giveJinnang(game, target, [...hand]);
  giveTreasure(game, target, []);
  const [start, landing, , , , next] = unownedRoute(game, 6);
  placePlayer(game, actor, start.index);
  grantProperty(game, target, landing.propertyId, 1);
  placePlayer(game, target, start.index);
  giveTreasure(game, actor, []);
  grantProperty(game, actor, next.propertyId, 1);
  pinDice(game, "march", [1, 5]);
  armPhase(game, { turnPhase: "AwaitingJinnang" });
  const { deliver, clock, sounds } = await mountSettlement(game);
  const card = { type: "useJinnang", cardId: "兵粮寸断" } as const;
  game.submitCommand(card);
  expect(game.submitCommand({ ...card, targets: [target] })).toBeUndefined();
  const events = [...game.gameEvents];
  game.submitCommand({ type: "rollAndMove" });
  expect(game.gameEvents).toContainEqual(expect.objectContaining({ kind: "turnDrawSkipped" }));
  await deliver(events.concat(game.gameEvents));
  const label = () => control(TESTIDS.seatLocate(target)).getAttribute("aria-label");
  const source = game.players[actor].guohao;
  expect(label()).not.toContain("已跳过摸牌");
  expect(sounds).not.toContain("skipDraw");
  await clock.advance(PUBLIC_CARDS.enterMs + PUBLIC_CARDS.readMs);
  expect(useFxStore.getState().marchReadout?.stage).toBe("moving");
  expect(turnOpening()).toBeNull();
  expect(label()).toContain(`锦囊 ${hand.length} 张，兵粮寸断，${source}施计，跳过下次摸牌阶段`);
  if (crossBatch) {
    await clock.advance(AUTO_ROLL_DELAY_MS);
    expect(game.submitCommand({ type: "rollAndMove" })).toBeUndefined();
    expect(game.activeIndex).toBe(2);
    await deliver(game.gameEvents);
    expect(turnOpening()).toBeNull();
    await act(nextFrame);
    await clock.frames(MARCH.maxSegMs);
    expect(label()).toContain("当前回合 2");
    expect(turnOpening()?.textContent).toBe("你的回合");
    expect(liveNotices("你的回合")).toHaveLength(1);
    return;
  }
  await act(nextFrame);
  await clock.frames(MARCH.maxSegMs);
  expect(label()).toContain(`锦囊 ${hand.length} 张，兵粮寸断，${source}施计，已跳过摸牌阶段`);
  if (viewer === "本席") {
    expect(controller.seatView.snapshot.turnPhase).toBe("Roll");
    expect(turnOpening()?.textContent).toBe("你的回合");
  } else expect(turnOpening()).toBeNull();
  expect(label()).not.toContain("跳过下次摸牌");
  expect(sounds.filter((event) => event === "skipDraw" || event === "jinnangDraw")).toEqual([
    "skipDraw",
  ]);
});

it.each(["同批授权", "在途授权"])("百业兴旺卖家接手出牌，%s先交割再开放补牌首触", async (mode) => {
  const game = playingAuthority(1, ["甲", "乙", "丙"]);
  const property = "prop-hanzhong";
  armPhase(game, { activeIndex: 0, turnPhase: "Roll", round: 8, turnNumber: 22 });
  armFirstTrend(game, "百业兴旺");
  grantProperty(game, 1, property, game.catalog.get(property)!.maxLevel);
  placePlayer(game, 0, game.tileIndexOfProperty(property) - 1);
  giveTreasure(game, 1, takeTreasures(game, "胡饼"));
  giveJinnang(game, 1, ["寻宝"]);
  setJinnangPiles(game, ["急行令", "投石"], []);
  pinDice(game, "march", [1]);
  expect(game.submitCommand({ type: "rollAndMove" })).toBeUndefined();
  const { socket, deliver, clock } = await mountSettlement(game);
  expect(
    game.submitCommand({
      type: "resolveTreasureOwner",
      action: { type: "fair", treasureId: game.players[1].treasures[0].id },
    }),
  ).toBeUndefined();
  expect(game.decisionOwner).toBe(1);
  expect(game.turnPhase).toBe("AwaitingJinnang");
  const transfer = () => control(TESTIDS.treasureTransfer).getAttribute("aria-label");
  const rack = () => control(TESTIDS.jinnangRack).querySelectorAll("[data-hand-index]");
  if (mode === "在途授权") {
    await deliver(game.gameEvents);
    expect(transfer()).toContain("待交割");
    expect(rack()).toHaveLength(1);
  }
  await act(async () =>
    socket.receive({
      ...seatEventBatch(game, 1, mode === "同批授权" ? game.gameEvents : []),
      decisionPoint: "接手出牌",
      decisionOptions: { kind: "playJinnang" },
    }),
  );
  expect(rack()).toHaveLength(3);
  expect(transfer()).toContain("交付胡饼");
  expect(control(TESTIDS.seatLocate(1)).getAttribute("aria-label")).toContain(
    "锦囊 3 张，百业兴旺成交补牌 2 张",
  );
  await click(TESTIDS.jinnangCard("急行令"));
  expect(control(TESTIDS.jinnangCard("急行令")).getAttribute("aria-pressed")).toBe("true");
  await clock.advance(FX.cashFlyMs);
  expect(control(TESTIDS.seatCash(1)).textContent).toBe(String(game.players[1].cash));
});

it.each(["同批授权", "在途授权"])("百业兴旺卖家决胜应答，%s只交割补牌对应的货款", async (mode) => {
  const game = playingAuthority(1, ["甲", "乙", "丙"]);
  armPhase(game, { activeIndex: 2, turnPhase: "Roll", round: 8, turnNumber: 24 });
  armFirstTrend(game, "百业兴旺");
  const city = grantIncomeCity(game, 1, "郡", 4);
  grantIncomeCity(game, 0, "县");
  // 公道买卖收 100 两。轮末两席分别再收 460 和 75 两，恰好并列达标。
  setCash(game, 1, 14440);
  setCash(game, 0, 14925);
  placePlayer(game, 2, (city.index + game.board.count - 1) % game.board.count);
  giveTreasure(game, 1, takeTreasures(game, "胡饼"));
  for (const seat of game.players.keys()) giveJinnang(game, seat, []);
  setJinnangPiles(game, ["略胜一筹", "投石"], []);
  pinDice(game, "march", [1]);
  pinDice(game, "duel", [5, 3]);
  expect(game.submitCommand({ type: "rollAndMove" })).toBeUndefined();
  const { socket } = await mountSettlement(game);
  expect(
    game.submitCommand({
      type: "resolveTreasureOwner",
      action: { type: "fair", treasureId: game.players[1].treasures[0].id },
    }),
  ).toBeUndefined();
  expect(game.pendingReaction?.view).toMatchObject({
    kind: "pindian",
    preview: { kind: "victory" },
  });
  const seller = () => control(TESTIDS.seatLocate(1)).getAttribute("aria-label");
  const seq = game.pendingReaction!.seq;
  const reactionTiming = { seq, remainingMs: 6000 };
  if (mode === "在途授权") {
    await act(async () => socket.receive({ ...seatEventBatch(game, 1), reactionTiming }));
    expect(seller()).toContain("锦囊 0 张");
  }
  await act(async () =>
    socket.receive({
      ...seatEventBatch(game, 1, mode === "同批授权" ? game.gameEvents : []),
      decisionPoint: `反应/${seq}/1`,
      decisionOptions: reactionChoicesForSeat(game, 1),
      reactionTiming,
    }),
  );
  expect(control(TESTIDS.reactionConfirm).disabled).toBe(false);
  expect(seller()).toContain("锦囊 2 张，百业兴旺成交补牌 2 张，珍宝 0 件");
  // 在途货款仍有一拍实收停留，其他席和卖家的守城收益都不能被应答抢先结清。
  if (mode === "在途授权") {
    expect(seller()).toContain("现金 14540 两");
    expect(control(TESTIDS.seatCash(0)).textContent).toBe("14925");
  }
  await click(TESTIDS.reactionConfirm);
  expect(socket.sent.at(-1)!.submission.cmd).toMatchObject({
    type: "respondReaction",
    use: true,
    cardId: "略胜一筹",
  });
});

it.each(["倒旗", "减动", "追平"])(
  "行军、交涉及破产合批时，旁观席同步看见锦囊清空、汉中退宝、无主与余银（%s）",
  async (mode) => {
    if (mode === "减动") device().prefersReducedMotion = "reduce";
    const game = playingAuthority(2, ["甲", "乙", "丙"]);
    const owner = game.players[0];
    const buyer = game.players[2];
    const capital = buyer.capitalIndex;
    const city = game.tileIndexOfProperty("prop-hanzhong");
    grantProperty(game, 0, "prop-hanzhong", 2);
    const released = grantIncomeCity(game, 2, "县");
    giveTreasure(game, 0, takeTreasures(game, "胡饼"));
    giveTreasure(game, 2, takeTreasures(game, "草帽", "小斛"));
    armPhase(game, { activeIndex: 2, turnPhase: "Roll" });
    placePlayer(game, 2, city - 1);
    giveJinnang(game, 2, ["急行令"]);
    setCash(game, 0, 3000);
    setCash(game, 2, 40);
    pinDice(game, "march", [1]);
    const { deliver, clock, sounds, socket, summary } = await mountSettlement(game);
    await click(TESTIDS.pileTreasures);
    game.submitCommand({ type: "rollAndMove" });
    const events = [...game.gameEvents];
    game.submitCommand({
      type: "resolveTreasureOwner",
      action: { type: "fair", treasureId: owner.treasures[0].id },
    });
    events.push(...game.gameEvents);
    expect(game.submitCommand({ type: "declareBankruptcy" })).toBeUndefined();
    setSnapPin(mode === "追平");
    try {
      await deliver(events.concat(game.gameEvents));
    } finally {
      setSnapPin(false);
    }
    const count = () => control(TESTIDS.seatAttr(2, "hand")).textContent;
    const seller = () => control(TESTIDS.seatLocate(0)).getAttribute("aria-label");
    const transfer = () => document.querySelector(`[data-testid="${TESTIDS.treasureTransfer}"]`);
    const original = (tile: number) =>
      container.querySelector(TESTIDS.city(tile))!.getAttribute("aria-description");
    if (mode === "倒旗") {
      expect(original(released.index)).not.toContain("破产");
      expect(liveNotices("破产", "余银")).toHaveLength(0);
      expect(count()).toBe("1");
      expect(seller()).toContain("现金 3000 两");
      expect(transfer()).toBeNull();
      expect(control(TESTIDS.seatLocate(2)).getAttribute("aria-label")).not.toContain("破产");
      expect(control(TESTIDS.seatAttr(2, "city")).textContent).toBe("2");
      expect(control(TESTIDS.seatAttr(2, "treasure")).textContent).toBe("2");
      await act(nextFrame);
      await clock.frames(MARCH.maxSegMs);
    }
    expect(count()).toBe("0");
    expect(control(TESTIDS.seatAttr(2, "city")).textContent).toBe("0");
    expect(control(TESTIDS.seatAttr(0, "treasure")).textContent).toBe("2");
    expect(seller()).toContain("现金 3040 两");
    expect(transfer()?.getAttribute("aria-label")).toMatch(
      /汉中保留三级.*破产.*胡饼归还牌堆.*收余银 40 两/,
    );
    expect(transfer()?.textContent).toMatch(/余银 \+40 两.*−40 两/);
    expect(transfer()?.textContent).not.toContain("100 两");
    const exit = liveNotices(
      `${buyer.guohao}破产`,
      "胡饼",
      "退回牌堆",
      `${owner.guohao}收余银 40 两`,
      "珍宝 2 件",
    );
    expect(exit).toHaveLength(1);
    await click(TESTIDS.pileSkills);
    expect(liveNotices("破产", "余银")[0]).toBe(exit[0]);
    for (const tile of [capital, released.index])
      expect(original(tile)).toContain(`${buyer.guohao}破产，归无主`);
    expect(original(city)).not.toContain("破产");
    if (mode === "倒旗")
      expect(useFxStore.getState().bankruptcyExit?.event).toMatchObject({
        playerId: buyer.id,
        capitalIndex: capital,
        releasedCities: [released.index],
      });
    else {
      expect(useFxStore.getState().bankruptcyExit).toBeNull();
      await clock.advance(CEREMONY.settleMs);
      expect(original(released.index)).not.toContain("破产");
    }
    act(() => socket.disconnect());
    await click(TESTIDS.connectionRetry);
    await act(async () => {
      sockets[1].open();
      sockets[1].receive(summary());
    });
    expect(seller()).toContain("现金 3040 两");
    expect(control(TESTIDS.seatAttr(2, "treasure")).textContent).toBe("0");
    expect(liveNotices("破产", "余银")).toHaveLength(0);
    expect(transfer()).toBeNull();
    expect(useFxStore.getState().bankruptcyExit).toBeNull();
    expect(original(capital)).not.toContain("破产");
    expect(sounds.filter((sound) => sound === "bankrupt" || sound === "cashTransfer")).toEqual(
      mode === "倒旗" ? ["bankrupt"] : [],
    );
  },
);

it.each(["奇谋百出", "休养生息"] as const)(
  "%s 进行中，行军和破产同批也等倒旗才撤下资格",
  async (trend) => {
    const game = playingAuthority(2, ["甲", "乙", "丙"]);
    armPhase(game, { round: 7, turnNumber: 21 });
    armFirstTrend(game, trend);
    finishRound(game);
    const buyer = 2;
    const name = game.players[buyer].guohao;
    armPhase(game, { activeIndex: buyer, turnPhase: "AwaitingJinnang" });
    grantProperty(game, 0, "prop-hanzhong", 2);
    giveTreasure(game, 0, takeTreasures(game, "胡饼"));
    const treasureId = game.players[0].treasures[0].id;
    placePlayer(game, buyer, game.tileIndexOfProperty("prop-hanzhong") - 1);
    setCash(game, buyer, 40);
    for (const seat of game.players.keys())
      giveJinnang(game, seat, seat === buyer ? ["横征暴敛"] : []);
    expect(game.submitCommand({ type: "useJinnang", cardId: "横征暴敛" })).toBeUndefined();
    pinDice(game, "march", [1]);
    const { clock, deliver } = await mountSettlement(game);
    if (trend === "奇谋百出") await click(TESTIDS.worldTrend);
    const eligible = () =>
      trend === "休养生息"
        ? control(TESTIDS.worldTrend).textContent.includes(name)
        : Array.from(control(TESTIDS.trendStandings).querySelectorAll("li"))
            .find((row) => row.textContent.includes(name))!
            .textContent.includes("有领奖资格");
    expect(eligible()).toBe(true);
    expect(game.submitCommand({ type: "rollAndMove" })).toBeUndefined();
    const events = [...game.gameEvents];
    expect(
      game.submitCommand({ type: "resolveTreasureOwner", action: { type: "fair", treasureId } }),
    ).toBeUndefined();
    events.push(...game.gameEvents);
    expect(game.submitCommand({ type: "declareBankruptcy" })).toBeUndefined();
    await deliver(events.concat(game.gameEvents));
    expect(control(TESTIDS.seatLocate(buyer)).getAttribute("aria-label")).not.toContain("破产");
    expect(eligible()).toBe(true);
    await act(nextFrame);
    await clock.frames(MARCH.maxSegMs);
    expect(control(TESTIDS.seatLocate(buyer)).getAttribute("aria-label")).toContain("破产");
    expect(eligible()).toBe(false);
  },
);

it("无债主时在资源页读出破产席、余银归银行和原有珍宝销毁", async () => {
  const game = playingAuthority(2, ["甲", "乙", "丙"]);
  armPhase(game, { activeIndex: 2 });
  giveTreasure(game, 2, takeTreasures(game, "草帽", "小斛"));
  setCash(game, 2, 40);
  armDebt(game, 1000, null);
  const { deliver } = await mountSettlement(game);
  await click(TESTIDS.pileSkills);
  expect(game.submitCommand({ type: "declareBankruptcy" })).toBeUndefined();
  await deliver(game.gameEvents);
  expect(
    liveNotices(`${game.players[2].guohao}破产`, "余银 40 两归银行", "珍宝 2 件销毁"),
  ).toHaveLength(1);
});

it.each(["合批", "跨批切页", "减动", "追平"])(
  "第 41、42 回合火烧颍川与洛阳，%s题头与播报逐次揭晓，末笔才交魏摸牌",
  async (mode) => {
    controller = createController("zhongyuan");
    setController(controller);
    if (mode === "减动") device().prefersReducedMotion = "reduce";
    const { board, catalog } = loadMap(zhongyuanData);
    const game = new GameEngine(board, catalog, createDice(180), {
      mapId: "zhongyuan",
      seed: 180,
      seats: ["魏", "秦", "衮", "宋", "益", "雍"].map((guohao) => ({
        name: guohao,
        guohao,
        isBot: false,
      })),
      targetNetWorth: 30000,
      startingCash: 10000,
      startingTreasures: 0,
    });
    game.beginCapitalSelection();
    while (game.phase === "Setup")
      game.pickCapital(game.currentSetupPlayerIndex, game.offeredCapitals[0]);
    for (let i = 0; i < 40; i++) {
      game.endTurn();
      if (game.pendingRoundSkillDraft === null) continue;
      // 只看两次火烧的赏金，排除回合开始和被锦囊指向时的额外收入。
      for (const { seat, candidates } of game.pendingRoundSkillDraft.offers) {
        const skillId = candidates.find((id) => id !== "suifeng" && id !== "chubianbujing")!;
        expect(game.chooseRoundSkill(seat, skillId)).toBeUndefined();
      }
    }
    expect([game.round, game.turnNumber, game.activeIndex]).toEqual([7, 41, 4]);
    grantProperty(game, 1, "prop-wancheng", 1);
    placePlayer(game, 4, 3);
    placePlayer(game, 5, 0);
    for (const seat of game.players.keys()) {
      giveJinnang(game, seat, seat >= 4 ? ["火烧连营"] : []);
      setCash(game, seat, 10000);
    }
    setJinnangPiles(game, Array(12).fill("急行令"), []);
    armPhase(game, { turnPhase: "AwaitingJinnang" });
    const { deliver, clock, sounds } = await mountSettlement(game, { withBroadcast: true });
    await click(TESTIDS.pileBroadcast);
    const weiHand = control(TESTIDS.seatAttr(0, "hand"));
    const cast = (tile: number) => {
      const card = { type: "useJinnang", cardId: "火烧连营", handIndex: 0 } as const;
      expect(game.submitCommand(card)).toBeUndefined();
      const events = [...game.gameEvents];
      expect(game.submitCommand({ ...card, targets: [tile] })).toBeUndefined();
      events.push(...game.gameEvents);
      beginGameEventBatch(game);
      game.endTurn();
      return events.concat(game.gameEvents);
    };
    if (mode === "跨批切页") {
      await deliver(cast(3));
      await click(TESTIDS.jinnangToggle);
      await deliver(cast(0));
      await click(TESTIDS.pileBroadcast);
    } else {
      setSnapPin(mode === "追平");
      try {
        await deliver([...cast(3), ...cast(0)]);
      } finally {
        setSnapPin(false);
      }
    }
    const current = () => container.querySelector("[data-broadcast-turn]")!;
    const instant = mode === "减动" || mode === "追平";
    for (const [turn, seat, city] of [
      [41, 4, "颍川"],
      [42, 5, "洛阳"],
    ] as const) {
      if (instant) {
        const history = container.querySelector(`[data-broadcast-turn="${turn}"]`)!;
        expect(history.textContent).toContain(city);
        expect(history.textContent).toContain("+45 两");
        continue;
      }
      if (turn === 42) {
        expect(control(TESTIDS.seatAttr(seat, "hand")).textContent).toBe("3");
        await clock.advance(FX.handDrawMs);
      }
      for (const ms of [
        CITY_STRIKE.source(false),
        CITY_STRIKE.card(false),
        CITY_STRIKE.line(false),
      ])
        await clock.advance(ms);
      const hit = useFxStore.getState().strike.frame!;
      expect(hit.stage).toBe("defense");
      expect(hit.strike.fireSource?.cityName).toBe(city);
      expect(hit.group?.cities.map(({ loss }) => loss.defenseLoss)).toEqual([3, 3, 3]);
      expect(control(TESTIDS.topbarOverview).textContent).toContain(game.players[seat].guohao);
      expect(control(TESTIDS.seatLocate(seat)).getAttribute("aria-label")).toContain(
        `当前回合 ${turn}`,
      );
      expect(control(TESTIDS.seatLocate(seat)).getAttribute("aria-label")).toContain("伤害来源");
      expect(control(TESTIDS.seatRail).querySelector("[aria-current]")).toBeNull();
      expect(current().getAttribute("data-broadcast-turn")).toBe(String(turn));
      expect(current().textContent).toContain(city);
      expect(current().textContent).not.toContain("+45 两");
      expect(control(TESTIDS.seatCash(seat)).textContent).toBe("10000");
      expect(weiHand.textContent).toBe("0");
      expect(control(TESTIDS.seatAttr(5, "hand")).textContent).toBe(turn === 41 ? "1" : "2");
      // 三城共用一段扣防时间。逐城让出演出队列，末城已受击也要等这一段走完才归账。
      const step = Math.round(CITY_STRIKE.breachMs / 3);
      await clock.advance(step);
      expect(current().textContent).toContain("2 城受击");
      await clock.advance(step);
      expect(current().textContent).toContain("3 城受击");
      expect(current().textContent).not.toContain("+45 两");
      expect(control(TESTIDS.seatCash(seat)).textContent).toBe("10000");
      expect(weiHand.textContent).toBe("0");
      await clock.advance(CITY_STRIKE.breachMs - 2 * step);
      expect(container.querySelector(`[data-broadcast-turn="${turn}"]`)!.textContent).toContain(
        "+45 两",
      );
    }
    expect(current().getAttribute("data-broadcast-turn")).toBe("43");
    for (const seat of [4, 5]) {
      expect(game.players[seat].cash).toBe(10045);
      expect(control(TESTIDS.seatLocate(seat)).getAttribute("aria-label")).toContain(
        "现金 10045 两",
      );
    }
    expect(current().textContent).toContain("摸锦囊");
    expect(weiHand.textContent).toBe("2");
    expect(control(TESTIDS.seatLocate(0)).getAttribute("aria-label")).toContain("锦囊 2 张");
    expect(sounds.filter((sound) => sound === "cityHit")).toHaveLength(instant ? 0 : 2);
  },
);

it.each([0, 1])("查阅首张识破时整窗随同批到达，根据本席实扣位置 %i 恢复详情", async (handIndex) => {
  const authority = playingAuthority(2, ["甲", "乙"]);
  armPhase(authority, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
  giveJinnang(authority, 0, ["横征暴敛"]);
  giveJinnang(authority, 1, ["识破诡计", "识破诡计"]);
  const { deliver } = await mountSettlement(authority);
  await click(TESTIDS.jinnangToggle);
  await click(TESTIDS.jinnangCard("识破诡计"));
  const detail = control(TESTIDS.jinnangDetail);
  authority.submitCommand({ type: "useJinnang", cardId: "横征暴敛" });
  const opened = authority.gameEvents.slice();
  authority.submitCommand({
    type: "respondReaction",
    seat: 1,
    use: true,
    cardId: "识破诡计",
    handIndex,
  });
  await deliver([...opened, ...authority.gameEvents]);
  expect(controller.seatView.snapshot.players[1].jinnangHand).toEqual(["识破诡计"]);
  expect(detail.isConnected).toBe(handIndex === 1);
});

it("决胜摇签中断线直达终榜，归座保留统计，解散后同进程再开局仍演出", async () => {
  const authority = playingAuthority(2, ["甲", "乙"]);
  armPhase(authority, { activeIndex: 1 - authority.roundAnchor, turnPhase: "EndTurn" });
  for (const seat of [0, 1]) {
    setCash(authority, seat, authority.targetNetWorth);
    giveJinnang(authority, seat, []);
  }
  pinDice(authority, "duel", [6, 2]);
  const { socket, summary, deliver, sounds, clock } = await mountSettlement(authority);
  beginGameEventBatch(authority);
  authority.endTurn();
  await deliver(authority.gameEvents);
  await clock.advance(DUEL.curtainMs);
  await clock.advance(DUEL.windupMs);
  expect(control(TESTIDS.duelVerdict).dataset.verdict).toBe("pending");
  act(() => socket.disconnect());
  expect(document.querySelector(`[data-testid="${TESTIDS.connectionBanner}"]`)).toBeNull();
  expect(control(SCROLL_TESTIDS.victoryRestart).disabled).toBe(false);
  await click(SCROLL_TESTIDS.victoryStatistics);
  await click(SCROLL_TESTIDS.statisticsCategory("city"));
  await act(async () => {
    controller.reconnect();
    sockets[1].open();
    sockets[1].receive(summary());
  });
  expect(control(SCROLL_TESTIDS.statisticsCategory("city")).getAttribute("aria-selected")).toBe(
    "true",
  );
  await click(SCROLL_TESTIDS.statisticsBack);
  await clock.advance(5000);
  expect(sounds).toEqual([]);

  await act(async () => {
    sockets[1].receive({ type: "dismissed", roomId: ROOM.roomId });
    root!.render(<LobbyScreen onExit={returnHome} />);
  });
  expect(useGameStore.getState().screen).toBe("lobby");
  await click(LID.back);
  expect(getController()).toBeNull();
  act(() => root!.render(null));
  const next = startAuthority();
  controller = createController();
  setController(controller);
  await controller.joinRoom(ROOM.roomId);
  const current = sockets[2];
  await act(async () => {
    current.open();
    current.receive(summary(next));
    while (next.phase === "Setup") {
      beginGameEventBatch(next);
      expect(next.pickCapital(next.currentSetupPlayerIndex, next.offeredCapitals[0]).ok).toBe(true);
      current.receive(seatEventBatch(next, 1));
    }
  });
  await waitForGameArchive(next.gameId);
  for (const _seat of next.draftOrder) {
    expect(sounds).not.toContain("gameStart");
    await clock.advance(FX.capitalRaiseMs);
  }
  expect(sounds.filter((sound) => sound === "gameStart")).toHaveLength(1);
});

it("安全高 288 的八席局保留七整行，轮次随题头显示", async () => {
  const authority = playingAuthority(7, eightSeats);
  // happy-dom 不排版，提供安全区、轮次的实际占高和整行触区下限。
  const rect = HTMLElement.prototype.getBoundingClientRect;
  using _measure = spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      if (this.getAttribute("aria-label") === "座次与轮次") {
        this.style.paddingBottom = "28px";
        this.style.setProperty("--touch-target", "40px");
        return new DOMRect(0, 32, 82, 288);
      }
      return rect.call(this);
    },
  );
  await mountSettlement(authority);
  expect(control(TESTIDS.topbarOverview).getAttribute("aria-label")).toContain("第1轮");
  expect(control(TESTIDS.seatRail).getAttribute("aria-description")).toContain("7");
});

function elevenTurns() {
  const authority = playingAuthority(2, ["甲", "乙", "丙", "丁", "戊", "己"]);
  for (let i = 0; i < 10; i++) {
    authority.endTurn();
    if (authority.pendingRoundSkillDraft !== null) answerRoundSkillDraft(authority);
  }
  return authority;
}

function broadcastTurns() {
  return Array.from(container.querySelectorAll<HTMLElement>("[data-broadcast-turn]"), (group) =>
    Number(group.dataset.broadcastTurn),
  );
}

function burnedCities() {
  const game = playingAuthority(14, ["甲", "乙", "丙", "丁", "戊", "己"]);
  for (const seat of game.players.keys()) giveJinnang(game, seat, seat === 2 ? ["火烧连营"] : []);
  setDefense(game, 0, "prop-youzhou", 37);
  armPhase(game, { turnPhase: "AwaitingJinnang" });
  const card = { type: "useJinnang", cardId: "火烧连营", handIndex: 0 } as const;
  expect(game.submitCommand(card)).toBeUndefined();
  expect(game.submitCommand({ ...card, targets: [3] })).toBeUndefined();
  for (let turn = 1; turn <= 4; turn++) game.endTurn();
  return game;
}

it("燃烧到期逐城列出实扣，展开原火烧连营仍是当时的防御和奖励", async () => {
  await mountSettlement(burnedCities(), { withBroadcast: true });
  await click(TESTIDS.pileBroadcast);
  const tick = container.querySelector('[data-broadcast-turn="4"] button')!.textContent;
  for (const name of ["幽州", "临淄", "辽东"]) expect(tick).toContain(`${name} · 扣防 1 点`);
  expect(tick).toContain("+15 两");
  const fire = container.querySelector<HTMLButtonElement>('[data-broadcast-turn="1"] button')!;
  expect(fire.textContent).toContain("+45 两");
  await act(async () => fire.click());
  const details = document.getElementById(fire.getAttribute("aria-controls")!)!.textContent;
  expect(details).toContain("幽州 · 防御 37 → 34");
  for (const name of ["临淄", "辽东"]) expect(details).toContain(`${name} · 防御 40 → 37`);
  expect(details.match(/\+15 两/g)).toHaveLength(3);
});

it("翻到幽州明细时跨回合被询问，暂收和答完都回到同一行内位置", async () => {
  const game = burnedCities();
  giveJinnang(game, 0, ["横征暴敛"]);
  giveJinnang(game, 1, ["识破诡计"]);
  giveJinnang(game, 3, []); // 移除第 2 回合摸到的识破，只询问本席。
  const { socket, summary } = await mountSettlement(game, { withBroadcast: true });
  await click(TESTIDS.pileBroadcast);
  const viewport = container.querySelector<HTMLElement>("[data-broadcast-scroll]")!;
  using feed = measureBroadcast(viewport, () => (game.pendingReaction ? 139 : 0));
  feed.limitScroll();
  const fire = () => feed.rows().find((row) => row.textContent.includes("火烧连营"))!;
  await act(async () => fire().querySelector("button")!.click());
  feed.scroll(feed.offset(fire()) + 92);
  const readYouzhou = () => {
    expect(fire().textContent).toContain("幽州 · 防御 37 → 34");
    expect(feed.offset(fire())).toBe(-92);
  };
  readYouzhou();
  // 新回合将第一回合的火烧移出实时五组，横征与换回合同批送达。
  armPhase(game, { activeIndex: 5 });
  finishTurn(game);
  game.submitCommand({ type: "useJinnang", cardId: "横征暴敛" });
  const seq = game.pendingReaction!.seq;
  await act(async () =>
    socket.receive({
      ...summary(),
      decisionPoint: `反应/${seq}/1`,
      decisionOptions: reactionChoicesForSeat(game, 1),
      reactionTiming: { seq, remainingMs: 6000 },
    }),
  );
  await click(TESTIDS.reactionMinimize);
  readYouzhou();
  await click(TESTIDS.reactionEntry);
  await click(TESTIDS.reactionConfirm);
  const { cmd, submissionId } = socket.sent.at(-1)!.submission;
  if (cmd.type !== "respondReaction") throw new Error("未提交识破应答");
  expect(game.submitCommand(cmd)).toBeUndefined();
  await act(async () => {
    socket.receive(summary());
    socket.receive({ type: "submissionResult", outcome: "accepted", submissionId });
  });
  readYouzhou();
  expect(feed.rows().filter((row) => row.textContent.includes("原来的锦囊失效"))).toHaveLength(1);
});

function expectNoBroadcast() {
  expect(
    container.querySelector('[aria-label="最近回合播报"], [aria-label="事件播报"]'),
  ).toBeNull();
}

function liveNotices(...words: string[]) {
  const regions = container.querySelectorAll(
    '[role="status"]:not([aria-hidden="true"], [aria-live="off"])',
  );
  return Array.from(regions).filter((node) =>
    words.every(
      (word) => node.textContent.includes(word) || node.getAttribute("aria-label")?.includes(word),
    ),
  );
}

it("减动时同城两次冲车，旁观席先听到识破免损，后听到空城计保城、实扣为零", async () => {
  device().prefersReducedMotion = "reduce";
  const game = playingAuthority(7, ["甲", "乙", "丙"]);
  const [start, city] = unownedRoute(game, 2);
  armPhase(game, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
  placePlayer(game, 0, start.index);
  grantProperty(game, 2, city.propertyId, 1);
  setDefense(game, 2, city.propertyId, 1);
  game.gainSkill(2, "kongchengji");
  giveJinnang(game, 0, ["冲车", "冲车", "急行令"]);
  giveJinnang(game, 1, []);
  giveJinnang(game, 2, ["识破诡计"]);
  const { deliver, socket, summary } = await mountSettlement(game);
  const attack = async () => {
    const play = { type: "useJinnang", cardId: "冲车", handIndex: 0 } as const;
    expect(game.submitCommand(play)).toBeUndefined();
    expect(game.submitCommand({ ...play, targets: [city.index] })).toBeUndefined();
    await deliver(game.gameEvents);
  };
  await attack();
  expect(liveNotices(city.name, "免损")).toHaveLength(0);
  expect(
    game.submitCommand({ type: "respondReaction", seat: 2, use: true, cardId: "识破诡计" }),
  ).toBeUndefined();
  await deliver(game.gameEvents);
  expect(liveNotices(city.name, "免损")).toHaveLength(1);
  expect(liveNotices("扣防")).toHaveLength(0);
  await attack();
  const result = liveNotices(city.name, "扣防 0 点", "空城计");
  expect(result).toHaveLength(1);
  expect(result[0].textContent).toContain(game.players[0].guohao + "冲车");
  expect(result[0].textContent).toContain(game.players[2].guohao + "空城计");
  expect(result[0].textContent).not.toContain("免损");
  await click(TESTIDS.pileSkills);
  expect(liveNotices(city.name, "扣防 0 点")[0]).toBe(result[0]);
  act(() => socket.disconnect());
  await click(TESTIDS.connectionRetry);
  await act(async () => {
    sockets[1].open();
    sockets[1].receive(summary());
  });
  expect(liveNotices(city.name, "扣防 0 点")).toHaveLength(0);
});

it("留在珍宝页看同城两击，逐笔收款后查播报、翻页和战报仍是原来的两笔", async () => {
  const game = elevenTurns();
  const [start, city] = unownedRoute(game, 2);
  armPhase(game, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
  placePlayer(game, 0, start.index);
  grantProperty(game, 2, city.propertyId, 1);
  for (const seat of game.players.keys())
    giveJinnang(game, seat, seat === 0 ? ["投石", "冲车"] : []);
  const { deliver, clock, socket, summary } = await mountSettlement(game, { withBroadcast: true });
  await click(TESTIDS.pileTreasures);
  const offset = summary().log.length;
  const cash = game.players[0].cash;
  const check = (defense: number, gain: number) => {
    expectNoBroadcast();
    expect(control(TESTIDS.pileTreasures).getAttribute("aria-selected")).toBe("true");
    expect(
      container.querySelector(TESTIDS.city(city.index))!.getAttribute("aria-description"),
    ).toContain(`防御 ${defense}／40`);
    expect(control(TESTIDS.seatLocate(0)).getAttribute("aria-label")).toContain(
      `现金 ${cash + gain} 两`,
    );
  };
  for (const [cardId, defense, before, after] of [
    ["投石", 37, 0, 15],
    ["冲车", 28, 15, 60],
  ] as const) {
    const card = { type: "useJinnang", cardId } as const;
    expect(game.submitCommand(card)).toBeUndefined();
    expect(game.submitCommand({ ...card, targets: [city.index] })).toBeUndefined();
    await deliver(game.gameEvents);
    for (const ms of [
      CITY_STRIKE.source(false, cardId),
      CITY_STRIKE.card(false, cardId),
      CITY_STRIKE.line(false, cardId),
    ])
      await clock.advance(ms);
    check(defense, before);
    // 实扣和即时奖由左翼归账时报告。铜钱仍在途时只读出本次命中后的余防。
    const hit = liveNotices(city.name, "防御");
    expect(hit).toHaveLength(1);
    expect(hit[0].textContent).toContain(`防御 ${defense} 点`);
    expect(hit[0].textContent).not.toContain("两");
    await act(async () =>
      control(TESTIDS.cashFly(0)).dispatchEvent(new Event("animationend", { bubbles: true })),
    );
    check(defense, after);
    await clock.advance(CITY_STRIKE.breachMs);
  }
  await act(async () =>
    socket.receive({
      type: "gameLog",
      gameId: game.gameId,
      offset,
      lines: summary().log.slice(offset),
      capturedAt: Date.now(),
    }),
  );
  await click(TESTIDS.pileBroadcast);
  expect(broadcastTurns()).toEqual([11, 10, 9, 8, 7]);
  const hits = () =>
    Array.from(
      container.querySelectorAll<HTMLButtonElement>('[data-broadcast-turn="11"] button'),
    ).filter((row) => /冲车|投石/.test(row.textContent));
  expect(hits().map((row) => row.textContent)).toEqual([
    expect.stringMatching(/冲车.*45 两/),
    expect.stringMatching(/投石.*15 两/),
  ]);
  await act(async () => hits()[1].click());
  await click(TESTIDS.broadcastEarlier);
  expect(broadcastTurns()).toEqual([11, 10, 9, 8, 7, 6, 5, 4, 3, 2]);
  await click(TESTIDS.pileTreasures);
  await click(TESTIDS.pileBroadcast);
  const reading = hits()[1];
  expect(reading.getAttribute("aria-expanded")).toBe("true");
  expect(document.getElementById(reading.getAttribute("aria-controls")!)!.textContent).toContain(
    "防御 40 → 37",
  );
  await click(TESTIDS.settingsButton);
  await click(TESTIDS.settingsWarReport);
  const report = control(TESTIDS.logDrawer).textContent;
  expect(report).toMatch(/实扣 9 点防御值，得即时奖励 45 两.*实扣 3 点防御值，得即时奖励 15 两/);
});

it("播报每次接上五个实际回合，尾页接至开局，回到最新收起明细与历史", async () => {
  await mountSettlement(elevenTurns(), { withBroadcast: true });
  await click(TESTIDS.pileBroadcast);
  using feed = measureBroadcast(container.querySelector<HTMLElement>("[data-broadcast-scroll]")!);
  const anchor = feed.rows().at(-1)!;
  feed.scroll(feed.offset(anchor) - 36);
  expect(broadcastTurns()).toEqual([11, 10, 9, 8, 7]);
  await click(TESTIDS.broadcastEarlier);
  expect(feed.offset(anchor)).toBe(36);
  expect(broadcastTurns()).toEqual([11, 10, 9, 8, 7, 6, 5, 4, 3, 2]);
  await click(TESTIDS.broadcastEarlier);
  expect(feed.offset(anchor)).toBe(36);
  expect(broadcastTurns()).toEqual([11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 0]);
  expect(container.querySelector(`[data-testid="${TESTIDS.broadcastEarlier}"]`)).toBeNull();
  const capital = Array.from(
    container.querySelectorAll('[data-broadcast-turn="0"] li[data-broadcast-action]'),
  ).filter((row) => row.textContent.includes("建「幽州」"));
  expect(capital).toHaveLength(1);
  expect(capital[0].textContent.match(/1500 两/g)).toHaveLength(1);
  expect(capital[0].querySelector("button")).toBeNull();
  const row = container.querySelector<HTMLButtonElement>('[data-broadcast-turn="1"] button')!;
  await act(async () => row.click());
  expect(row.getAttribute("aria-expanded")).toBe("true");
  await click(TESTIDS.broadcastLatest);
  expect(broadcastTurns()).toEqual([11, 10, 9, 8, 7]);
  await click(TESTIDS.broadcastEarlier);
  await click(TESTIDS.broadcastEarlier);
  expect(
    container.querySelector('[data-broadcast-turn="1"] button')?.getAttribute("aria-expanded"),
  ).toBe("false");
});

it("实时新回合把明细移入历史，切页与短断校准后保留原行动，前后不漏不重", async () => {
  const authority = elevenTurns();
  const { socket, summary, deliver } = await mountSettlement(authority, { withBroadcast: true });
  await click(TESTIDS.pileBroadcast);
  await click(TESTIDS.broadcastEarlier);
  const row = container.querySelector<HTMLElement>(
    '[data-broadcast-turn="7"] [data-broadcast-action]',
  )!;
  const selector = `[data-broadcast-action="${row.dataset.broadcastAction}"] button`;
  await act(async () => row.querySelector("button")!.click());
  beginGameEventBatch(authority);
  authority.endTurn();
  await deliver(authority.gameEvents);
  expect(broadcastTurns()).toEqual([12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2]);
  expect(container.querySelector(selector)?.getAttribute("aria-expanded")).toBe("true");
  await click(TESTIDS.pileTreasures);
  act(() => socket.disconnect());
  authority.endTurn();
  await click(TESTIDS.connectionRetry);
  await act(async () => {
    sockets[1].open();
    sockets[1].receive(summary());
  });
  await click(TESTIDS.pileBroadcast);
  expect(broadcastTurns()).toEqual([13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2]);
  expect(container.querySelector(selector)?.getAttribute("aria-expanded")).toBe("true");
  await click(TESTIDS.broadcastEarlier);
  const ids = Array.from(
    container.querySelectorAll<HTMLElement>("[data-broadcast-action]"),
    (el) => el.dataset.broadcastAction,
  );
  expect(new Set(ids).size).toBe(ids.length);
  expect(broadcastTurns().slice(-2)).toEqual([1, 0]);
  await click(TESTIDS.broadcastLatest);
  expect(broadcastTurns()).toEqual([13, 12, 11, 10, 9]);
});

it("先到事件等公开日志，旧页缺回合时原位报错，归座补齐后重试同一页", async () => {
  const authority = playingAuthority(2, ["甲", "乙", "丙", "丁", "戊", "己"]);
  const { deliver, summary } = await mountSettlement(authority, { withBroadcast: true });
  await click(TESTIDS.pileBroadcast);
  beginGameEventBatch(authority);
  for (let i = 0; i < 5; i++) authority.endTurn();
  await deliver(authority.gameEvents);
  const feed = container.querySelector('[aria-label="最近回合播报"]')!;
  expect(broadcastTurns()).toEqual([6, 5, 4, 3, 2]);
  expect(feed.querySelector('[role="status"]')).not.toBeNull();
  expect(feed.querySelector(`[data-testid="${TESTIDS.broadcastEarlier}"]`)).toBeNull();
  const incomplete = summary();
  incomplete.log = incomplete.log.map((line) =>
    line.turn === 1 ? { ...line, broadcast: undefined } : line,
  );
  async function rejoin(frame: typeof incomplete) {
    act(() => sockets.at(-1)!.disconnect());
    await click(TESTIDS.connectionRetry);
    await act(async () => {
      const connection = sockets.at(-1)!;
      connection.open();
      connection.receive(frame);
    });
  }
  await rejoin(incomplete);
  await act(async () =>
    feed.querySelector<HTMLButtonElement>('[data-broadcast-turn="2"] button')!.click(),
  );
  await click(TESTIDS.broadcastEarlier);
  expect(feed.querySelector('[role="alert"]')?.textContent).toContain("第 1 回合");
  expect(broadcastTurns()).toEqual([6, 5, 4, 3, 2]);
  authority.endTurn();
  answerRoundSkillDraft(authority);
  await rejoin(summary());
  expect(broadcastTurns()).toEqual([7, 6, 5, 4, 3, 2]);
  await click(TESTIDS.broadcastEarlier);
  expect(feed.querySelector('[role="alert"]')).toBeNull();
  expect(broadcastTurns()).toEqual([7, 6, 5, 4, 3, 2, 1, 0]);
});

it("战报读取等公开日志，断档后原位重试，旧连接迟到的回包不能改写新页", async () => {
  const authority = playingAuthority(2, ["甲", "乙"]);
  const initial = readWarReport(projectSeatSummary(authority, 1).log).length;
  for (let i = initial; i < 141; i++) authority.logEvent("system", null, `旧战报 ${i}`, `old=${i}`);
  const { socket, summary, deliver } = await mountSettlement(authority);
  const offset = summary().log.length;
  beginGameEventBatch(authority);
  authority.endTurn();
  await deliver(authority.gameEvents);
  await click(TESTIDS.settingsButton);
  await click(TESTIDS.settingsWarReport);
  const report = control<HTMLElement>(TESTIDS.logDrawer);
  expect(report.querySelector('[role="status"]')).not.toBeNull();
  const unread = () =>
    document.querySelector(`[data-testid="${TESTIDS.settingsUnreadDot}"]`) !== null;
  expect(unread()).toBe(true);
  const list = report.querySelector("ul")!;
  const oldRow = list.firstElementChild!;
  const scroll = (top: number) =>
    act(() => {
      list.scrollTop = top;
      list.dispatchEvent(new Event("scroll"));
    });
  expect(list.childElementCount).toBe(100);
  scroll(64);
  await click(TESTIDS.logEarlier);
  expect(list.childElementCount).toBe(141);
  expect(list.firstElementChild === oldRow).toBe(true);
  expect(list.scrollTop).toBe(64);
  authority.logEvent("system", null, "断档补回", "recovered");
  const late = socket.onmessage!;
  await act(async () =>
    socket.receive({
      type: "gameLog",
      gameId: authority.gameId,
      offset: offset + 1,
      lines: summary().log.slice(offset + 1),
      capturedAt: Date.now(),
    }),
  );
  expect(report.querySelector('[role="alert"]')?.textContent).toContain("断档");
  expect(list.textContent).not.toContain("断档补回");
  const retry = report.querySelector<HTMLButtonElement>('[role="alert"] button')!;
  await act(async () => {
    retry.click();
    retry.click();
  });
  expect(sockets).toHaveLength(2);
  expect(control(TESTIDS.connectionBanner).textContent).toContain("正在重新连接");
  await act(async () => {
    sockets[1].open();
    sockets[1].receive(summary());
    authority.logEvent("system", null, "旧连接回包", "late");
    late({ data: encodeDownlink(summary()) });
  });
  expect(report.querySelector('[role="alert"], [role="status"]')).toBeNull();
  expect(list.contains(oldRow)).toBe(true);
  expect(list.firstElementChild!.textContent).toContain("断档补回");
  expect(list.textContent).not.toContain("旧连接回包");
  expect(unread()).toBe(true);
  scroll(0);
  expect(unread()).toBe(false);
});

it("军情密探只在本次授权内显示暗牌，短断即撤，原座校准不重放", async () => {
  const authority = playingAuthority(1, ["甲", "乙"]);
  armPhase(authority, { activeIndex: 1, turnPhase: "AwaitingJinnang" });
  giveJinnang(authority, 1, ["军情密探"]);
  giveJinnang(authority, 0, ["冲车"]);
  const { socket, summary, deliver, clock } = await mountSettlement(authority);
  for (const targets of [undefined, [0]]) {
    expect(
      authority.submitCommand({ type: "useJinnang", cardId: "军情密探", targets }),
    ).toBeUndefined();
    await deliver(authority.gameEvents);
  }
  await clock.advance(PUBLIC_CARDS.enterMs + PUBLIC_CARDS.readMs);
  await clock.advance(cardImpactMs(false));
  await click(TESTIDS.peekCard("冲车"));
  expect(control(TESTIDS.jinnangDetail).textContent).toContain("冲车");
  act(() => socket.disconnect());
  const peekOpen = () => document.querySelector(`[data-testid="${TESTIDS.peekModal}"]`) !== null;
  expect(peekOpen()).toBe(false);
  await click(TESTIDS.connectionRetry);
  await act(async () => {
    sockets[1].open();
    sockets[1].receive(summary());
  });
  expect(peekOpen()).toBe(false);
  expect(control(TESTIDS.seatAttr(0, "hand")).getAttribute("aria-label")).toContain("1");
  await checkpointGameDiagnostics(authority.gameId);
  const exported = JSON.stringify(await loadArchivedGame(authority.gameId));
  expect(exported).toContain("军情密探");
  expect(exported).not.toContain("冲车");
});

it("断线期间轮到本席出牌，重连校准保留播报，手动打开锦囊可用", async () => {
  const authority = playingAuthority(1, ["甲", "乙"]);
  giveJinnang(authority, 1, ["急行令"]);
  const { socket, summary } = await mountSettlement(authority, { withBroadcast: true });
  await click(TESTIDS.pileBroadcast);
  act(() => socket.disconnect());
  authority.endTurn();
  expect(authority.turnNumber).toBe(2);
  await click(TESTIDS.connectionRetry);
  await act(async () => {
    sockets[1].open();
    sockets[1].receive({
      ...summary(),
      decisionPoint: "重连出牌",
      decisionOptions: { kind: "playJinnang" },
    });
  });
  expect(control(TESTIDS.actionbarPass).disabled).toBe(false);
  expect(turnOpening()).toBeNull();
  expect(liveNotices("你的回合")).toHaveLength(0);
  expect(control(TESTIDS.pileBroadcast).getAttribute("aria-selected")).toBe("true");
  await click(TESTIDS.jinnangToggle);
  await click(TESTIDS.jinnangCard("急行令"));
  expect(control(TESTIDS.actionbarPlay).disabled).toBe(false);
});

async function mountRoundIncome({ withBroadcast = false } = {}) {
  const authority = playingAuthority(5, ["甲", "乙", "丙"]);
  for (const seat of [0, 1, 2]) setCash(authority, seat, 10000);
  const counties = [grantIncomeCity(authority, 0, "县"), grantIncomeCity(authority, 0, "县")];
  const prefecture = grantIncomeCity(authority, 1, "郡");
  giveJinnang(authority, 1, ["识破诡计"]);
  // 后续只分批交付轮末收入，首份摘要就应处在末席回合。
  const count = authority.players.length;
  const activeIndex = (authority.roundAnchor + count - 1) % count;
  armPhase(authority, { activeIndex, turnPhase: "EndTurn" });
  const { summary, deliver, sounds, clock } = await mountSettlement(authority, { withBroadcast });
  const closeRound = () => {
    return finishTurn(authority).filter(
      (event) => event.kind === "cashChanged" && event.reason === "city-income",
    );
  };
  const balances = () =>
    [0, 1, 2].map((seat) => Number(control(TESTIDS.seatCash(seat)).textContent));
  return {
    authority,
    counties,
    prefecture,
    readCity: (tile: number) =>
      container.querySelector(TESTIDS.city(tile))!.getAttribute("aria-description"),
    summary,
    closeRound,
    deliver,
    balances,
    coins: () => sounds.filter((s) => s === "coin"),
    advance: clock.advance,
  };
}

it.each(["reduce", "no-preference", "snap"])(
  "守城收益跨批按席合计，末笔到达才同拍归账一次（%s）",
  async (motion) => {
    device().prefersReducedMotion = motion === "snap" ? "no-preference" : motion;
    const {
      authority,
      counties,
      prefecture,
      readCity,
      closeRound,
      deliver,
      balances,
      coins,
      advance,
    } = await mountRoundIncome({ withBroadcast: true });
    expect(balances()).toEqual([10000, 10000, 10000]);
    const incomes = closeRound();
    setSnapPin(motion === "snap");
    try {
      await deliver(incomes.slice(0, 2));
    } finally {
      setSnapPin(false);
    }
    expect(controller.seatView.snapshot.players[0].cash).toBe(10150);
    expect(balances()).toEqual([10000, 10000, 10000]);
    expect(control(TESTIDS.seatRail).textContent).not.toContain("+150");
    for (const city of counties) expect(readCity(city.index)).not.toContain("守城收益");
    expect(container.textContent).not.toContain("守城收益");
    expect(coins()).toHaveLength(0);
    await click(TESTIDS.jinnangToggle);
    await deliver(incomes.slice(2));
    expect(balances()).toEqual([10150, 10115, 10000]);
    expect(control(TESTIDS.jinnangRack).isConnected).toBe(true);
    expect(useFxStore.getState().cashFlies).toEqual([]);
    expect(coins()).toHaveLength(1);
    // 减动保留静态读数，越过普通浮字的寿命仍可核对。
    if (motion === "reduce") await advance(Motion.dur.fx);
    expect(control(TESTIDS.seat(0)).textContent).toContain("+150 两");
    expect(control(TESTIDS.seatSelf).textContent).toContain("+115 两");
    expect(control(TESTIDS.seat(2)).textContent).not.toContain("+");
    const [first, second] = authority.players;
    for (const city of counties)
      expect(readCity(city.index)).toContain(`${first.guohao} · 1 级守城收益 +75 两`);
    expect(readCity(prefecture.index)).toContain(`${second.guohao} · 1 级守城收益 +115 两`);
    expect(readCity(first.capitalIndex)).not.toContain("守城收益");
    grantProperty(authority, 1, prefecture.propertyId, 2);
    await deliver(closeRound());
    expect(balances()).toEqual([10300, 10345, 10000]);
    expect(control(TESTIDS.seatSelf).textContent).toContain("+230 两");
    expect(control(TESTIDS.seatSelf).textContent).not.toContain("+115 两");
    expect(readCity(prefecture.index)).toContain(`${second.guohao} · 2 级守城收益 +230 两`);
    expect(coins()).toHaveLength(2);
    if (motion === "no-preference") {
      await advance(Motion.dur.fx);
      expect(readCity(prefecture.index)).not.toContain("守城收益");
    }
    await click(TESTIDS.pileBroadcast);
    const row = Array.from(
      container.querySelectorAll<HTMLButtonElement>('[aria-label="最近回合播报"] button'),
    ).find((entry) => entry.textContent.includes("第 1 轮结算"));
    if (!row) throw new Error("未收到首轮守城收益");
    expect(row.textContent).toContain("+150 两");
    expect(row.textContent).toContain("+115 两");
    act(() => row.click());
    const detail = document.getElementById(row.getAttribute("aria-controls")!);
    expect(detail?.textContent).toContain("+150 两");
    expect(detail?.textContent).toContain("+115 两");
  },
);

async function deliverRoundDraft(authority: GameEngine, events: GameEvent[]) {
  const frame = seatEventBatch(authority, 1, events);
  await act(async () =>
    sockets[0].receive({
      ...frame,
      decisionPoint: roundSkillDecisionPointOf(authority, 1),
      decisionOptions: { kind: "roundSkillDraft" },
    }),
  );
  return frame.decisionDetails.roundSkillDraft!;
}

async function inspectSeat(game: GameEngine, seat: number) {
  await act(async () =>
    control(TESTIDS.warlordsOverview)
      .querySelector<HTMLButtonElement>(`[aria-label="查看${game.players[seat].guohao}的详情"]`)!
      .click(),
  );
}

async function readSeatCash(game: GameEngine, seat: number) {
  await inspectSeat(game, seat);
  await click(TESTIDS.warlordTab("cash"));
  return control(TESTIDS.cashLedger);
}

it("旁观席在资源页只听到一次公开来牌，抢答未被采用的识破也不进用牌记录", async () => {
  const game = playingAuthority(7, ["甲", "乙", "丙", "丁"]);
  armPhase(game, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
  giveJinnang(game, 0, ["横征暴敛"]);
  giveJinnang(game, 1, []);
  giveJinnang(game, 2, ["识破诡计"]);
  giveJinnang(game, 3, ["军情密探", "识破诡计"]);
  const { deliver, clock } = await mountSettlement(game);
  expect(game.submitCommand({ type: "useJinnang", cardId: "横征暴敛" })).toBeUndefined();
  await deliver(game.gameEvents);
  expectNoBroadcast();
  const waiting = liveNotices("横征暴敛");
  expect(waiting).toHaveLength(1);
  const original = waiting[0].textContent;
  expect(original).toContain(game.players[0].guohao);
  expect(original).not.toMatch(/失效|恢复|识破诡计|军情密探/);
  const answer = { type: "respondReaction", use: true, cardId: "识破诡计" } as const;
  expect(game.submitCommand({ ...answer, seat: 3, handIndex: 1 })).toBeUndefined();
  await deliver(game.gameEvents);
  await click(TESTIDS.pileSkills);
  expect(liveNotices("横征暴敛")).toHaveLength(1);
  expect(liveNotices("横征暴敛")[0]).toBe(waiting[0]);
  expect(waiting[0].textContent).toBe(original);
  expect(game.submitCommand({ ...answer, seat: 2, handIndex: 0 })).toBeUndefined();
  await deliver(game.gameEvents);
  await clock.advance(PUBLIC_CARDS.enterMs * 2);
  await click(TESTIDS.topbarOverview);
  await inspectSeat(game, 0);
  await click(TESTIDS.warlordTab("cards"));
  const record = control(TESTIDS.seatCardHistory).textContent;
  expect(record).toContain(`${game.players[2].guohao}用识破诡计`);
  expect(record).not.toContain(`${game.players[3].guohao}用识破诡计`);
  expect(record).not.toContain("军情密探");
});

it("归座查用牌，同回合两次拆桥按原计与目标分开，换席返回仍读原处", async () => {
  const game = playingAuthority(2, ["甲", "乙", "丙", "丁", "戊", "己"]);
  armPhase(game, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
  giveJinnang(game, 0, ["过河拆桥", "过河拆桥", "识破诡计", "急行令"]);
  giveJinnang(game, 1, ["冲车"]);
  giveJinnang(game, 2, ["识破诡计"]);
  const play = { type: "useJinnang", cardId: "过河拆桥", handIndex: 0 } as const;
  const counter = { type: "respondReaction", use: true, cardId: "识破诡计" } as const;
  expect(game.submitCommand(play)).toBeUndefined();
  expect(game.submitCommand({ ...play, targets: [2] })).toBeUndefined();
  expect(game.submitCommand({ ...counter, seat: 2, handIndex: 0 })).toBeUndefined();
  expect(game.submitCommand({ ...counter, seat: 0, handIndex: 1 })).toBeUndefined();
  expect(game.submitCommand(play)).toBeUndefined();
  expect(game.submitCommand({ ...play, targets: [1] })).toBeUndefined();
  expect(game.submitCommand({ ...play, cardId: "急行令" })).toBeUndefined();
  for (let step = 0; step < 4; step++) {
    game.endTurn();
    if (game.pendingRoundSkillDraft) answerRoundSkillDraft(game);
  }
  const { socket, summary } = await mountSettlement(game);
  await click(TESTIDS.topbarOverview);
  await inspectSeat(game, 0);
  await click(TESTIDS.warlordTab("cards"));
  const history = () => control(TESTIDS.seatCardHistory);
  const rows = () => Array.from(history().querySelectorAll("article"), (row) => row.textContent);
  const [actor, first, second] = [0, 2, 1].map((seat) => game.players[seat].guohao);
  const both = rows();
  expect(both).toHaveLength(2);
  expect(both[0]).toContain(`${second} 弃置「冲车」`);
  expect(both[1]).toMatch(
    new RegExp(
      `第 1 回合.*${actor}.*过河拆桥.*${first}用识破诡计.*${actor}用识破诡计.*恢复生效.*${first} 无牌可弃`,
    ),
  );
  const viewport = history().closest<HTMLElement>('[data-slot="scroll-area-viewport"]')!;
  viewport.scrollTop = 39;
  await inspectSeat(game, 1);
  expect(rows()).toEqual([both[0]]);
  await inspectSeat(game, 2);
  expect(rows()).toEqual([both[1]]);
  await inspectSeat(game, 3);
  expect(rows()).toHaveLength(0);
  await inspectSeat(game, 0);
  expect(viewport.scrollTop).toBe(39);
  finishTurn(game);
  await act(async () => socket.receive(summary()));
  expect(rows()).toHaveLength(0);
});

it("旁观席查用牌，制衡先公开重复弃牌，换入只在揭晓后列实得张数", async () => {
  const game = playingAuthority(7, ["甲", "乙", "丙", "丁"]);
  armPhase(game, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
  game.gainSkill(0, "zhiheng");
  giveJinnang(game, 0, ["冲车", "军情密探", "冲车"]);
  setJinnangPiles(game, ["布防", "急行令"], []);
  const { deliver, clock, socket, summary } = await mountSettlement(game);
  await click(TESTIDS.topbarOverview);
  await inspectSeat(game, 0);
  await click(TESTIDS.warlordTab("cards"));
  const history = () => control(TESTIDS.seatCardHistory).querySelector("article")?.textContent;
  const skill = { type: "useSkill", skillId: "zhiheng" } as const;
  expect(game.submitCommand(skill)).toBeUndefined();
  await deliver(game.gameEvents);
  expect(history()).toBeUndefined();
  const cards = [2, 0].map((handIndex) => ({ handIndex, cardId: "冲车" }));
  expect(game.submitCommand({ ...skill, cards })).toBeUndefined();
  await deliver(game.gameEvents);
  const summaryHand = () => control(TESTIDS.warlordsOverview).querySelector("dl")!.textContent;
  expect(history()).toContain("弃置冲车 ×2");
  expect(summaryHand()).toContain("锦囊【1张】");
  expect(history()).not.toMatch(/换入|摸|布防|急行令|军情密探/);
  await clock.advance(PUBLIC_CARDS.enterMs);
  expect(summaryHand()).toContain("锦囊【3张】");
  expect(history()).toMatch(/制衡.*弃置冲车 ×2.*换入 2 张/);
  expect(history()).not.toMatch(/布防|急行令|军情密探/);
  await click(TESTIDS.warlordTab("cash"));
  expect(control(TESTIDS.cashLedger).textContent).not.toContain("制衡");
  await act(async () => socket.receive(summary()));
  await click(TESTIDS.warlordTab("cards"));
  expect(history()).toMatch(/制衡.*弃置冲车 ×2.*换入 2 张/);
  await inspectSeat(game, 1);
  expect(history()).toBeUndefined();
});

it("同回合两次窃玉偷香合批，旁观席看完反识破才看到第一件转手", async () => {
  const game = playingAuthority(7, ["甲", "乙", "丙", "丁"]);
  armPhase(game, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
  giveJinnang(game, 0, ["窃玉偷香", "识破诡计", "窃玉偷香", "急行令"]);
  giveJinnang(game, 2, ["识破诡计"]);
  giveJinnang(game, 3, []);
  const [first, second] = takeTreasures(game, "传国玉玺", "胡饼");
  giveTreasure(game, 0, []);
  giveTreasure(game, 2, [first]);
  giveTreasure(game, 3, [second]);
  const { deliver, clock } = await mountSettlement(game);
  await click(TESTIDS.topbarOverview);
  await inspectSeat(game, 2);
  await click(TESTIDS.warlordTab("treasure"));
  const counts = () =>
    [0, 2, 3].map((seat) => control(TESTIDS.seatAttr(seat, "treasure")).textContent);
  const victim = () => control(TESTIDS.warlordsOverview).textContent;
  const play = { type: "useJinnang", cardId: "窃玉偷香", handIndex: 0 } as const;
  const counter = { type: "respondReaction", use: true, cardId: "识破诡计", handIndex: 0 } as const;
  const events = [
    play,
    { ...play, targets: [2] },
    { ...counter, seat: 2 },
    { ...counter, seat: 0 },
    play,
    { ...play, targets: [3] },
  ].flatMap((command) => {
    expect(game.submitCommand(command)).toBeUndefined();
    return [...game.gameEvents];
  });
  await deliver(events);
  expect(counts()).toEqual(["0", "1", "1"]);
  expect(victim()).toContain(first.name);
  await clock.advance(PUBLIC_CARDS.enterMs);
  await clock.advance(PUBLIC_CARDS.enterMs);
  expect(counts()).toEqual(["0", "1", "1"]);
  await clock.advance(PUBLIC_CARDS.enterMs);
  expect(counts()).toEqual(["1", "0", "1"]);
  expect(victim()).not.toContain(first.name);
  await clock.advance(PUBLIC_CARDS.readMs);
  expect(counts()).toEqual(["2", "0", "0"]);
});

it("查用牌时识破紧接拦检，先应答，返回只见原计落空且未弃牌", async () => {
  const game = playingAuthority(7, ["甲", "乙", "丙"]);
  armPhase(game, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
  const [start, checkpoint] = unownedRoute(game, 3);
  placePlayer(game, 0, start.index);
  grantProperty(game, 1, checkpoint.propertyId, 1);
  pinDice(game, "march", [2]);
  giveJinnang(game, 0, ["过河拆桥"]);
  giveJinnang(game, 1, ["半路杀出"]);
  giveJinnang(game, 2, ["识破诡计", "军情密探"]);
  const { deliver, socket, sounds } = await mountSettlement(game);
  await click(TESTIDS.pileTreasures);
  await click(TESTIDS.topbarOverview);
  await inspectSeat(game, 2);
  await click(TESTIDS.warlordTab("cards"));
  const history = control(TESTIDS.seatCardHistory);
  const play = { type: "useJinnang", cardId: "过河拆桥" } as const;
  expect(game.submitCommand(play)).toBeUndefined();
  expect(game.submitCommand({ ...play, targets: [2] })).toBeUndefined();
  const original = [...game.gameEvents];
  expect(
    game.submitCommand({
      type: "respondReaction",
      seat: 2,
      use: true,
      cardId: "识破诡计",
      handIndex: 0,
    }),
  ).toBeUndefined();
  await deliver(original.concat(game.gameEvents));
  expect(history.textContent).not.toMatch(/落空|未弃置/);
  expect(game.submitCommand({ type: "rollAndMove" })).toBeUndefined();
  await act(async () =>
    socket.receive({ ...seatEventBatch(game, 1), ...reactionFrame(game, 1, 6000) }),
  );
  await click(TESTIDS.reactionEntry);
  expect(history.closest("[hidden]")).not.toBeNull();
  expect(control(TESTIDS.reactionTimer).textContent).toBe("6");
  await click(TESTIDS.reactionDecline);
  const { cmd, submissionId } = socket.sent.at(-1)!.submission;
  if (cmd.type !== "respondReaction") throw new Error("未提交拦检答复");
  expect(game.submitCommand(cmd)).toBeUndefined();
  await act(async () => {
    socket.receive(seatEventBatch(game, 1));
    socket.receive({ type: "submissionResult", outcome: "accepted", submissionId });
  });
  expect(history.closest("[hidden]")).toBeNull();
  expect(history.textContent).toMatch(/识破诡计.*落空.*未弃置锦囊/);
  expect(history.textContent).not.toMatch(/无牌可弃|军情密探/);
  const played = sounds.filter((sound) => sound === "jinnangCountered");
  await inspectSeat(game, 0);
  expect(control(TESTIDS.seatCardHistory).textContent).toContain("未弃置锦囊");
  expect(sounds.filter((sound) => sound === "jinnangCountered")).toEqual(played);
});

it("八席末席购得汉中，购地、开疆拓土和轮末实收依序入账，归座后仍按各城当时等级查账", async () => {
  device().prefersReducedMotion = "reduce";
  const game = playingAuthority(7, eightSeats);
  const buyer = 7;
  const county = grantIncomeCity(game, buyer, "县", 2);
  const city = game.board.tiles.find((tile) => tile.name === "汉中")!;
  armPhase(game, { activeIndex: buyer, turnPhase: "Roll", round: 8, turnNumber: 64 });
  armFirstTrend(game, "开疆拓土");
  setCash(game, buyer, 2300);
  placePlayer(game, buyer, city.index - 1);
  pinDice(game, "march", [1]);
  expect(game.submitCommand({ type: "rollAndMove" })).toBeUndefined();
  const { deliver, socket, summary } = await mountSettlement(game);
  await click(TESTIDS.pileTreasures);
  expect(game.submitCommand({ type: "buyProperty" })).toBeUndefined();
  await deliver(game.gameEvents);
  expect(control(TESTIDS.seatCash(buyer)).textContent).toBe("765");
  const owner = game.players[buyer].guohao;
  const rail = control(TESTIDS.seatRail);
  Object.defineProperties(rail, { clientHeight: { value: 120 }, scrollHeight: { value: 320 } });
  act(() => {
    rail.scrollTop = 0;
    rail.dispatchEvent(new Event("scroll"));
  });
  const edge = control(TESTIDS.seatEdgeReceipt(buyer));
  expect(edge.hasAttribute("data-cash-shift")).toBe(false);
  expect(edge.textContent).toContain(`${owner}−2300+500`);
  expect(edge.querySelector("[data-principal]")?.getAttribute("data-principal")).toBe("−2300");
  expect(control(TESTIDS.worldTrend).textContent).toContain(`${owner}汉中 +500 两`);
  act(() =>
    container
      .querySelector(TESTIDS.city(city.index))!
      .dispatchEvent(new MouseEvent("click", { bubbles: true })),
  );
  const detail = control(SCROLL_TESTIDS.tileDetailScroll).textContent;
  expect(detail).toContain(`购地 · ${owner} −2300 两`);
  expect(detail).toContain(`开疆拓土 · ${owner} +500 两`);
  expect(detail).toContain(`${owner} · 1 级守城收益+115 两`);
  expect(detail).not.toContain("+150 两");
  await click(SCROLL_TESTIDS.scrollClose);
  await click(TESTIDS.topbarOverview);
  const ledger = await readSeatCash(game, buyer);
  expect(ledger.textContent).toMatch(
    /购地 · 汉中−2300 两.*开疆拓土 · 汉中\+500 两.*守城收益\+265 两/,
  );
  await act(async () =>
    Array.from(ledger.querySelectorAll("button"))
      .find((b) => b.textContent.includes("守城收益"))!
      .click(),
  );
  const income = () =>
    Array.from(
      control(TESTIDS.cashAction).querySelectorAll('[aria-label="逐城收益"] li'),
      (item) => item.textContent,
    );
  const paid = [`${owner} · ${county.name} 2 级 +150 两`, `${owner} · 汉中 1 级 +115 两`];
  expect(income()).toEqual(paid);
  grantProperty(game, buyer, city.propertyId, 3);
  await act(async () => socket.receive(summary()));
  expect(income()).toEqual(paid);
  expect([...ledger.textContent.matchAll(/开疆拓土/g)]).toHaveLength(1);
});

it("接城者和最后一击不同，开疆拓土随接城者的实收揭晓", async () => {
  const game = playingAuthority(7, ["甲", "乙", "丙", "丁"]);
  const city = grantIncomeCity(game, 2, "郡");
  setDefense(game, 2, city.propertyId, 5);
  armPhase(game, { turnPhase: "AwaitingJinnang", activeIndex: 1, round: 8 });
  armFirstTrend(game, "开疆拓土");
  for (const seat of game.players.keys()) giveJinnang(game, seat, seat < 2 ? ["投石"] : []);
  const throwRock = () => {
    const card = { type: "useJinnang", cardId: "投石" } as const;
    expect(game.submitCommand(card)).toBeUndefined();
    expect(game.submitCommand({ ...card, targets: [city.index] })).toBeUndefined();
  };
  throwRock();
  armPhase(game, { turnPhase: "AwaitingJinnang", activeIndex: 0 });
  const { deliver, socket, summary } = await mountSettlement(game);
  await click(TESTIDS.pileTreasures);
  throwRock();
  await deliver(game.gameEvents);
  const status = () => control(TESTIDS.worldTrend).getAttribute("aria-label");
  expect(status()).not.toContain("本席已领");
  await act(async () => controller.alignStrikes("input"));
  const receipt = () => control(TESTIDS.worldTrend).textContent;
  expect(receipt()).toContain(`${game.players[1].guohao}${city.name} +500 两`);
  expect(status()).toContain("本席已领 500 两");
  await act(async () => socket.receive(summary()));
  expect([...receipt().matchAll(/\+500 两/g)]).toHaveLength(1);
});

it.each(["玩家详情", "战报", "收支"])(
  "行军中已打开的%s随实际离城逐笔揭晓车水马龙",
  async (page) => {
    const game = playingAuthority(7, ["甲", "乙", "丙", "丁"]);
    armPhase(game, { activeIndex: 3, turnPhase: "Roll" });
    const [start, first, , last] = unownedRoute(game, 5);
    placePlayer(game, 3, start.index);
    for (const city of [first, last]) grantProperty(game, 2, city.propertyId, 1);
    giveJinnang(game, 2, []);
    game.gainSkill(2, "shengougolei");
    pinDice(game, "march", [4]);
    const { deliver, socket, summary, clock } = await mountSettlement(game);
    if (page !== "战报") {
      await click(TESTIDS.topbarOverview);
      if (page === "收支") await readSeatCash(game, 2);
    } else {
      await click(TESTIDS.settingsButton);
      await click(TESTIDS.settingsWarReport);
    }
    expect(game.submitCommand({ type: "rollAndMove" })).toBeUndefined();
    await deliver(game.gameEvents);
    await act(async () => socket.receive(summary()));
    const read = (balance: string, count: number) => {
      if (page === "玩家详情") expect(control(TESTIDS.warlordsCash(2)).textContent).toBe(balance);
      else if (page === "收支") {
        const rows = control(TESTIDS.cashLedger).textContent;
        expect([...rows.matchAll(/车水马龙/g)]).toHaveLength(count);
        expect(rows.includes(first.name)).toBe(count >= 1);
        expect(rows.includes(last.name)).toBe(count === 2);
      } else {
        const report = control(TESTIDS.logDrawer).textContent;
        expect([...report.matchAll(/因【车水马龙】获得/g)]).toHaveLength(count);
        expect([...report.matchAll(/触发【车水马龙】/g)]).toHaveLength(count);
      }
    };
    read("3500", 0);
    await act(nextFrame);
    await clock.frames(2 * MARCH.maxSegMs);
    read("3530", 1);
    await clock.frames(2 * MARCH.maxSegMs);
    read("3560", 2);
  },
);

async function mountTreasureSale(
  seller: number,
  {
    otherRecipient,
    withBroadcast = false,
  }: { otherRecipient?: number; withBroadcast?: boolean } = {},
) {
  const game = playingAuthority(7, ["甲", "乙", "丙", "丁"]);
  const buyer = 3;
  const city = grantIncomeCity(game, seller, "郡", 3);
  const [treasure] = takeTreasures(game, "胡饼");
  giveTreasure(game, seller, [treasure]);
  game.gainSkill(buyer, "delongwangshu");
  game.gainSkill(seller, "yuli");
  if (otherRecipient !== undefined) game.gainSkill(otherRecipient, "yuli");
  for (const seat of [seller, buyer]) setCash(game, seat, 3500);
  armPhase(game, { activeIndex: buyer, turnPhase: "Roll" });
  placePlayer(game, buyer, (city.index + game.board.count - 1) % game.board.count);
  pinDice(game, "march", [1]);
  expect(game.submitCommand({ type: "rollAndMove" })).toBeUndefined();
  const session = await mountSettlement(game, { withBroadcast });
  const sell = async () => {
    expect(
      game.submitCommand({
        type: "resolveTreasureOwner",
        action: { type: "premium", treasureId: treasure.id },
      }),
    ).toBeUndefined();
    await session.deliver(game.gameEvents);
    await act(async () => session.socket.receive(session.summary()));
  };
  const balances = () => [seller, buyer].map((seat) => control(TESTIDS.seatCash(seat)).textContent);
  const arrive = async () => {
    const coin = control(TESTIDS.cashFly(seller));
    await act(async () => coin.dispatchEvent(new Event("animationend", { bubbles: true })));
  };
  return { ...session, game, buyer, seller, city, sell, balances, arrive };
}

it("八席减动清偿时首末席在屏外，变卖与货款相抵仍分列原额与交易两项技能", async () => {
  device().prefersReducedMotion = "reduce";
  const game = playingAuthority(7, eightSeats);
  const city = grantIncomeCity(game, 7, "郡");
  const [bread, hat] = takeTreasures(game, "胡饼", "草帽");
  giveTreasure(game, 7, [bread]);
  giveTreasure(game, 0, [hat]);
  game.gainSkill(0, "delongwangshu");
  game.gainSkill(7, "yuli");
  setCash(game, 0, 40);
  armPhase(game, { activeIndex: 0, turnPhase: "Roll" });
  placePlayer(game, 0, (city.index + game.board.count - 1) % game.board.count);
  pinDice(game, "march", [1]);
  expect(game.submitCommand({ type: "rollAndMove" })).toBeUndefined();
  const { deliver } = await mountSettlement(game);
  await click(TESTIDS.pileTreasures);
  const buyer = control(TESTIDS.seat(0));
  const seller = control(TESTIDS.seat(7));
  const rail = control(TESTIDS.seatRail);
  Object.defineProperties(rail, { clientHeight: { value: 120 }, scrollHeight: { value: 320 } });
  act(() => {
    rail.scrollTop = 80;
    rail.dispatchEvent(new Event("scroll"));
  });
  const signs = () =>
    Array.from(
      rail.parentElement!.querySelectorAll<HTMLElement>("[data-seat-edge]"),
      ({ dataset, textContent }) => [dataset.seatEdge, dataset.role, textContent],
    );
  expect(signs()).toEqual([
    ["above", "turn", game.players[0].guohao],
    ["below", "trade", game.players[7].guohao],
  ]);
  expect(
    game.submitCommand({
      type: "resolveTreasureOwner",
      action: { type: "fair", treasureId: bread.id },
    }),
  ).toBeUndefined();
  await deliver(game.gameEvents);
  const transfer = () => control(TESTIDS.treasureTransfer);
  expect(transfer().getAttribute("aria-label")).toMatch(/胡饼托管.*待付.*100 两.*40 两.*60 两/);
  expect(signs()).toEqual([["above", "debt", game.players[0].guohao]]);
  expect(rail.scrollTop).toBe(80);
  expect(transfer().getAttribute("aria-description")).toContain(game.players[0].guohao);
  expect(controller.seatView.bankruptcy).toBeNull();
  expect(buyer.textContent + seller.textContent).not.toMatch(/招财进宝|渔翁得利/);
  expect(
    game.submitCommand({
      type: "confirmBankruptcySettle",
      assets: [{ kind: "treasure", id: hat.id }],
    }),
  ).toBeUndefined();
  await deliver(game.gameEvents);
  expect(control(TESTIDS.seatCash(0)).textContent).toBe("115");
  expect(signs()).toEqual([]);
  // 真正换席才带入第二席，两笔交割款仍分处屏外。
  expect(rail.scrollTop).toBe(40);
  expect(control(TESTIDS.seatEdgeReceipt(0)).textContent).toContain("−100");
  expect(control(TESTIDS.seatEdgeReceipt(7)).textContent).toContain("+100");
  expect(transfer().getAttribute("aria-description")).toContain("变卖后付清");
  expect(transfer().getAttribute("aria-label")).toContain(
    `${game.players[7].guohao}交付胡饼给${game.players[0].guohao}`,
  );
  expect(useFxStore.getState().bankruptcyExit).toBeNull();
  expect(buyer.querySelector(".game-cash-float")?.textContent).toBe("−100 两");
  expect(seller.querySelector(".game-cash-float")?.textContent).toBe("+100 两");
  expect(buyer.textContent).toContain("胡饼+75");
  expect(seller.textContent).toContain("渔翁得利+15");
  expect(transfer().textContent).toContain(`${game.players[7].guohao}渔翁得利 +15 两`);
  expect(buyer.querySelector(".game-cash-float")?.getAttribute("aria-label")).toBe(
    `${game.players[0].guohao}向${game.players[7].guohao}买入胡饼，实付 100 两`,
  );
});

it("同笔实付触发多席渔翁得利，各自抵达才显示技能实收，最后一笔后留足核账时间", async () => {
  const { game, city, sell, arrive, sounds, clock, socket, summary } = await mountTreasureSale(1, {
    otherRecipient: 2,
    withBroadcast: true,
  });
  const bystander = game.players[2].guohao;
  const seller = game.players[1].guohao;
  const reading = () => control(TESTIDS.treasureTransfer).getAttribute("aria-label");
  const receipt = () => control(TESTIDS.treasureTransfer).textContent;
  await click(TESTIDS.pileTreasures);
  await sell();
  await arrive();
  expect(reading()).not.toContain("渔翁得利");
  expect(receipt()).not.toContain("渔翁得利");
  expect(control(TESTIDS.seatCash(2)).textContent).toBe("3500");
  const origins = useFxStore
    .getState()
    .cashFlies.map(({ from }) => (from.nearSeat ? null : from.tileIndex));
  expect(origins).toEqual([city.index, city.index]);
  const coin = control(TESTIDS.cashFly(2));
  setCatchupScale(LAG.scaleMax);
  try {
    await act(async () => coin.dispatchEvent(new Event("animationend", { bubbles: true })));
    expect(control(TESTIDS.seat(2)).textContent).toContain("渔翁得利+15");
    await clock.advance(CITY_STRIKE.feedbackMs);
    expect(control(TESTIDS.seat(2)).textContent).not.toContain("+15");
  } finally {
    setCatchupScale(1);
  }
  expect(reading()).toContain(`${bystander}渔翁得利 +15 两`);
  expect(receipt()).toContain(`${bystander}渔翁得利 +15 两`);
  expect(reading()).not.toContain(`${seller}渔翁得利`);
  expect(control(TESTIDS.seatCash(2)).textContent).toBe("3515");
  await clock.advance(1500);
  expect(reading()).toContain(`${bystander}渔翁得利 +15 两`);
  await arrive();
  expect(reading()).toContain(`${seller}渔翁得利 +15 两`);
  expect(receipt()).toContain(`${seller}、${bystander}渔翁得利 各+15 两`);
  expect(sounds.filter((sound) => sound === "coin")).toHaveLength(1);
  await clock.advance(1000);
  await click(TESTIDS.pileBroadcast);
  await act(async () => socket.receive(summary()));
  await clock.advance(499);
  expect(reading()).toContain(`${seller}渔翁得利 +15 两`);
  await clock.advance(1);
  expect(container.querySelector(`[data-testid="${TESTIDS.treasureTransfer}"]`)).toBeNull();
  expect(container.textContent).toContain("珍宝成交");
});

it.each(["停留", "关闭"])(
  "旁观席读完售价后%s战报，渔翁得利到账才揭晓技能收入和触发",
  async (mode) => {
    using back = androidBack();
    const { sell, balances, arrive } = await mountTreasureSale(2);
    await click(TESTIDS.settingsButton);
    await click(TESTIDS.settingsWarReport);
    const report = () => control(TESTIDS.logDrawer).textContent;
    await sell();
    await arrive();
    expect(balances()).toEqual(["4200", "2875"]);
    expect(report()).toContain("售价 700");
    expect(report()).toContain("触发【招财进宝】");
    expect(report()).not.toMatch(/(因|触发)【渔翁得利】/);
    if (mode === "关闭") back.press();
    const unread = () => document.querySelector(`[data-testid="${TESTIDS.settingsUnreadDot}"]`);
    expect(unread()).toBeNull();
    await arrive();
    expect(balances()).toEqual(["4215", "2875"]);
    if (mode === "关闭") {
      expect(unread()).not.toBeNull();
      await click(TESTIDS.settingsWarReport);
    }
    expect(unread()).toBeNull();
    expect(report()).toContain("因【渔翁得利】获得 15 两");
    expect(report()).toContain("触发【渔翁得利】");
  },
);

it("旁观席在卖家渔翁得利途中展开成交，本笔技能随余额一起揭晓，旧铜钱不补响", async () => {
  const { sell, balances, arrive, sounds, clock } = await mountTreasureSale(2, {
    withBroadcast: true,
  });
  await click(TESTIDS.pileBroadcast);
  await sell();
  await arrive();
  expect(balances()).toEqual(["4200", "2875"]);
  const history = container.querySelector('[aria-label="最近回合播报"]')!;
  const row = [...history.querySelectorAll<HTMLButtonElement>("button[aria-expanded]")].find(
    (button) => button.textContent.includes("珍宝成交"),
  )!;
  const stale = useFxStore.getState().cashFlies[0].onArrival!;
  await act(async () => row.click());
  const detail = document.getElementById(row.getAttribute("aria-controls")!)!;
  expect(detail.textContent).toContain("渔翁得利");
  expect(balances()).toEqual(["4215", "2875"]);
  expect(control(TESTIDS.seat(2)).textContent).toContain("渔翁得利+15");
  expect(useFxStore.getState().cashFlies).toHaveLength(0);
  const before = sounds.slice();
  await act(async () => stale());
  expect(sounds).toEqual(before);
  await clock.advance(Motion.dur.fast);
  expect(balances()).toEqual(["4560", "2875"]);
  expect(sounds.filter((s) => s === "cashTransfer")).toHaveLength(1);
});

it("买宝、招财进宝、渔翁得利与守城收益逐笔归账，换席、归座、补页后仍可从成交回查原城", async () => {
  using back = androidBack();
  const { game, buyer, seller, city, sell, balances, arrive, socket, summary, clock, sounds } =
    await mountTreasureSale(1);
  await click(TESTIDS.pileTreasures);
  await click(TESTIDS.topbarOverview);
  const ledger = await readSeatCash(game, seller);
  const trade = () => control(TESTIDS.treasureTransfer).getAttribute("aria-label");
  await sell();
  expect(balances()).toEqual(["3500", "3500"]);
  expect(ledger.textContent).not.toContain("胡饼");
  await arrive();
  expect(balances()).toEqual(["4200", "2875"]);
  expect(ledger.textContent).toContain("+700 两");
  expect(trade()).toContain(`${game.players[buyer].guohao}招财进宝 +75 两`);
  expect(trade()).not.toContain("渔翁得利");
  expect(ledger.textContent).not.toContain("渔翁得利");
  expect(ledger.textContent).not.toContain("+345 两");
  await arrive();
  expect(balances()).toEqual(["4215", "2875"]);
  expect(ledger.textContent).toContain("渔翁得利");
  expect(trade()).toContain(`${game.players[seller].guohao}渔翁得利 +15 两`);
  // 即使卖家印已在左翼屏外，成交原位仍同时列出货款和实付触发的技能。
  const visible = control(TESTIDS.treasureTransfer).textContent;
  expect(visible.match(/\+700 两/g)).toHaveLength(1);
  expect(visible).toContain(`${game.players[seller].guohao}渔翁得利 +15 两`);
  expect(control(TESTIDS.seatSelf).querySelector(".game-cash-float")?.textContent).toBe("+700 两");
  expect(ledger.textContent).not.toContain("+345 两");
  await clock.advance(Motion.dur.fast);
  expect(balances()).toEqual(["4560", "2875"]);
  expect(ledger.textContent).toMatch(/\+700 两.*渔翁得利.*\+15 两.*\+345 两/);
  const other = await readSeatCash(game, buyer);
  expect(other.textContent).toMatch(/招财进宝.*\+75 两/);
  expect(other.textContent).toContain("−700 两");
  expect(other.textContent).not.toContain("+345 两");
  act(() => socket.disconnect());
  for (let step = 0; step < 6; step++) {
    if (game.pendingRoundSkillDraft) answerRoundSkillDraft(game);
    game.endTurn();
  }
  await click(TESTIDS.connectionRetry);
  await act(async () => {
    sockets[1].open();
    sockets[1].receive(summary());
    sockets[1].receive(summary());
  });
  const restored = await readSeatCash(game, seller);
  expectNoBroadcast();
  const button = (word: string) =>
    Array.from(restored.querySelectorAll("button")).find((b) => b.textContent.includes(word))!;
  expect(game.turnNumber).toBeGreaterThan(5);
  expect([...restored.textContent.matchAll(/\+700 两/g)]).toHaveLength(1);
  const original = button("胡饼");
  const viewport = restored.closest<HTMLElement>('[data-slot="scroll-area-viewport"]')!;
  viewport.scrollTop = 33;
  await act(async () => original.click());
  const action = control(TESTIDS.cashAction);
  expect(action.textContent).toContain(game.players[buyer].guohao);
  expect(action.textContent).toContain(game.players[seller].guohao);
  await act(async () =>
    action.querySelector<HTMLButtonElement>('[aria-haspopup="dialog"]')!.click(),
  );
  expect(control(SCROLL_TESTIDS.tileDetailScroll).textContent).toContain(city.name);
  expect(document.activeElement === control(SCROLL_TESTIDS.scrollTitle)).toBe(true);
  expect(control(SCROLL_TESTIDS.scrollClose).textContent).toContain("返回收支明细");
  back.press();
  expect(control(TESTIDS.cashAction)).toBe(action);
  back.press();
  expect(button("胡饼")).toBe(original);
  expect(viewport.scrollTop).toBe(33);
  expect(sounds.filter((sound) => sound === "cashTransfer")).toHaveLength(1);
});

it("归座后逐笔回看城损奖励，仍可核对当时受击的城主与原计", async () => {
  const game = burnedCities();
  await mountSettlement(game);
  await click(TESTIDS.topbarOverview);
  const ledger = await readSeatCash(game, 2);
  const attacks = Array.from(ledger.querySelectorAll("button")).filter((row) =>
    row.textContent.includes("+15 两"),
  );
  expect(attacks).toHaveLength(3);
  await act(async () => attacks.find((row) => row.textContent.includes("幽州"))!.click());
  const detail = control(TESTIDS.cashAction);
  expect(detail.textContent).toContain("火烧连营");
  expect(detail.textContent).toContain(`${game.players[0].guohao}守城`);
  expect(detail.textContent).toContain("防御 37 → 34");
});

it.each(["常规", "减动", "减动处变", "接选"])(
  "横征按席揭晓征款，渔翁得利与实扣相抵仍分列来源和实收（%s）",
  async (mode) => {
    if (mode.startsWith("减动")) device().prefersReducedMotion = "reduce";
    const game = playingAuthority(7, ["甲", "乙", "丙", "丁"]);
    for (const seat of game.players.keys()) giveJinnang(game, seat, seat === 0 ? ["横征暴敛"] : []);
    for (const seat of [0, 1]) game.gainSkill(seat, "yuli");
    if (mode === "减动处变") game.gainSkill(2, "chubianbujing");
    setCash(game, 1, 15);
    setCash(game, 2, 7);
    setCash(game, 3, 0);
    armPhase(game, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
    const { clock, deliver } = await mountSettlement(game);
    const rail = () =>
      [0, 1, 2, 3].map((seat) => control(seat === 1 ? TESTIDS.seatSelf : TESTIDS.seat(seat)));
    const deltas = () => rail().map((cell) => cell.querySelector(".game-cash-float")?.textContent);
    expect(game.submitCommand({ type: "useJinnang", cardId: "横征暴敛" })).toBeUndefined();
    await deliver(game.gameEvents);
    if (!mode.startsWith("减动")) {
      await clock.advance(cardImpactMs(false));
      expect(deltas()).toEqual([undefined, undefined, undefined, undefined]);
      const coins = [0, 1].map((seat) => control(TESTIDS.cashFly(seat)));
      if (mode === "接选") {
        await act(async () => controller.alignStrikes("input"));
        expect(useFxStore.getState().cashFlies).toHaveLength(0);
      }
      for (const coin of coins)
        await act(async () => coin.dispatchEvent(new Event("animationend", { bubbles: true })));
    }
    expect(deltas()).toEqual(
      mode === "减动处变"
        ? ["+35 两", "−15 两", "−20 两", "0 两"]
        : ["+22 两", "−15 两", "−7 两", "0 两"],
    );
    for (const seat of [0, 1]) expect(rail()[seat].textContent).toContain("渔翁得利+15");
    await clock.advance(CITY_STRIKE.feedbackMs / 2);
    expect(rail()[1].textContent).toContain(
      `${game.players[2].guohao}−${mode === "减动处变" ? 20 : 7}`,
    );
    expect([0, 1, 2, 3].map((seat) => Number(control(TESTIDS.seatCash(seat)).textContent))).toEqual(
      game.players.map((player) => player.cash),
    );
    if (mode === "接选") {
      await clock.advance(CITY_STRIKE.feedbackMs / 2);
      // 出牌席还要列出第二个付款人，另一持有人只领一笔。
      expect(useFxStore.getState().seatSkills.has(1)).toBe(false);
      await clock.advance(CITY_STRIKE.feedbackMs);
      expect(useFxStore.getState().seatSkills.size).toBe(0);
    }
    if (mode === "常规") {
      await click(TESTIDS.topbarOverview);
      const ledger = await readSeatCash(game, 0);
      const levy = Array.from(ledger.querySelectorAll("button")).find((row) =>
        row.textContent.includes("+22 两"),
      )!;
      await act(async () => levy.click());
      const detail = control(TESTIDS.cashAction).textContent;
      expect(detail).toContain(`${game.players[3].guohao} 未扣款`);
      expect(detail).not.toContain("+15 两");
    }
  },
);

async function openYuliEntry(ledger: HTMLElement) {
  const gain = Array.from(ledger.querySelectorAll("button")).find((b) =>
    b.textContent.includes("渔翁得利"),
  )!;
  await act(async () => gain.click());
  return control(TESTIDS.cashAction);
}

it("旁观席归座后，从渔翁得利回查公道买卖的来访城、交易双方和实付", async () => {
  const game = playingAuthority(7, ["甲", "乙", "丙", "丁"]);
  const city = grantIncomeCity(game, 2, "郡");
  const [treasure] = takeTreasures(game, "胡饼");
  giveTreasure(game, 2, [treasure]);
  game.gainSkill(1, "yuli");
  armPhase(game, { activeIndex: 0, turnPhase: "Roll" });
  placePlayer(game, 0, (city.index + game.board.count - 1) % game.board.count);
  pinDice(game, "march", [1]);
  expect(game.submitCommand({ type: "rollAndMove" })).toBeUndefined();
  expect(
    game.submitCommand({
      type: "resolveTreasureOwner",
      action: { type: "fair", treasureId: treasure.id },
    }),
  ).toBeUndefined();
  await mountSettlement(game);
  await click(TESTIDS.topbarOverview);
  const detail = await openYuliEntry(await readSeatCash(game, 1));
  expect(detail.textContent).toContain(`${game.players[0].guohao} −100 两`);
  expect(detail.textContent).toContain(`${game.players[2].guohao} +100 两`);
  expect(detail.querySelector('[aria-haspopup="dialog"]')?.textContent).toContain(city.name);
});

it.each(["行情直付", "银行清偿"])("渔翁得利按%s回查实际付款席和金额", async (mode) => {
  const game = playingAuthority(7, ["甲", "乙", "丙", "丁"]);
  game.gainSkill(1, "yuli");
  armPhase(game, { activeIndex: 0 });
  game.dice.setRngState(1); // 行情下跌 100 两。
  if (mode === "银行清偿") {
    const city = grantIncomeCity(game, 0, "县");
    setCash(game, 0, 40);
    expect(game.settleMarketSwing()).toBe("liquidating");
    expect(
      game.submitCommand({
        type: "confirmBankruptcySettle",
        assets: [{ kind: "property", id: city.propertyId }],
      }),
    ).toBeUndefined();
  } else expect(game.settleMarketSwing()).toBe("settled");
  await mountSettlement(game);
  await click(TESTIDS.topbarOverview);
  const detail = await openYuliEntry(await readSeatCash(game, 1));
  const payer = game.players[0].guohao;
  expect(detail.textContent).toContain(
    mode === "银行清偿" ? `${payer} · 清偿 100 两` : `${payer} −100 两 · 商市行情`,
  );
  expect(detail.querySelector('[aria-haspopup="dialog"]')).toBeNull();
});

it("横征与两笔渔翁得利分别回查出牌，购地费用只记给买家一次", async () => {
  const game = playingAuthority(7, ["甲", "乙", "丙", "丁"]);
  for (const seat of game.players.keys()) giveJinnang(game, seat, seat === 0 ? ["横征暴敛"] : []);
  game.gainSkill(1, "yuli");
  armPhase(game, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
  const [start, city] = unownedRouteTo(game, 2, "县");
  placePlayer(game, 0, start.index);
  pinDice(game, "march", [1]);
  expect(game.submitCommand({ type: "useJinnang", cardId: "横征暴敛" })).toBeUndefined();
  expect(game.submitCommand({ type: "rollAndMove" })).toBeUndefined();
  expect(game.submitCommand({ type: "buyProperty" })).toBeUndefined();
  await mountSettlement(game);
  await click(TESTIDS.topbarOverview);
  const buyer = await readSeatCash(game, 0);
  expect(buyer.textContent).toMatch(/横征暴敛.*\+60 两.*购地.*−1500 两/);
  expect(buyer.textContent).toContain(city.name);
  expect(buyer.textContent).toMatch(/开局.*建都.*−1500 两/);
  const recipient = await readSeatCash(game, 1);
  expect(recipient.textContent).toMatch(/横征暴敛.*−20 两.*渔翁得利.*\+15 两.*渔翁得利.*\+15 两/);
  const detail = await openYuliEntry(recipient);
  expect(detail.textContent).toContain("横征暴敛");
  expect(detail.textContent).toContain(game.players[2].guohao);
  expect(detail.querySelector('[aria-haspopup="dialog"]')).toBeNull();
});

it("同批触发六六大顺并购地，揭晓骰面后才把奖励计入购地余银", async () => {
  const game = playingAuthority(1, ["甲", "乙"]);
  const [start] = unownedRouteTo(game, 7, "县");
  armPhase(game, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
  setCash(game, 0, 3500);
  placePlayer(game, 0, start.index);
  giveJinnang(game, 0, ["挟天子以令诸侯"]);
  giveJinnang(game, 1, []);
  game.gainSkill(0, "zhijin");
  pinDice(game, "march", [6]);
  const { deliver, clock } = await mountSettlement(game);
  await click(TESTIDS.pileTreasures);
  await click(TESTIDS.topbarOverview);
  const ledger = await readSeatCash(game, 0);
  expect(game.submitCommand({ type: "useJinnang", cardId: "挟天子以令诸侯" })).toBeUndefined();
  const events = [...game.gameEvents];
  expect(game.submitCommand({ type: "rollAndMove" })).toBeUndefined();
  events.push(...game.gameEvents);
  expect(game.submitCommand({ type: "buyProperty" })).toBeUndefined();
  await deliver(events.concat(game.gameEvents));
  const shown = () => control(TESTIDS.seatLocate(0)).getAttribute("aria-label");
  expect(shown()).toContain("现金 3500 两");
  expect(ledger.textContent).not.toContain("六六大顺");
  await clock.advance(PUBLIC_CARDS.enterMs + PUBLIC_CARDS.readMs);
  expect(shown()).toContain("现金 3550 两");
  expect(ledger.textContent).toContain("六六大顺");
  expect(ledger.textContent).not.toContain("购地");
  await act(nextFrame);
  await clock.frames(6 * MARCH.maxSegMs);
  expect(shown()).toContain("现金 2050 两");
  expect(ledger.textContent).toMatch(/六六大顺.*\+50 两.*购地.*−1500 两/);
});

it("前笔价款在途时，下一席经过卖家城池不会从交割前余额再扣一次", async () => {
  const game = playingAuthority(7, ["甲", "乙", "丙", "丁"]);
  const [start, passed] = unownedRoute(game, 4);
  grantProperty(game, 0, passed.propertyId, 1);
  giveJinnang(game, 0, []);
  game.gainSkill(0, "shengougolei");
  const [treasure] = takeTreasures(game, "胡饼");
  giveTreasure(game, 0, [treasure]);
  armPhase(game, { activeIndex: 1, turnPhase: "Roll" });
  placePlayer(game, 1, game.players[0].capitalIndex - 1);
  placePlayer(game, 2, start.index);
  pinDice(game, "march", [1, 3]);
  expect(game.submitCommand({ type: "rollAndMove" })).toBeUndefined();
  const { deliver, clock } = await mountSettlement(game);
  await click(TESTIDS.topbarOverview);
  expect(
    game.submitCommand({
      type: "resolveTreasureOwner",
      action: { type: "fair", treasureId: treasure.id },
    }),
  ).toBeUndefined();
  await deliver(game.gameEvents);
  expect(game.submitCommand({ type: "useJinnang", cardId: null })).toBeUndefined();
  const events = [...game.gameEvents];
  expect(game.submitCommand({ type: "rollAndMove" })).toBeUndefined();
  await deliver([...events, ...game.gameEvents]);
  const cash = () => control(TESTIDS.warlordsCash(0)).textContent;
  expect(cash()).toBe("3500");
  await act(async () =>
    control(TESTIDS.cashFly(0)).dispatchEvent(new Event("animationend", { bubbles: true })),
  );
  expect(cash()).toBe("3600");
  await act(nextFrame);
  await clock.frames(3 * MARCH.maxSegMs);
  expect(cash()).toBe("3630");
});

it("跨环到满级己城后下一席也掷六，六六大顺的两笔奖励分别归入各自的行军", async () => {
  const game = playingAuthority(49, ["甲", "乙", "丙", "丁", "戊", "己"]);
  const owner = game.activeIndex;
  const next = (owner + 1) % game.players.length;
  game.gainSkill(owner, "zhijin");
  for (const seat of game.players.keys()) giveJinnang(game, seat, []);
  grantProperty(game, owner, "prop-xianyang", 4);
  placePlayer(game, owner, 19);
  placePlayer(game, next, 5);
  pinDice(game, "march", [6, 6]);
  armPhase(game, { turnPhase: "Roll" });
  const { deliver } = await mountSettlement(game, { withBroadcast: true });
  const events: GameEvent[] = [];
  for (const seat of [owner, next]) {
    expect(game.activeIndex).toBe(seat);
    if (seat === next) {
      expect(game.submitCommand({ type: "useJinnang", cardId: null })).toBeUndefined();
      events.push(...game.gameEvents);
    }
    expect(game.submitCommand({ type: "rollAndMove" })).toBeUndefined();
    events.push(...game.gameEvents);
  }
  setSnapPin(true);
  try {
    await deliver(events);
  } finally {
    setSnapPin(false);
  }
  await click(TESTIDS.pileBroadcast);
  const turn = (n: number) => container.querySelector(`[data-broadcast-turn="${n}"]`)!.textContent;
  expect(turn(1)).toContain("己方城池已满级");
  expect(turn(1).match(/摸/g)).toHaveLength(1); // 只有回合开始时的摸牌。
  expect(turn(1)).toContain("宋掷 6 · 宋六六大顺 +50 两");
  expect(turn(2)).toContain("青掷 6 · 宋六六大顺 +50 两");
});

it.each(["确认领奖", "自动发奖", "轮首选技"])(
  "末席拒售后，旁观席等下一项操作才收起结果（%s）",
  async (mode) => {
    const game = playingAuthority(7, ["甲", "乙", "丙", "丁"]);
    if (mode === "轮首选技") {
      armBankrupt(game, 1);
    } else {
      armPhase(game, { activeIndex: 3, round: 7, turnNumber: 28 });
      armFirstTrend(game, "富甲天下");
      finishTurn(game);
      armPhase(game, { round: 9, turnNumber: 36 });
    }
    armPhase(game, { activeIndex: 3, turnPhase: "Roll" });
    const [start, city] = unownedRoute(game, 2);
    grantProperty(game, 0, city.propertyId, 1);
    placePlayer(game, 3, start.index);
    pinDice(game, "march", [1]);
    if (mode === "自动发奖") {
      setJinnangPiles(game, [], []);
      setTreasureDeck(game, []);
    }
    expect(game.submitCommand({ type: "rollAndMove" })).toBeUndefined();
    const { deliver } = await mountSettlement(game);
    const transfer = () => container.querySelector(`[data-testid="${TESTIDS.treasureTransfer}"]`);
    expect(
      game.submitCommand({ type: "resolveTreasureOwner", action: { type: "skip" } }),
    ).toBeUndefined();
    await deliver(game.gameEvents);
    expect(transfer()?.getAttribute("data-trade")).toBe("refused");
    if (mode === "自动发奖") {
      expect(game.contestPrize?.seat).toBe(0);
      return;
    }
    if (mode === "轮首选技") {
      await deliver(answerRoundSkillDraft(game));
    } else {
      expect(game.turnPhase).toBe("AwaitingContestPrize");
      expect(game.submitCommand({ type: "chooseContestPrize", index: 0 })).toBeUndefined();
      await deliver(game.gameEvents);
    }
    expect(transfer() === null).toBe(true);
  },
);

it("六席跨轮等待选技时上轮末席已收尾，收齐后仅新轮首席标为当前回合", async () => {
  const game = playingAuthority(7, ["甲", "乙", "丙", "丁", "戊", "己"]);
  for (let i = 0; i < 5; i++) game.endTurn();
  const { deliver, socket, summary } = await mountSettlement(game, { withBroadcast: true });
  await click(TESTIDS.pileBroadcast);
  const history = () => container.querySelector('[aria-label="最近回合播报"]')!;
  const currentTurns = () =>
    Array.from(history().querySelectorAll('[data-broadcast-turn][aria-current="step"]'), (turn) =>
      turn.getAttribute("data-broadcast-turn"),
    );
  expect(currentTurns()).toEqual(["6"]);
  beginGameEventBatch(game);
  game.endTurn();
  const { candidates } = await deliverRoundDraft(game, game.gameEvents);
  expect(control(TESTIDS.seatLocate(1)).getAttribute("aria-current")).toBe("true");
  await click(TESTIDS.modalMinimize);
  expect(currentTurns()).toEqual([]);
  expect(history().textContent).toContain("第 1 轮");
  expect(control(TESTIDS.decisionProgress).textContent).toContain("第 2 轮");
  game.submitCommand({ type: "chooseRoundSkill", seat: 1, skillId: candidates[0].id });
  await act(async () => socket.receive(summary()));
  expect(controller.seatView.decisionPoint).toBeNull();
  expect(control(TESTIDS.seatLocate(1)).getAttribute("aria-label")).toContain("已确认技能选择");
  expect(control(TESTIDS.seatRail).querySelector("[data-turn], [aria-current]")).toBeNull();
  expect(container.querySelector(`[data-testid="${TESTIDS.roundSkillConfirm}"]`)).toBeNull();
  await deliver(answerRoundSkillDraft(game));
  expect(currentTurns()).toEqual(["7"]);
});

it("三席末席破产接轮首选技，无效输入不打断退场，首次有效草选立即收起且不补撒币", async () => {
  const authority = playingAuthority(2, ["甲", "乙", "丙"]);
  armPhase(authority, { activeIndex: 0 });
  armDebt(authority, authority.activePlayer.cash + 1000, null);
  const { clock, sounds, socket } = await mountSettlement(authority);
  authority.submitCommand({ type: "declareBankruptcy" });
  const { candidates } = await deliverRoundDraft(authority, authority.gameEvents);
  const skillId = candidates[0].id;
  act(() => {
    controller.dispatchIntent({ type: "selectRoundSkill", skillId }, "已过期的决策点");
  });
  expect(useFxStore.getState().bankruptcyExit?.event.playerId).toBe(authority.players[0].id);
  await click(TESTIDS.skillCard(skillId));
  expect(controller.seatView.roundSkillDraft?.selectedSkillId).toBe(skillId);
  expect(useFxStore.getState().bankruptcyExit === null).toBe(true);
  await click(TESTIDS.roundSkillConfirm);
  expect(socket.sent).toHaveLength(1);
  await clock.advance(CEREMONY.settleMs);
  expect(sounds).not.toContain("coinsBox");
});

it.each([0, 3, 6])("末席行军第 %i 步在右栏首次草选即落位，确认只提交一次", async (steps) => {
  const authority = playingAuthority(13, ["甲", "乙", "丙", "丁"]);
  const seat = 1;
  armPhase(authority, { activeIndex: seat, turnPhase: "Roll" });
  const [start, , own, , , , landing] = unownedRoute(authority, 7, (route) =>
    [route[2], route[6]].every(
      ({ propertyId }) => authority.catalog.get(propertyId)!.tier === "县",
    ),
  );
  placePlayer(authority, seat, start.index);
  grantProperty(authority, seat, own.propertyId, 1);
  setCash(authority, seat, 300);
  pinDice(authority, "march", [6]);
  const { socket, clock } = await mountSettlement(authority);
  authority.submitCommand({ type: "rollAndMove" });
  const { candidates } = await deliverRoundDraft(authority, authority.gameEvents);
  const panel = container.querySelector('aside[aria-label="对局操作"]')!;
  const first = control(TESTIDS.skillCard(candidates[0].id));
  expect(panel.contains(first)).toBe(true);
  expect(first.disabled).toBe(false);
  const choice = control(TESTIDS.roundSkillDraft);
  const skillContent = choice.textContent;
  expect(skillContent).not.toContain("正在行军");
  if (steps > 0) await act(async () => nextFrame());
  for (let step = 1; step <= steps; step++) {
    await clock.frames(MARCH.maxSegMs);
    expect(choice.textContent).toBe(skillContent);
  }
  await act(async () => first.click());
  expect(controller.seatView.roundSkillDraft!.selectedSkillId).toBe(candidates[0].id);
  const id = authority.players[seat].id;
  const pawn = container.querySelector(`[data-token-player="${id}"]`)!;
  expect(pawn.getAttribute("data-pawn-tile")).toBe(String(landing.index));
  expect(panel.textContent).not.toContain(`到达${landing.name}`);
  const second = candidates[1].id;
  await click(TESTIDS.skillCard(second));
  expect(controller.seatView.roundSkillDraft!.selectedSkillId).toBe(second);
  await click(TESTIDS.skillCard(second));
  expect(controller.seatView.roundSkillDraft!.selectedSkillId).toBeNull();
  await click(TESTIDS.skillCard(second));
  await click(TESTIDS.roundSkillConfirm);
  await click(TESTIDS.roundSkillConfirm);
  expect(socket.sent.map(({ submission }) => submission.cmd)).toEqual([
    { type: "chooseRoundSkill", seat, skillId: second },
  ]);
});

it("放行后末席回都接选技，旧应答回执不撤草选，补给仍交给行军者", async () => {
  const authority = playingAuthority(9, ["甲", "乙", "丙", "丁"]);
  const mover = 2;
  armPhase(authority, { activeIndex: mover, turnPhase: "Roll" });
  const capital = authority.players[mover].capitalIndex;
  placePlayer(authority, mover, authority.board.at(capital - 2).index);
  grantProperty(authority, 1, authority.board.at(capital - 1).propertyId, 1);
  giveJinnang(authority, 1, ["半路杀出"]);
  pinDice(authority, "march", [2]);
  const { socket, clock } = await mountSettlement(authority);
  authority.submitCommand({ type: "rollAndMove" });
  const { seq } = authority.pendingReaction!;
  await act(async () =>
    socket.receive({
      ...seatEventBatch(authority, 1),
      decisionPoint: `拦检/${seq}/1`,
      decisionOptions: reactionChoicesForSeat(authority, 1),
      reactionTiming: { seq, remainingMs: 6000 },
    }),
  );
  await click(TESTIDS.reactionDecline);
  const { cmd, submissionId } = socket.sent[0].submission;
  if (cmd.type !== "respondReaction") throw new Error("未提交拦检应答");
  expect(authority.submitCommand(cmd)).toBeUndefined();
  const draft = await deliverRoundDraft(authority, authority.gameEvents);
  const choice = TESTIDS.skillCard(draft.candidates[0].id);
  await click(choice);
  await act(async () =>
    socket.receive({ type: "submissionResult", outcome: "accepted", submissionId }),
  );
  expect(control(choice).getAttribute("aria-pressed")).toBe("true");
  expect(control(TESTIDS.roundSkillConfirm).disabled).toBe(false);
  expect(useFxStore.getState().marching.has(authority.players[mover].id)).toBe(true);
  await act(async () => nextFrame());
  await clock.frames(MARCH.maxSegMs);
  const coin = control(TESTIDS.cashFly(mover));
  await act(async () => coin.dispatchEvent(new Event("animationend", { bubbles: true })));
  expect(control(TESTIDS.seatCash(mover)).textContent).toBe(String(authority.players[mover].cash));
});

it.each([
  { seed: 7, mover: 3, other: 1, splitBatch: false, select: "补给后" },
  { seed: 7, mover: 3, other: 1, splitBatch: true, select: "补给后" },
  { seed: 13, mover: 1, other: 3, splitBatch: false, select: "行军中" },
  { seed: 13, mover: 1, other: 3, splitBatch: true, select: "飞钱中" },
])(
  "末席回都先看补给再按席同时入账，$select 轮首草选不中断，分批 $splitBatch",
  async ({ seed, mover, other, splitBatch, select }) => {
    const authority = playingAuthority(seed, ["甲", "乙", "丙", "丁"]);
    armPhase(authority, { activeIndex: mover, turnPhase: "Roll" });
    placePlayer(
      authority,
      mover,
      authority.board.at(authority.players[mover].capitalIndex - 1).index,
    );
    grantIncomeCity(authority, mover, "县");
    grantIncomeCity(authority, other, "郡");
    pinDice(authority, "march", [1]);
    const { clock, sounds, deliver } = await mountSettlement(authority);
    const balances = () =>
      [mover, other].map((seat) => Number(control(TESTIDS.seatCash(seat)).textContent));
    authority.submitCommand({ type: "rollAndMove" });
    const events = authority.gameEvents;
    const split = events.findIndex(({ kind }) => kind === "roundEnded");
    const draft = splitBatch ? null : await deliverRoundDraft(authority, events);
    if (!draft) await deliver(events.slice(0, split));
    if (select === "行军中") await click(TESTIDS.skillCard(draft!.candidates[0].id));
    await act(async () => nextFrame());
    await clock.frames(MARCH.maxSegMs);
    const { candidates } = draft ?? (await deliverRoundDraft(authority, events.slice(split)));
    if (select === "飞钱中") await click(TESTIDS.skillCard(candidates[0].id));
    expect(balances()).toEqual([3500, 3500]);
    const coin = control(TESTIDS.cashFly(mover));
    await act(async () => coin.dispatchEvent(new Event("animationend", { bubbles: true })));
    expect(balances()).toEqual([4500, 3500]);
    const seat = control(mover === 1 ? TESTIDS.seatSelf : TESTIDS.seat(mover));
    expect(seat.textContent).toContain("+1000 两");
    const choice = control(TESTIDS.roundSkillDraft);
    expect(choice.textContent).not.toContain("+75 两");
    expect(sounds.filter((sound) => sound === "coin")).toHaveLength(1);
    if (select === "补给后") await click(TESTIDS.skillCard(candidates[0].id));
    expect(controller.seatView.roundSkillDraft?.selectedSkillId).toBe(candidates[0].id);
    await clock.advance(Motion.dur.fast);
    expect(balances()).toEqual([4575, 3615]);
    expect(seat.textContent).toContain("+75 两");
    expect(choice.querySelector('[aria-label="事件播报"]')?.textContent).toBeUndefined();
    expect(choice.textContent).not.toContain("守城收益");
    expect(control(TESTIDS.skillCard(candidates[0].id)).getAttribute("aria-pressed")).toBe("true");
    expect(sounds.filter((sound) => sound === "coin")).toHaveLength(2);
  },
);

it.each(["合批", "分批"])("两席先后回都，连收两次细水长流不挤掉首席补给（%s）", async (mode) => {
  device().prefersReducedMotion = "reduce";
  const game = playingAuthority(7, ["甲", "乙", "丙", "丁"]);
  const first = game.activeIndex;
  game.gainSkill(first, "suifeng");
  for (const seat of [first, (first + 1) % game.players.length])
    placePlayer(game, seat, game.board.at(game.players[seat].capitalIndex - 1).index);
  armPhase(game, { turnPhase: "Roll" });
  pinDice(game, "march", [1, 1]);
  const { deliver } = await mountSettlement(game);
  expect(game.submitCommand({ type: "rollAndMove" })).toBeUndefined();
  const opening = [...game.gameEvents];
  if (mode === "分批") await deliver(opening);
  expect(game.submitCommand({ type: "useJinnang", cardId: null })).toBeUndefined();
  const pass = [...game.gameEvents];
  expect(game.submitCommand({ type: "rollAndMove" })).toBeUndefined();
  await deliver([...(mode === "合批" ? opening : []), ...pass, ...game.gameEvents]);
  expect(control(TESTIDS.seatCash(first)).textContent).toBe("4516");
  expect(control(TESTIDS.seatLocate(first)).getAttribute("aria-label")).toContain(
    "细水长流到账 16 两",
  );
  expect(control(TESTIDS.seat(first)).querySelector(".game-cash-float")?.textContent).toBe(
    "+1000 两",
  );
});

it("减动下查阅和轮首选技立即对齐已确认的守城收益，重连不补播", async () => {
  device().prefersReducedMotion = "reduce";
  const { authority, summary, closeRound, deliver, balances, coins } = await mountRoundIncome();
  const incomes = closeRound();
  await deliver(incomes.slice(0, 1));
  expect(balances()).toEqual([10000, 10000, 10000]);
  await click(TESTIDS.topbarOverview);
  expect(control(TESTIDS.warlordsCash(0)).textContent).toBe("10075");
  expect(balances()).toEqual([10075, 10000, 10000]);
  const ledger = await readSeatCash(authority, 0);
  expect(ledger.textContent).toContain("+75 两");
  await deliver(incomes.slice(1, 2));
  expect(balances()).toEqual([10075, 10000, 10000]);
  expect(ledger.textContent).toContain("+75 两");
  expect(ledger.textContent).not.toContain("+150 两");
  await click(TESTIDS.modalClose);
  await click(TESTIDS.modalClose);
  expect(coins()).toHaveLength(0);

  const draft = await deliverRoundDraft(authority, []);
  expect(balances()).toEqual([10150, 10000, 10000]);
  expect(coins()).toHaveLength(0);
  await click(TESTIDS.skillCard(draft.candidates[0].id));
  expect(controller.seatView.roundSkillDraft?.selectedSkillId).toBe(draft.candidates[0].id);
  const viewport = () =>
    control(TESTIDS.roundSkillDraft).querySelector<HTMLElement>(
      '[data-slot="scroll-area-viewport"]',
    )!;
  viewport().scrollTop = 32;
  await deliverRoundDraft(authority, incomes.slice(2));
  expect(balances()).toEqual([10150, 10115, 10000]);
  expect(control(TESTIDS.seat(0)).textContent).toContain("+150 两");
  expect(coins()).toHaveLength(1);
  act(() => sockets[0].disconnect());
  await act(async () => {
    controller.reconnect();
    sockets[1].open();
    sockets[1].receive({
      ...summary(),
      decisionPoint: roundSkillDecisionPointOf(authority, 1),
      decisionOptions: { kind: "roundSkillDraft" },
    });
  });
  expect(viewport().scrollTop).toBe(32);
  expect(control(TESTIDS.skillCard(draft.candidates[0].id)).getAttribute("aria-pressed")).toBe(
    "true",
  );
  expect(control(TESTIDS.roundSkillConfirm).disabled).toBe(false);
  expect(balances()).toEqual([10150, 10115, 10000]);
  expect(control(TESTIDS.seatRail).textContent).not.toContain("+");
  expect(coins()).toHaveLength(1);
});

it.each([
  ["fair", 3400, "3600", "+100 两", "3750", "+150 两"],
  ["premium", 3300, "3700", "+200 两", "3775", "+75 两"],
] as const)(
  "卖家成交接轮首选技，铜钱抵达前可草选（%s）",
  async (mode, buyerCash, afterSale, price, afterIncome, income) => {
    const authority = playingAuthority(7, ["甲", "乙", "丙", "丁"]);
    const seller = 1;
    const buyer = 3;
    const [start, saleCity] = unownedRouteTo(authority, 2, "县");
    grantProperty(authority, seller, saleCity.propertyId, 1);
    armPhase(authority, { activeIndex: buyer, turnPhase: "Roll" });
    placePlayer(authority, buyer, start.index);
    pinDice(authority, "march", [1]);
    authority.submitCommand({ type: "rollAndMove" });
    expect(authority.turnPhase).toBe("AwaitingTreasureOwner");
    const treasureId = authority.players[seller].treasures[0].id;
    const { socket, sounds, clock } = await mountSettlement(authority, { withBroadcast: true });
    await click(TESTIDS.pileBroadcast);
    authority.submitCommand({ type: "resolveTreasureOwner", action: { type: mode, treasureId } });
    const draft = await deliverRoundDraft(authority, authority.gameEvents);
    const { players } = controller.seatView.snapshot;
    expect(players[buyer].cash).toBe(buyerCash);
    expect(players[buyer].treasures.map(({ id }) => id)).toContain(treasureId);
    expect(players[seller].treasures.map(({ id }) => id)).not.toContain(treasureId);
    const cash = () => control(TESTIDS.seatCash(seller)).textContent;
    const payments = () => sounds.filter((s) => s === "cashTransfer" || s === "coin");
    expect(cash()).toBe("3500");
    const coin = control(TESTIDS.cashFly(seller));
    await clock.advance(200);
    expect(coin.isConnected).toBe(true);
    expect(cash()).toBe("3500");
    expect(payments()).toEqual([]);
    const skillId = draft.candidates[0].id;
    await click(TESTIDS.skillCard(skillId));
    expect(controller.seatView.roundSkillDraft?.selectedSkillId).toBe(skillId);
    await click(TESTIDS.roundSkillConfirm);
    expect(socket.sent.at(-1)?.submission.cmd).toEqual({
      type: "chooseRoundSkill",
      seat: seller,
      skillId,
    });
    expect(control(TESTIDS.roundSkillConfirm).disabled).toBe(true);
    await click(TESTIDS.modalMinimize);
    expect(container.textContent).not.toContain("珍宝成交");
    expect(coin.isConnected).toBe(true);
    // 快档追帧时席位余额仍按 --dur-fast 亮起，下一笔守城收益不能覆盖本笔成交。
    setCatchupScale(LAG.scaleMax);
    try {
      await act(async () => coin.dispatchEvent(new Event("animationend", { bubbles: true })));
      await clock.advance(Motion.dur.fast - 1);
    } finally {
      setCatchupScale(1);
    }
    expect(payments()).toEqual(["cashTransfer"]);
    expect(container.textContent).toContain("珍宝成交");
    expect(container.querySelector(`[data-testid="${TESTIDS.treasureTransfer}"]`)).toBeNull();
    expect(cash()).toBe(afterSale);
    expect(control(TESTIDS.seatSelf).textContent).toContain(price);
    await clock.advance(1);
    expect(cash()).toBe(afterIncome);
    if (mode === "fair") {
      expect(useFxStore.getState().strike.frame?.stage).not.toBe("upgrade");
      expect(sounds.filter((sound) => sound === "upgrade")).toHaveLength(1);
    }
    expect(control(TESTIDS.seatSelf).textContent).toContain(income);
    expect(payments()).toEqual(["cashTransfer", "coin"]);
  },
);

it.each([
  "合批",
  "分批",
  "查阅",
  "飞钱中查阅",
  "展开首笔",
  "合批展开首笔",
  "飞钱中展开首笔",
  "合批展开中笔",
])("跨区连发横征按次落线、抵达、归账，查阅立即交还（%s）", async (mode) => {
  const authority = playingAuthority(2, ["甲", "乙", "丙"]);
  armPhase(authority, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
  for (const [seat, position] of [1, 5, 6].entries()) {
    placePlayer(authority, seat, position);
    giveJinnang(
      authority,
      seat,
      seat === 0 ? Array<string>(mode === "合批展开中笔" ? 3 : 2).fill("横征暴敛") : [],
    );
  }
  setCash(authority, 2, 10);
  const { clock, sounds, deliver } = await mountSettlement(authority, {
    withBroadcast: mode.includes("展开"),
  });
  if (mode.includes("展开")) await click(TESTIDS.pileBroadcast);
  const levy = () => {
    expect(authority.submitCommand({ type: "useJinnang", cardId: "横征暴敛" })).toBeUndefined();
    return [...authority.gameEvents];
  };
  if (mode === "合批展开中笔") await deliver([...levy(), ...levy(), ...levy()]);
  else if (mode.startsWith("合批")) await deliver([...levy(), ...levy()]);
  else {
    await deliver(levy());
    await deliver(levy());
  }
  const balances = () =>
    [0, 1, 2].map((seat) => Number(control(TESTIDS.seatCash(seat)).textContent));
  const heard = () => sounds.filter((s) => s === "cashTransfer");
  const gains = () =>
    Array.from(
      control(TESTIDS.seat(0)).querySelectorAll(".game-cash-float"),
      (el) => el.textContent,
    );
  const payments = () =>
    controller.publicActions
      .getState()
      // 开局建都已实付。仍检查其后所有收支，防止横征归入别的行动提前揭晓。
      .filter(({ kind }) => kind !== "opening")
      .flatMap(({ actions }) =>
        actions.flatMap((action) =>
          visibleStrikeAction(action, useFxStore.getState().strike).receipts.filter(
            (row) => row.kind === "notice" && row.figure?.kind === "money",
          ),
        ),
      );
  const card = () => useFxStore.getState().publicCards!.id;
  const first = card();
  await clock.advance(599);
  expect(card()).toBe(first);
  expect(balances()).toEqual([3500, 3500, 10]);
  expect(document.querySelector(`[data-testid="${TESTIDS.cashFly(0)}"]`)).toBeNull();
  expect(container.querySelector(".game-cash-float")).toBeNull();
  expect(payments()).toHaveLength(0);
  if (mode === "查阅" || mode === "飞钱中查阅") {
    if (mode === "飞钱中查阅") {
      await clock.advance(1);
      await clock.advance(FX.cashFlyMs + 600);
      expect(card()).toBe(first);
      expect(useFxStore.getState().cashFlies).toHaveLength(1);
    }
    await click(TESTIDS.topbarOverview);
    expect(control(TESTIDS.warlordsCash(0)).textContent).toBe("3550");
    expect(balances()).toEqual([3550, 3460, 0]);
    expect(useFxStore.getState().cashFlies).toHaveLength(0);
    await clock.advance(2500);
    expect(useFxStore.getState().cashFlies).toHaveLength(0);
    expect(heard()).toEqual([]);
    return;
  }
  const arrive = async () => {
    const coin = control(TESTIDS.cashFly(0));
    await act(async () => coin.dispatchEvent(new Event("animationend", { bubbles: true })));
  };
  const rows = () =>
    Array.from(
      container.querySelectorAll<HTMLButtonElement>('[aria-label="最近回合播报"] button'),
    ).filter((entry) => entry.textContent.includes("横征暴敛"));
  if (mode === "合批展开中笔") {
    expect(rows()).toHaveLength(1);
    await clock.advance(1);
    await arrive();
    expect(rows()).toHaveLength(2);
    await act(async () => rows()[0].click());
    expect(balances()).toEqual([3550, 3460, 0]);
    expect(payments()).toHaveLength(5);
    await clock.advance(PUBLIC_CARDS.enterMs + PUBLIC_CARDS.readMs);
    await clock.advance(cardImpactMs(false));
    await arrive();
    expect(balances()).toEqual([3570, 3440, 0]);
    expect(heard()).toHaveLength(2);
    return;
  }
  if (mode.endsWith("展开首笔")) {
    const stale = mode === "飞钱中展开首笔";
    if (stale) await clock.advance(1);
    const old = stale ? useFxStore.getState().cashFlies[0].onArrival : undefined;
    const firstRow = rows().at(-1)!;
    await act(async () => firstRow.click());
    expect(useFxStore.getState().cashFlies).toHaveLength(0);
    await act(async () => old?.());
    expect(balances()).toEqual([3530, 3480, 0]);
    expect(payments()).toHaveLength(3);
    expect(heard()).toEqual([]);
    await clock.advance(600);
    expect(useFxStore.getState().cashFlies).toHaveLength(1);
    await arrive();
    expect(balances()).toEqual([3550, 3460, 0]);
    expect(payments()).toHaveLength(5);
    expect(heard()).toHaveLength(1);
    return;
  }
  await clock.advance(1);
  expect(useFxStore.getState().cashFlies).toHaveLength(1);
  // 即使已经走过飞钱和下一张的落线时间，也要等本枚真实抵达。
  await clock.advance(FX.cashFlyMs + 600);
  expect(card()).toBe(first);
  expect(heard()).toHaveLength(0);
  expect(balances()).toEqual([3500, 3500, 10]);
  expect(payments()).toHaveLength(0);
  expect(useFxStore.getState().cashFlies).toHaveLength(1);
  await arrive();
  expect(balances()).toEqual([3530, 3480, 0]);
  expect(gains()).toEqual(["+30 两"]);
  expect(payments()).toHaveLength(3);
  expect(heard()).toHaveLength(1);
  expect(card()).not.toBe(first);
  await clock.advance(600);
  expect(useFxStore.getState().cashFlies).toHaveLength(1);
  await clock.advance(FX.cashFlyMs);
  await arrive();
  expect(balances()).toEqual([3550, 3460, 0]);
  expect(gains()).toEqual(["+20 两"]);
  expect(payments()).toHaveLength(5);
  expect(heard()).toHaveLength(2);
});

it("访客在途收到公道买卖，双方收付和新宝等落地后的同一枚铜钱交接", async () => {
  const authority = playingAuthority(2, ["魏", "蜀", "晋"]);
  const owner = authority.players[0];
  const treasure = owner.treasures[0];
  armPhase(authority, { activeIndex: 1, turnPhase: "Roll" });
  placePlayer(authority, 1, authority.board.at(owner.capitalIndex - 6).index);
  pinDice(authority, "march", [6]);
  setCash(authority, 0, 6380);
  setCash(authority, 1, 5270);
  giveTreasure(authority, 1, []);
  const { deliver, clock, sounds } = await mountSettlement(authority, { withBroadcast: true });
  await click(TESTIDS.pileTreasures);
  const shown = () => ({
    cash: [1, 0].map((seat) => control(TESTIDS.seatCash(seat)).textContent),
    treasures: [1, 0].map((seat) => control(TESTIDS.seatAttr(seat, "treasure")).textContent),
    changes: [...container.querySelectorAll(".game-cash-float")].map((row) => row.textContent),
    count: control(TESTIDS.pileTreasures).getAttribute("aria-label"),
    received: container.querySelector('[aria-label="珍宝"]')!.textContent.includes(treasure.name),
    announced:
      container.querySelector('[aria-label="事件播报"]')?.textContent.includes(treasure.name) ===
      true,
    stamped: container.querySelector(`[data-testid="${TESTIDS.fxSeal("得")}"]`) !== null,
    sounds: sounds.filter((sound) => sound === "cashTransfer").length,
  });
  const before = shown();
  expect(before.treasures).toEqual(["0", "2"]);
  authority.submitCommand({ type: "rollAndMove" });
  const march = [...authority.gameEvents];
  authority.submitCommand({
    type: "resolveTreasureOwner",
    action: { type: "fair", treasureId: treasure.id },
  });
  await deliver([...march, ...authority.gameEvents]);
  expect(controller.seatView.snapshot.players[1].cash).toBe(5170);
  expect(shown()).toEqual(before);
  await act(async () => nextFrame());
  for (let step = 1; step <= 6; step++) {
    await clock.frames(MARCH.maxSegMs);
    expect(shown()).toEqual(before);
  }
  const coin = control(TESTIDS.cashFly(0));
  await act(async () => coin.dispatchEvent(new Event("animationend", { bubbles: true })));
  expect(shown()).toEqual({
    cash: ["5170", "6480"],
    treasures: ["1", "1"],
    changes: ["+100 两", "−100 两"],
    count: "珍宝，1 件",
    received: true,
    announced: false,
    stamped: true,
    sounds: 1,
  });
  await click(TESTIDS.pileBroadcast);
  expect(shown().announced).toBe(true);
  expect(container.textContent).toContain("珍宝成交");
});

async function settleEdictBeforeNextVisit() {
  const game = playingAuthority(187, ["甲", "乙", "丙", "丁", "戊", "己", "庚", "辛"]);
  giveJinnang(game, 7, []); // 访客直达长安，不在途中询问半路杀出。
  const [nextOwner, buyer, seller] = game.players;
  const [edict, bread] = takeTreasures(game, "带血的诏书", "胡饼");
  giveTreasure(game, 2, [edict]);
  giveTreasure(game, 1, [bread]);
  grantProperty(game, 2, "prop-changan", 1);
  grantProperty(game, 1, "prop-hanzhong", 2);
  setCash(game, 2, 5270);
  setCash(game, 1, 1210);
  armPhase(game, { activeIndex: 1, turnPhase: "Roll" });
  placePlayer(game, 1, game.tileIndexOfProperty("prop-changan") - 4);
  placePlayer(game, 2, nextOwner.capitalIndex - 6);
  pinDice(game, "march", [4, 6]);
  game.submitCommand({ type: "rollAndMove" });
  game.submitCommand({
    type: "resolveTreasureOwner",
    action: { type: "premium", treasureId: edict.id },
  });
  expect(game.turnPhase).toBe("AwaitingBankruptcySettle");
  const { deliver, clock } = await mountSettlement(game, { withBroadcast: true });
  await click(TESTIDS.jinnangToggle);
  game.submitCommand({
    type: "confirmBankruptcySettle",
    assets: [
      { kind: "property", id: "prop-hanzhong" },
      { kind: "treasure", id: bread.id },
    ],
  });
  await deliver(game.gameEvents);
  game.submitCommand({ type: "useJinnang", cardId: null });
  const events = [...game.gameEvents];
  game.submitCommand({ type: "rollAndMove" });
  await deliver([...events, ...game.gameEvents]);
  const status = () => container.querySelector('[aria-label="事件播报"]')?.textContent;
  expect(status()?.includes(edict.name)).not.toBe(true);
  return { game, nextOwner, buyer, seller, edict, deliver, clock, status };
}

it("锦囊页不插入清偿诏书的收付，播报页保留至下一笔答复", async () => {
  const { game, nextOwner, buyer, seller, edict, deliver, clock, status } =
    await settleEdictBeforeNextVisit();
  await act(async () =>
    control(TESTIDS.cashFly(2)).dispatchEvent(new Event("animationend", { bubbles: true })),
  );
  expect([1, 2].map((seat) => control(TESTIDS.seatCash(seat)).textContent)).toEqual(["60", "7670"]);
  expect(control(TESTIDS.jinnangToggle).getAttribute("aria-selected")).toBe("true");
  expect(status()).toBeUndefined();
  await click(TESTIDS.pileBroadcast);
  expect(control(TESTIDS.treasureTradeWaiting).textContent).toContain(nextOwner.guohao);
  expect(status()).toContain(`${buyer.guohao}得${edict.name}`);
  expect(status()).toContain(`${seller.guohao}收 +2400 两`);
  await act(async () => nextFrame());
  await clock.frames(MARCH.maxSegMs);
  expect(status()).toContain(edict.name);
  await click(TESTIDS.jinnangToggle);
  expect(status()).toBeUndefined();
  await click(TESTIDS.pileBroadcast);
  await clock.frames(5 * MARCH.maxSegMs);
  expect(control(TESTIDS.treasureTradeWaiting).textContent).toContain("6/6");
  expect(status()).toContain(edict.name);
  game.submitCommand({ type: "resolveTreasureOwner", action: { type: "skip" } });
  await deliver(game.gameEvents);
  expect(status()).not.toContain(edict.name);
});

it("飞钱途中开启减动，清偿诏书与下一笔待答同显，成交时换成本笔实收", async () => {
  const { game, nextOwner, buyer, seller, edict, deliver, clock, status } =
    await settleEdictBeforeNextVisit();
  const coin = control(TESTIDS.cashFly(2));
  changeMotion("reduce");
  await clock.settle();
  expect(coin.isConnected).toBe(false);
  await clock.advance(FX.marchArrivalMs);
  expect(control(TESTIDS.jinnangToggle).getAttribute("aria-selected")).toBe("true");
  expect(status()).toBeUndefined();
  await click(TESTIDS.pileBroadcast);
  expect(control(TESTIDS.treasureTradeWaiting).textContent).toContain(nextOwner.guohao);
  expect(status()).toContain(`${buyer.guohao}得${edict.name}`);
  expect(status()).toContain(`${seller.guohao}收 +2400 两`);
  const next = nextOwner.treasures[0];
  game.submitCommand({
    type: "resolveTreasureOwner",
    action: { type: "fair", treasureId: next.id },
  });
  await deliver(game.gameEvents);
  expect(status()).not.toContain(edict.name);
  expect(status()).toContain(`${seller.guohao}得${next.name}`);
  expect(status()).toContain(`${nextOwner.guohao}收 +100 两`);
});

it("卖城付清玉玺时，已开总览与播报按笔交接，重收旧抵达不冲掉下一笔", async () => {
  const authority = playingAuthority(1, ["蜀", "魏", "晋", "青"]);
  const [seal] = takeTreasures(authority, "传国玉玺");
  const other = authority.players[0].treasures[0];
  giveTreasure(authority, 0, [seal, other]);
  setCash(authority, 0, 5270);
  setCash(authority, 1, 2510);
  grantProperty(authority, 0, "prop-changan", 1);
  grantProperty(authority, 1, "prop-xiapi", 1);
  armPhase(authority, { activeIndex: 1, turnPhase: "Roll" });
  placePlayer(authority, 1, authority.tileIndexOfProperty("prop-changan") - 1);
  placePlayer(authority, 2, authority.players[0].capitalIndex - 1);
  pinDice(authority, "march", [1, 1]);
  authority.submitCommand({ type: "rollAndMove" });
  authority.submitCommand({
    type: "resolveTreasureOwner",
    action: { type: "premium", treasureId: seal.id },
  });
  expect(authority.turnPhase).toBe("AwaitingBankruptcySettle");
  const { deliver, sounds, clock } = await mountSettlement(authority, { withBroadcast: true });
  await click(TESTIDS.pileBroadcast);
  await click(TESTIDS.topbarOverview);
  authority.submitCommand({
    type: "confirmBankruptcySettle",
    assets: [{ kind: "property", id: "prop-xiapi" }],
  });
  await deliver(authority.gameEvents);
  const balances = () => [1, 0].map((seat) => control(TESTIDS.warlordsCash(seat)).textContent);
  expect(balances()).toEqual(["3660", "5270"]);
  authority.submitCommand({ type: "useJinnang", cardId: null });
  const events = [...authority.gameEvents];
  authority.submitCommand({ type: "rollAndMove" });
  events.push(...authority.gameEvents);
  authority.submitCommand({
    type: "resolveTreasureOwner",
    action: { type: "fair", treasureId: other.id },
  });
  await deliver([...events, ...authority.gameEvents]);
  const deals = () => container.textContent.match(/珍宝成交/g)?.length;
  expect(balances()).toEqual(["3660", "5270"]);
  expect(control(TESTIDS.warlordsGems(0)).textContent).toBe("1");
  expect(container.textContent).not.toContain("珍宝成交");
  const arrive = () =>
    act(async () =>
      control(TESTIDS.cashFly(0)).dispatchEvent(new Event("animationend", { bubbles: true })),
    );
  const first = useFxStore.getState().cashFlies.find((fly) => fly.amount === 3600)!.onArrival!;
  await arrive();
  expect(balances()).toEqual(["60", "8870"]);
  expect(deals()).toBe(1);
  expect(container.textContent).toContain(seal.name);
  await act(async () => nextFrame());
  await clock.frames(MARCH.maxSegMs);
  await act(async () => first());
  expect(balances()).toEqual(["60", "8870"]);
  await arrive();
  expect(balances()).toEqual(["60", "8970"]);
  expect(deals()).toBe(2);
  expect(sounds.filter((sound) => sound === "cashTransfer")).toHaveLength(2);
});

it.each(["旁观", "已开战报", "旁观后续横征", "交割后展开横征", "访客查阅", "减少动态效果"])(
  "坐地起价的卖家实收、交割摘要和交接声同步揭晓（%s）",
  async (mode) => {
    if (mode === "减少动态效果") device().prefersReducedMotion = "reduce";
    const authority = playingAuthority(7, ["甲", "乙", "丙", "丁"]);
    const seller = 0;
    const viewer = 1;
    const inspecting = mode === "访客查阅";
    const levy = inspecting || mode === "旁观后续横征" || mode === "交割后展开横征";
    const buyer = inspecting ? viewer : 2;
    const collector = buyer + 1;
    if (levy) {
      setCash(authority, seller, 10);
      giveJinnang(authority, collector, ["横征暴敛"]);
    }
    armPhase(authority, { activeIndex: buyer, turnPhase: "Roll" });
    placePlayer(authority, buyer, authority.players[seller].capitalIndex - 1);
    pinDice(authority, "march", [1]);
    authority.submitCommand({ type: "rollAndMove" });
    expect(authority.turnPhase).toBe("AwaitingTreasureOwner");
    const treasure = authority.players[seller].treasures[0];
    const { deliver, sounds, clock, socket, summary } = await mountSettlement(authority, {
      withBroadcast: mode !== "已开战报",
    });
    if (mode !== "已开战报") await click(TESTIDS.pileBroadcast);
    if (mode === "已开战报") {
      await click(TESTIDS.settingsButton);
      await click(TESTIDS.settingsWarReport);
    }
    const sale = () => ({
      cash: control(TESTIDS.seatCash(seller)).textContent,
      gain: control(TESTIDS.seat(seller)).textContent.includes("+200 两"),
      announced: container.textContent.includes("珍宝成交"),
      sounds: sounds.filter((sound) => sound === "cashTransfer").length,
    });
    const before = { cash: levy ? "10" : "3500", gain: false, announced: false, sounds: 0 };
    expect(sale()).toEqual(before);
    authority.submitCommand({
      type: "resolveTreasureOwner",
      action: { type: "premium", treasureId: treasure.id },
    });
    const events = [...authority.gameEvents];
    if (levy) {
      // 卖家原有 10 两，收 200 后被下一席收走 20。批末 190 两不能倒推为交割前 −10 两。
      expect(authority.submitCommand({ type: "useJinnang", cardId: "横征暴敛" })).toBeUndefined();
      events.push(...authority.gameEvents);
    }
    await deliver(events);
    const { players } = controller.seatView.snapshot;
    expect(players[buyer].cash).toBe(levy ? 3280 : 3300);
    expect(players[buyer].treasures.map(({ id }) => id)).toContain(treasure.id);
    expect(players[seller].cash).toBe(levy ? 190 : 3700);
    const after = inspecting
      ? { cash: "190", announced: true, sounds: 0 }
      : { cash: levy ? "210" : "3700", gain: true, announced: true, sounds: 1 };
    if (mode === "减少动态效果") {
      expect(document.querySelector(`[data-testid="${TESTIDS.cashFly(seller)}"]`)).toBeNull();
      expect(sale()).toMatchObject(after);
      return;
    }
    const coin = control(TESTIDS.cashFly(seller));
    expect(sale()).toEqual(before);
    if (mode === "已开战报") {
      await act(async () => socket.receive(summary()));
      const report = () => control(TESTIDS.logDrawer).textContent;
      expect(report()).toContain("可公道买卖/坐地起价");
      expect(report()).not.toContain("售价");
      expect(report()).not.toContain("付 200");
      expect(report()).not.toContain("价款 200");
      await act(async () => coin.dispatchEvent(new Event("animationend", { bubbles: true })));
      expect(report()).toContain("售价 200");
      expect(report()).toContain("付 200");
      expect(report()).toContain("价款 200");
      return;
    }
    if (mode === "交割后展开横征") {
      const history = container.querySelector('[aria-label="最近回合播报"]')!;
      expect(history.textContent).not.toContain("横征暴敛");
      await act(async () => coin.dispatchEvent(new Event("animationend", { bubbles: true })));
      expect(sale()).toMatchObject(after);
      expect(control(TESTIDS.seatAttr(collector, "hand")).textContent).toBe("3");
      await clock.advance(FX.handDrawMs);
      const row = [...history.querySelectorAll<HTMLButtonElement>("button[aria-expanded]")].find(
        (button) => button.textContent.includes("横征暴敛"),
      )!;
      await act(async () => row.click());
      expect(sale()).toMatchObject({ cash: "190", announced: true, sounds: 1 });
      await clock.advance(cardImpactMs(false));
      expect(useFxStore.getState().cashFlies).toHaveLength(0);
      return;
    }
    if (inspecting) {
      await click(TESTIDS.topbarOverview);
      expect(control(TESTIDS.warlordsCash(seller)).textContent).toBe("190");
      expect(sale()).toMatchObject(after);
      expect(coin.isConnected).toBe(false);
    }
    await act(async () => coin.dispatchEvent(new Event("animationend", { bubbles: true })));
    expect(sale()).toMatchObject(after);
    if (mode === "旁观后续横征") {
      await clock.advance(FX.handDrawMs);
      await clock.advance(cardImpactMs(false));
      const collection = control(TESTIDS.cashFly(collector));
      await act(async () => collection.dispatchEvent(new Event("animationend", { bubbles: true })));
      expect(sale()).toEqual({ cash: "190", gain: false, announced: true, sounds: 2 });
      expect(control(TESTIDS.seat(seller)).textContent).toContain("−20 两");
    }
  },
);

it.each(["起飞前", "飞行中", "合批"])("回都后开放珍宝交易时只结清城主补给（%s）", async (stage) => {
  const authority = playingAuthority(7, ["甲", "乙", "丙", "丁"]);
  const owner = 1;
  const visitor = 2;
  const capital = authority.players[owner].capitalIndex;
  armPhase(authority, { activeIndex: 0, turnPhase: "Roll" });
  placePlayer(authority, 0, authority.players[0].capitalIndex - 1);
  placePlayer(authority, owner, capital - 1);
  placePlayer(authority, visitor, capital - 1);
  setCash(authority, owner, 3500);
  pinDice(authority, "march", [1, 1, 1]);
  const { socket, clock, sounds } = await mountSettlement(authority, { withBroadcast: true });
  await click(TESTIDS.pileBroadcast);
  const march = () => {
    const events = [];
    if (authority.turnPhase === "AwaitingJinnang") {
      authority.submitCommand({ type: "useJinnang", cardId: null });
      events.push(...authority.gameEvents);
    }
    authority.submitCommand({ type: "rollAndMove" });
    return [...events, ...authority.gameEvents];
  };
  const deliver = (events: ReturnType<typeof march>) => {
    const trade = authority.turnPhase === "AwaitingTreasureOwner";
    socket.receive({
      ...seatEventBatch(authority, owner, events),
      decisionPoint: trade ? "回都接交易" : null,
      decisionOptions: trade ? treasureDecisionOf(authority) : undefined,
    });
  };
  const cash = (seat: number) => control(TESTIDS.seatCash(seat)).textContent;
  const finishMarch = async () => {
    await act(async () => nextFrame());
    await clock.frames(MARCH.maxSegMs);
  };
  // 上一席的补给保持在途中，直到本席交易已可操作。
  const priorCash = cash(0);
  await act(async () => deliver(march()));
  await finishMarch();
  const prior = control(TESTIDS.cashFly(0));
  const ownerEvents = march();
  if (stage !== "合批") await act(async () => deliver(ownerEvents));
  if (stage === "飞行中") await finishMarch();
  const supply = document.querySelector(`[data-testid="${TESTIDS.cashFly(owner)}"]`);
  expect(supply !== null).toBe(stage === "飞行中");
  expect(cash(owner)).toBe("3500");
  expect(authority.players[owner].cash).toBe(4500);
  act(() => deliver(stage === "合批" ? [...ownerEvents, ...march()] : march()));
  expect(control(TESTIDS.treasureTradeSkip).disabled).toBe(false);
  expect(controller.seatView.treasure?.decision.visitorSeat).toBe(visitor);
  for (const seat of [owner, visitor]) {
    const player = controller.seatView.snapshot.players[seat];
    expect(player.position).toBe(capital);
    expect(useFxStore.getState().marching.has(player.id)).toBe(false);
  }
  const opened = cash(owner);
  if (supply) act(() => supply.dispatchEvent(new Event("animationend", { bubbles: true })));
  await finishMarch();
  expect(controller.fxBusy).toBe(false);
  expect([opened, cash(owner)]).toEqual(["4500", "4500"]);
  expect(document.querySelector(`[data-testid="${TESTIDS.cashFly(owner)}"]`)).toBeNull();
  expect(sounds).not.toContain("coin");
  expect(prior.isConnected).toBe(true);
  expect(cash(0)).toBe(priorCash);
  act(() => prior.dispatchEvent(new Event("animationend", { bubbles: true })));
  expect(cash(0)).toBe(String(authority.players[0].cash));
  expect(sounds.filter((s) => s === "coin")).toHaveLength(1);
  await click(TESTIDS.modalMinimize);
  const receipt = Array.from(
    container.querySelectorAll<HTMLButtonElement>('[aria-label="最近回合播报"] button'),
  ).find(
    (entry) =>
      entry.textContent.includes(authority.players[owner].guohao) &&
      entry.textContent.includes("到达"),
  );
  if (!receipt) throw new Error("缺少城主回都播报");
  expect(receipt.textContent).toContain("补给 +1000");
  act(() => receipt.click());
  const detail = document.getElementById(receipt.getAttribute("aria-controls")!);
  expect(detail?.textContent).toContain("都城补给");
  expect(detail?.textContent).toContain("+1000 两");
});

it("联机拦检连续放行与出牌分别提交，本席在第二城拦停后直接交涉", async () => {
  const authority = playingAuthority(2, ["甲", "乙", "丙"]);
  armPhase(authority, { activeIndex: 0, turnPhase: "Roll" });
  const [start, first, , last] = unownedRoute(authority, 5);
  placePlayer(authority, 0, start.index);
  for (const city of [first, last]) grantProperty(authority, 1, city.propertyId, 1);
  giveJinnang(authority, 1, ["半路杀出"]);
  pinDice(authority, "march", [4]);
  const { socket, clock, sounds } = await mountSettlement(authority);
  const inspect = async () => {
    const { seq } = authority.pendingReaction!;
    await act(async () =>
      socket.receive({
        ...seatEventBatch(authority, 1),
        decisionPoint: `拦检/${seq}/1`,
        decisionOptions: reactionChoicesForSeat(authority, 1),
        reactionTiming: { seq, remainingMs: 6000 },
      }),
    );
  };
  const answer = async (button: string) => {
    await click(button);
    const { cmd, submissionId } = socket.sent.at(-1)!.submission;
    if (cmd.type !== "respondReaction") throw new Error("未提交拦检应答");
    expect(authority.submitCommand(cmd)).toBeUndefined();
    await act(async () =>
      socket.receive({ type: "submissionResult", outcome: "accepted", submissionId }),
    );
  };

  expect(authority.submitCommand({ type: "rollAndMove" })).toBeUndefined();
  await inspect();
  expect(control(TESTIDS.reactionText).textContent).toContain(first.name);
  await answer(TESTIDS.reactionDecline);
  await inspect();
  expect(control(TESTIDS.reactionText).textContent).toContain(last.name);
  expect(sounds).not.toContain("ambushClash");
  await answer(TESTIDS.reactionConfirm);
  expect(authority.turnPhase).toBe("AwaitingTreasureOwner");
  await act(async () =>
    socket.receive({
      ...seatEventBatch(authority, 1),
      decisionPoint: "第二城拦停接交涉",
      decisionOptions: treasureDecisionOf(authority),
    }),
  );
  expect(control(TESTIDS.treasureTradeSkip).disabled).toBe(false);
  // 上一问的焦点随应答区撤下，接着读交易对象。交涉后若原来没有聚焦控件，回到当前资源页签。
  expect(document.activeElement?.textContent).toBe("珍宝交易");
  expect(document.activeElement?.getAttribute("aria-description")).toContain(last.name);
  expect(useFxStore.getState().marchArrival).toMatchObject({
    stage: "arrived",
    tileIndex: last.index,
  });
  await clock.advance(MARCH.maxSegMs);
  expect(sounds.filter((event) => event === "ambushClash")).toHaveLength(1);
  act(() => control(TESTIDS.treasureTradeSkip).focus());
  await click(TESTIDS.treasureTradeSkip);
  const { cmd, submissionId } = socket.sent.at(-1)!.submission;
  if (cmd.type !== "resolveTreasureOwner") throw new Error("未提交交涉答复");
  expect(authority.submitCommand(cmd)).toBeUndefined();
  await act(async () => {
    socket.receive(seatEventBatch(authority, 1));
    socket.receive({ type: "submissionResult", outcome: "accepted", submissionId });
  });
  expect(document.activeElement === control(TESTIDS.jinnangToggle)).toBe(true);
});

async function observeInterception(finalTurn: "合批" | "拒售后" | false) {
  const game = playingAuthority(7, ["甲", "乙", "丙", "丁"]);
  armPhase(game, { activeIndex: 3, turnPhase: "Roll" });
  const [start, first, , last] = unownedRoute(game, 5);
  placePlayer(game, 3, start.index);
  for (const city of [first, last]) grantProperty(game, 2, city.propertyId, 1);
  giveJinnang(game, 2, ["半路杀出"]);
  if (finalTurn) {
    if (finalTurn === "合批") giveTreasure(game, 2, []);
    setCash(game, 2, game.targetNetWorth - 1);
  }
  setJinnangPiles(game, ["冲车"], ["半路杀出"]);
  pinDice(game, "march", [4]);
  expect(game.submitCommand({ type: "rollAndMove" })).toBeUndefined();
  const { clock, deliver } = await mountSettlement(game, { withBroadcast: finalTurn === false });
  async function stop() {
    expect(game.submitCommand({ type: "respondReaction", seat: 2, use: false })).toBeUndefined();
    await deliver(game.gameEvents);
    expect(
      game.submitCommand({
        type: "respondReaction",
        seat: 2,
        use: true,
        cardId: "半路杀出",
        handIndex: 0,
        targetTileIndex: last.index,
      }),
    ).toBeUndefined();
    await deliver(game.gameEvents);
    if (finalTurn === "拒售后") {
      expect(
        game.submitCommand({ type: "resolveTreasureOwner", action: { type: "skip" } }),
      ).toBeUndefined();
      await deliver(game.gameEvents);
    }
  }
  return { game, clock, stop, first, last };
}

it("旁观席查阅行军者，拦停落地前位置留在拦检城，也不提前公布交易", async () => {
  const { clock, game, stop, first, last } = await observeInterception(false);
  const owner = () => control(TESTIDS.seatLocate(2));
  expect(owner().getAttribute("aria-label")).toContain("待答");
  expect(control(TESTIDS.seatLocate(3)).getAttribute("aria-label")).toContain("当前回合");
  expect(controller.seatView.decisionPoint).toBeNull();
  await click(TESTIDS.pileBroadcast);
  await click(TESTIDS.topbarOverview);
  await act(async () =>
    control(TESTIDS.warlordsOverview)
      .querySelector<HTMLButtonElement>(`[aria-label="查看${game.players[3].guohao}的详情"]`)!
      .click(),
  );
  const location = () => control(TESTIDS.warlordsOverview).querySelector("dd")!.textContent;
  expect(location()).toContain(first.name);
  await stop();
  expect(useFxStore.getState().marchReadout).toMatchObject({ stage: "moving", walked: 1 });
  expect(control(TESTIDS.seatRail).querySelector("[aria-current]")).toBeNull();
  expect(container.querySelector(`[data-testid="${TESTIDS.treasureTradeWaiting}"]`) === null).toBe(
    true,
  );
  expect(location()).toContain(first.name);
  await act(nextFrame);
  await clock.frames(MARCH.maxSegMs * 2);
  expect(location()).toContain(last.name);
  expect(control(TESTIDS.treasureTradeWaiting).textContent).toContain(last.name);
  expect(owner().getAttribute("aria-label")).toContain("当前行动");
  expect(controller.seatView.treasure).toBeNull();
});

it.each(["玩家详情", "牌库与弃牌"])("旁观席停留在%s，行人走到后城才看到拦停扣牌", async (page) => {
  const { clock, stop } = await observeInterception(false);
  if (page === "玩家详情") await click(TESTIDS.topbarOverview);
  else {
    await click(TESTIDS.settingsButton);
    await click(TESTIDS.settingsJinnangPiles);
  }
  const read = () =>
    page === "玩家详情"
      ? control(TESTIDS.warlordsHand(2)).textContent
      : control(TESTIDS.jinnangPiles).textContent;
  const before = read();
  await stop();
  expect(useFxStore.getState().marchReadout).toMatchObject({ stage: "moving", walked: 1 });
  expect(read()).toBe(before);
  await act(nextFrame);
  await clock.frames(MARCH.maxSegMs * 2);
  expect(read()).toContain(page === "玩家详情" ? "0" : "弃牌 2 张");
});

it.each(["合批", "拒售后"] as const)(
  "末席拦停%s守城收益达标，走完余段才亮牌，终榜接手时收牌",
  async (timing) => {
    const { clock, game, stop } = await observeInterception(timing);
    await stop();
    expect(game.phase).toBe("GameOver");
    const cards = () => document.querySelector("[data-stage=stopped]");
    expect(cards()).toBeNull();
    await act(nextFrame);
    await clock.frames(MARCH.maxSegMs * 2);
    expect(cards()?.getAttribute("aria-label")).toBe(`${game.players[2].guohao}打出半路杀出`);
    await clock.advance(PUBLIC_CARDS.enterMs + PUBLIC_CARDS.readMs);
    expect(control(SCROLL_TESTIDS.victoryRestart).disabled).toBe(false);
    expect(cards()).toBeNull();
  },
);

it("拦检时展开行军，放行后续行经过己城，原明细到达时才揭晓落点", async () => {
  const authority = playingAuthority(2, ["甲", "乙", "丙"]);
  armPhase(authority, { activeIndex: 0, turnPhase: "Roll" });
  const [from, , stop, own, , , end] = unownedRoute(authority, 7);
  placePlayer(authority, 0, from.index);
  grantProperty(authority, 2, stop.propertyId, 1);
  grantProperty(authority, 0, own.propertyId, 1);
  giveJinnang(authority, 2, ["半路杀出"]);
  pinDice(authority, "march", [6]);
  const { clock, deliver } = await mountSettlement(authority, { withBroadcast: true });
  authority.submitCommand({ type: "rollAndMove" });
  await deliver(authority.gameEvents);
  await click(TESTIDS.pileBroadcast);
  const row = Array.from(
    container.querySelectorAll<HTMLButtonElement>('[aria-label="最近回合播报"] button'),
  ).find((entry) => entry.textContent.includes("掷骰"))!;
  await act(async () => row.click());
  const detail = () => document.getElementById(row.getAttribute("aria-controls")!)!.textContent;
  expect(detail()).toContain("计划 6 格");
  expect(useFxStore.getState().marchReadout).toMatchObject({ stage: "inspection", walked: 2 });
  authority.submitCommand({ type: "respondReaction", seat: 2, use: false });
  await deliver(authority.gameEvents);
  expect(detail()).not.toContain(end.name);
  expect(detail()).not.toContain(own.name);
  await act(async () => nextFrame());
  await clock.frames(MARCH.maxSegMs);
  expect(useFxStore.getState().marchReadout).toMatchObject({ stage: "moving", walked: 3 });
  expect(detail()).not.toContain(own.name);
  expect(detail()).not.toContain(end.name);
  for (let step = 4; step <= 6; step++) await clock.frames(MARCH.maxSegMs);
  expect(detail()).toContain(`已行 6 格 · ${end.name}`);
  expect(detail()).not.toContain("摸");
  const status = container.querySelector('[aria-label="事件播报"][role="status"]');
  expect(status?.textContent).toContain(`到达${end.name}`);
});

function playMarchOrder(authority: GameEngine, seat: number) {
  armPhase(authority, { activeIndex: seat, turnPhase: "AwaitingJinnang" });
  giveJinnang(authority, seat, ["急行令"]);
  expect(authority.submitCommand({ type: "useJinnang", cardId: "急行令" })).toBeUndefined();
}

it("访客翻查三类资源时原骰和急行令随棋子计步，落地后在珍宝页读出拒售", async () => {
  const authority = playingAuthority(2, ["甲", "乙", "丙"]);
  const visitor = 1;
  const owner = authority.players[0];
  const capital = authority.board.at(owner.capitalIndex);
  playMarchOrder(authority, visitor);
  placePlayer(authority, visitor, authority.board.at(capital.index - 6).index);
  pinDice(authority, "march", [4]);
  const { deliver, clock } = await mountSettlement(authority, { withBroadcast: true });
  await click(TESTIDS.jinnangToggle);
  authority.submitCommand({ type: "rollAndMove" });
  await deliver(authority.gameEvents);
  const waiting = () => control(TESTIDS.treasureTradeWaiting).textContent;
  await act(async () => nextFrame());
  const progress = () => container.querySelector('[aria-label="行军进度"]')?.textContent;
  const tabs = [TESTIDS.jinnangToggle, TESTIDS.pileTreasures, TESTIDS.pileSkills];
  for (const [index, tab] of tabs.entries()) {
    await click(tab);
    await clock.frames(MARCH.maxSegMs);
    expect(progress()).toContain(`${index + 1}/6`);
    expect(progress()).toMatch(/骰 4.*急行令\+2/);
    expect(progress()).not.toContain(capital.name);
    expect(control(tab).getAttribute("aria-selected")).toBe("true");
    expect(container.querySelector('[aria-label="事件播报"]')?.textContent).toBeUndefined();
    expect(container.querySelector('[aria-label="最近回合播报"]')?.textContent).toBeUndefined();
    expect(container.textContent).not.toContain("决定是否交易");
  }
  await click(TESTIDS.pileBroadcast);
  expect(waiting()).toContain("3/6");
  expect(waiting()).toContain("骰 4+2");
  expect(waiting()).toContain(owner.guohao);
  expect(waiting()).toContain(`前往${capital.name}`);
  for (let step = 4; step <= 6; step++) {
    await clock.frames(MARCH.maxSegMs);
    expect(waiting()).toContain(`${step}/6`);
  }
  await clock.advance(FX.marchArrivalMs);
  expect(waiting()).toContain(`到达${capital.name}`);
  expect(waiting()).toContain("6/6");
  await click(TESTIDS.pileTreasures);
  expect(progress()).toContain(capital.name);
  expect(progress()).toContain("6/6");
  authority.submitCommand({ type: "resolveTreasureOwner", action: { type: "skip" } });
  await deliver(authority.gameEvents);
  expectNoBroadcast();
  expect(liveNotices(owner.guohao, capital.name, "不交易")).toHaveLength(1);
  await click(TESTIDS.pileBroadcast);
  expect(container.querySelector(`[data-testid="${TESTIDS.treasureTradeWaiting}"]`)).toBeNull();
});

it("旁观席在汉中购地时归座，资源页还原原骰三点和急行令的两格", async () => {
  const authority = playingAuthority(2, ["甲", "乙", "丙"]);
  playMarchOrder(authority, 2);
  placePlayer(authority, 2, authority.tileIndexOfProperty("prop-xiapi"));
  pinDice(authority, "march", [3]);
  expect(authority.submitCommand({ type: "rollAndMove" })).toBeUndefined();
  expect(authority.pendingLand?.propertyId).toBe("prop-hanzhong");
  const { sounds } = await mountSettlement(authority);
  await click(TESTIDS.pileTreasures);
  expect(container.querySelector('[aria-label="行军进度"]')?.textContent).toMatch(
    /骰 3.*5\/5.*汉中.*急行令\+2/,
  );
  expect(sounds).not.toContain("diceLand");
});

it("第三席在掷骰前断线，城主尚未应答时归座恢复本次原骰、计划和已行步数", async () => {
  const authority = playingAuthority(2, ["甲", "乙", "丙"]);
  const owner = authority.players[0];
  const visitor = 2;
  playMarchOrder(authority, visitor);
  placePlayer(authority, visitor, owner.capitalIndex - 6);
  pinDice(authority, "march", [4]);
  const { socket, summary } = await mountSettlement(authority, { withBroadcast: true });
  act(() => socket.disconnect());
  authority.submitCommand({ type: "rollAndMove" });
  await click(TESTIDS.connectionRetry);
  await act(async () => {
    sockets[1].open();
    sockets[1].receive(summary());
  });
  expectNoBroadcast();
  const waitingForOwner = () => liveNotices(owner.guohao, "交易");
  const notice = waitingForOwner();
  expect(notice).toHaveLength(1);
  expect(notice[0].textContent).toContain(authority.board.at(owner.capitalIndex).name);
  expect(notice[0].textContent).not.toContain("两");
  await click(TESTIDS.pileBroadcast);
  expect(waitingForOwner()).toHaveLength(1);
  expect(waitingForOwner()[0]).toBe(notice[0]);
  const waiting = control(TESTIDS.treasureTradeWaiting).textContent;
  expect(waiting).toContain("6/6");
  expect(waiting).toContain("骰 4+2");
  await click(TESTIDS.pileSkills);
  const progress = container.querySelector('[aria-label="行军进度"]')?.textContent;
  expect(progress).toMatch(/骰 4.*6\/6.*急行令\+2/);
  expect(progress).toContain(authority.board.at(owner.capitalIndex).name);
  expect(useFxStore.getState().marching.size).toBe(0);
});

it.each(["合批", "途中报价"])("第三席看完访客行军，归座留住读数（%s）", async (stage) => {
  const authority = playingAuthority(2, ["甲", "乙", "丙"]);
  const owner = authority.players[0];
  const visitor = 2;
  armPhase(authority, { activeIndex: visitor, turnPhase: "Roll" });
  placePlayer(authority, visitor, owner.capitalIndex - 6);
  setCash(authority, visitor, 40);
  pinDice(authority, "march", [6]);
  const { deliver, clock, socket, summary } = await mountSettlement(authority, {
    withBroadcast: true,
  });
  await click(TESTIDS.pileBroadcast);
  const waiting = () => control(TESTIDS.treasureTradeWaiting).textContent;
  authority.submitCommand({ type: "rollAndMove" });
  const march = [...authority.gameEvents];
  const walked = stage === "合批" ? 0 : 1;
  if (stage === "途中报价") {
    await deliver(march);
    expect(control(TESTIDS.topbarOverview).textContent).toContain(
      authority.players[visitor].guohao,
    );
    expect(control(TESTIDS.topbarOverview).getAttribute("aria-label")).toContain(
      `当前行动，${owner.guohao}`,
    );
    await click(TESTIDS.seatLocate(1));
    expect(control(TESTIDS.seatLocate(visitor)).getAttribute("aria-label")).toContain("当前回合");
    expect(control(TESTIDS.seatLocate(0)).getAttribute("aria-current")).toBe("true");
    expect(control(TESTIDS.seatLocateCancel).getAttribute("aria-label")).toContain(
      `当前行动，${owner.guohao}`,
    );
    await act(async () => nextFrame());
    await clock.frames(MARCH.maxSegMs);
    expect(waiting()).toContain("1/6");
  }
  authority.submitCommand({
    type: "resolveTreasureOwner",
    action: { type: "fair", treasureId: owner.treasures[0].id },
  });
  const quote = authority.gameEvents;
  await deliver(stage === "合批" ? [...march, ...quote] : quote);
  // 进入清算时还会收到校准摘要，两个入口都只向欠款席交还操作。
  await act(async () => socket.receive(summary()));
  expect(controller.seatView.bankruptcy).toBeNull();
  if (stage === "途中报价") {
    expect(control(TESTIDS.seatLocateCancel).getAttribute("aria-label")).toContain(
      `当前行动，${authority.players[visitor].guohao}`,
    );
    await click(TESTIDS.seatLocateCancel);
  }
  expect(control(TESTIDS.topbarOverview).textContent).toContain(authority.players[visitor].guohao);
  expect(control(TESTIDS.seatLocate(visitor)).getAttribute("aria-current")).toBe("true");
  expect(waiting()).toContain(`待付${owner.guohao} 100 两`);
  expect(waiting()).not.toContain("已升至");
  expect(waiting()).toContain(`${walked}/6`);
  await act(async () => nextFrame());
  for (let step = walked + 1; step <= 6; step++) {
    await clock.frames(MARCH.maxSegMs);
    expect(waiting()).toContain(`${step}/6`);
  }
  expect(useFxStore.getState().marchArrival).toMatchObject({
    seat: visitor,
    tileIndex: owner.capitalIndex,
  });
  act(() => socket.disconnect());
  await click(TESTIDS.connectionRetry);
  await act(async () => {
    sockets[1].open();
    sockets[1].receive(summary());
  });
  expect(waiting()).toContain("6/6");
  expect(waiting()).toContain(`待付${owner.guohao} 100 两`);
  expect(waiting()).toContain("已升至二级");
  expect(useFxStore.getState().marching.size).toBe(0);
});

it("清算断线和校准保留草选，拒绝后可重试，卷轴区分提交中和已受理", async () => {
  const { GameScreen } = await import("@app/screens/game/GameScreen");
  const authority = playingAuthority(2, ["甲", "乙"]);
  const [start, city] = unownedRoute(authority, 2);
  const bread = createTreasureDeck().find(({ name }) => name === "胡饼")!;
  const hu = authority.treasureDeck.find(({ name }) => name === "小斛")!;
  armPhase(authority, { activeIndex: 1, turnPhase: "Roll" });
  placePlayer(authority, 1, start.index);
  grantProperty(authority, 0, city.propertyId, 2);
  giveTreasure(authority, 0, [bread]);
  giveTreasure(authority, 1, [hu]);
  setCash(authority, 1, 40);
  pinDice(authority, "march", [1]);
  authority.submitCommand({ type: "rollAndMove" });
  authority.submitCommand({
    type: "resolveTreasureOwner",
    action: { type: "fair", treasureId: bread.id },
  });
  const summary = {
    type: "snapshot" as const,
    ...ROOM,
    seatCount: authority.players.length,
    ...projectSeatSummary(authority, 1),
    started: true,
    decisionPoint: "清算一",
    decisionOptions: bankruptcyDecisionOf(authority),
  };
  await controller.joinRoom(ROOM.roomId);
  await act(async () => {
    sockets[0].open();
    sockets[0].receive(summary);
    root = createRoot(container);
    root.render(<GameScreen />);
  });

  const account = () => control(SCROLL_TESTIDS.bankruptcyDebt).textContent;
  expect(document.activeElement === control(SCROLL_TESTIDS.scrollTitle)).toBe(true);
  expect(account()).toMatch(/应付.*100 两.*胡饼托管中.*已升至三级.*现银 40 两.*缺口 60 两/);
  const treasureTab = [
    ...control(SCROLL_TESTIDS.bankruptcyScroll).querySelectorAll('[role="tab"]'),
  ].find((tab) => tab.textContent === "珍宝");
  if (treasureTab === undefined) throw new Error("清算缺少珍宝分类");
  await act(async () => treasureTab.dispatchEvent(new MouseEvent("click", { bubbles: true })));
  const asset = SCROLL_TESTIDS.bankruptcyAsset("treasure", "hu");
  const viewport = () => control(asset).closest<HTMLElement>('[data-slot="scroll-area-viewport"]');
  await click(asset);
  const originalViewport = viewport();
  if (originalViewport === null) throw new Error("清算没有可滚动正文");
  originalViewport.scrollTop = 32;
  expect(control(SCROLL_TESTIDS.bankruptcyConfirm).disabled).toBe(false);

  await click(SCROLL_TESTIDS.bankruptcyConfirm);
  const sent = sockets[0].sent.at(-1);
  if (sent === undefined) throw new Error("客户端未发送清算提交");
  expect(sent.submission.cmd.type).toBe("confirmBankruptcySettle");
  expect(viewport()).toBe(originalViewport);
  expect(control(SCROLL_TESTIDS.bankruptcyConfirm).disabled).toBe(true);
  const receipt = () =>
    control(SCROLL_TESTIDS.bankruptcyScroll).querySelector('[aria-live="polite"]')?.textContent;
  expect(receipt()).toBe("正在提交…");
  expect(document.body.textContent.match(/正在提交/g)).toHaveLength(1);

  act(() => sockets[0].disconnect());
  expect(viewport()).toBe(originalViewport);
  expect(control(SCROLL_TESTIDS.bankruptcyConfirm).disabled).toBe(true);
  expect(control(TESTIDS.connectionBanner).textContent).toContain("操作待确认");
  await click(TESTIDS.connectionRetry);
  act(() => {
    sockets[1].open();
    sockets[1].lobby({ ...ROOM, started: true });
  });
  expect(control<HTMLElement>(TESTIDS.connectionBanner).getAttribute("aria-modal")).toBe("true");
  expect(control<HTMLElement>(TESTIDS.connectionBanner).textContent).toContain("正在同步棋局");
  expect(controller.sessionReady).toBe(false);
  expect(controller.seatView.bankruptcy?.selected).toEqual([{ kind: "treasure", id: hu.id }]);

  await act(async () => sockets[1].receive(summary));
  expect(document.querySelector(`[data-testid="${TESTIDS.connectionBanner}"]`)).toBeNull();
  expect(account()).toMatch(/胡饼托管中.*已升至三级/);
  expect(viewport()?.scrollTop).toBe(32);
  expect(sockets[1].sent).toEqual([sent]);
  expect(control(SCROLL_TESTIDS.bankruptcyConfirm).disabled).toBe(true);
  await act(async () =>
    sockets[1].receive({
      type: "submissionResult",
      submissionId: sent.submission.submissionId,
      outcome: "rejected",
      reasonCode: "invalidCandidate",
      reason: "所选资产暂不可用",
    }),
  );
  expect(viewport()).toBe(originalViewport);
  expect(control(SCROLL_TESTIDS.bankruptcyConfirm).disabled).toBe(false);
  expect(receipt()).not.toBe("正在提交…");
  const scroll = control(SCROLL_TESTIDS.bankruptcyScroll);
  expect(scroll.querySelector('[role="alert"]')?.textContent).toBe("所选资产暂不可用");
  expect(document.body.textContent.match(/所选资产暂不可用/g)).toHaveLength(1);
  await click(SCROLL_TESTIDS.bankruptcyConfirm);
  expect(document.body.textContent).not.toContain("所选资产暂不可用");
  const retry = sockets[1].sent.at(-1)!.submission;
  expect(retry.submissionId).not.toBe(sent.submission.submissionId);
  await act(async () =>
    sockets[1].receive({
      type: "submissionResult",
      submissionId: retry.submissionId,
      outcome: "accepted",
    }),
  );
  expect(receipt()).toBe("已受理，等待结算");
  expect(document.body.textContent.match(/已受理/g)).toHaveLength(1);
  expect(control(SCROLL_TESTIDS.bankruptcyConfirm).disabled).toBe(true);
});

it("原座重连保留同窗撤选和改选的牌位，重开沿用原截止，换牌后撤下旧详情与草选", async () => {
  const { GameScreen } = await import("@app/screens/game/GameScreen");
  const authority = startAuthority();
  while (authority.phase === "Setup") {
    const result = authority.pickCapital(
      authority.currentSetupPlayerIndex,
      authority.offeredCapitals[0],
    );
    if (!result.ok) throw new Error(`选都失败 ${result.reason}`);
  }
  armPhase(authority, { turnPhase: "AwaitingJinnang", activeIndex: 0 });
  giveJinnang(authority, 0, ["横征暴敛"]);
  giveJinnang(authority, 1, ["识破诡计", "冲车", "识破诡计"]);
  await controller.joinRoom(ROOM.roomId);
  const clock = installControlledClock({ monotonic: true });
  connectionClock = clock;
  const sounds = recordAudio();
  const reminders = () =>
    sounds.filter((sound) => sound === "reactionOpen" || sound === "reactionTick");
  const snapshot = (): Extract<ServerMsg, { type: "snapshot" }> => ({
    type: "snapshot",
    decisionPoint: authority.pendingReaction ? `window/${authority.pendingReaction.seq}/1` : null,
    ...ROOM,
    seatCount: authority.players.length,
    ...projectSeatSummary(authority, 1),
    decisionOptions:
      authority.pendingReaction === null ? undefined : reactionChoicesForSeat(authority, 1),
    started: true,
  });
  await act(async () => {
    sockets[0].open();
    sockets[0].receive(snapshot());
    root = createRoot(container);
    root.render(<GameScreen />);
  });
  authority.submitCommand({ type: "useJinnang", cardId: "横征暴敛" });
  const seq = authority.pendingReaction?.seq;
  if (seq === undefined) throw new Error("权威未开反应窗");
  const timing = (remainingMs: number) => ({ seq, remainingMs });
  act(() => {
    sockets[0].receive({
      ...seatEventBatch(authority, 1),
      reactionTiming: timing(5000),
    });
    sockets[0].receive({ ...snapshot(), reactionTiming: timing(25000) });
  });
  expect(useGameStore.getState().reactionDeadlineAt).toBe(5000);
  expect(reminders()).toEqual(["reactionOpen"]);
  expect(controller.seatView.reaction?.selectedCard?.handIndex).toBe(0);
  const chooseReaction = (card: string) =>
    act(async () =>
      control(TESTIDS.reactionHand)
        .querySelector<HTMLButtonElement>(`[data-testid="${TESTIDS.jinnangCard(card)}"]`)!
        .click(),
    );
  await chooseReaction("识破诡计");
  expect(sockets[0].sent).toEqual([]);
  await click(TESTIDS.reactionMinimize);
  expect(control(TESTIDS.reactionTimer).textContent).toBe("5");
  await clock.advance(1000);
  act(() => sockets[0].disconnect());
  act(() => {
    controller.reconnect();
    sockets[1].open();
    sockets[1].receive({ ...snapshot(), reactionTiming: timing(9000) });
  });
  expect(useGameStore.getState().reactionDeadlineAt).toBe(5000);
  expect(document.querySelector(`[data-testid="${TESTIDS.reactionBanner}"]`)).toBeNull();
  expect(control(TESTIDS.reactionTimer).textContent).toBe("4");
  // 同一问已读过，暂收与归座只还原入口，仍可主动核对来牌。
  expect(control(TESTIDS.reactionEntry).textContent).toContain("横征暴敛");
  expect(liveNotices("横征暴敛")).toHaveLength(0);
  await click(TESTIDS.reactionEntry);
  expect(control(TESTIDS.reactionDecline).disabled).toBe(false);
  expect(control(TESTIDS.reactionConfirm).disabled).toBe(true);
  expect(controller.seatView.reaction?.selectedCard).toBeNull();
  expect(control(TESTIDS.reactionTimer).textContent).toBe("4");
  const counter = () =>
    control(TESTIDS.reactionHand).querySelector<HTMLButtonElement>('[data-hand-index="2"]')!;
  await act(async () => counter().click());
  act(() => counter().focus());
  act(() => {
    sockets[1].disconnect();
    // WebView 将已禁用的牌移出焦点，弹窗此时没有可记忆的触发钮。
    counter().blur();
  });
  act(() => control(TESTIDS.connectionRetry).focus());
  await click(TESTIDS.connectionRetry);
  await act(async () => {
    sockets[2].open();
    sockets[2].receive({ ...snapshot(), reactionTiming: timing(4000) });
  });
  expect(document.activeElement === counter()).toBe(true);
  expect(controller.seatView.reaction?.selectedCard?.handIndex).toBe(2);
  expect(control(TESTIDS.reactionConfirm).disabled).toBe(false);
  await chooseReaction("冲车");
  expect(control(TESTIDS.jinnangDetail).contains(control(TESTIDS.reactionEntry))).toBe(true);
  giveJinnang(authority, 1, ["军情密探", "识破诡计"]);
  act(() => sockets[2].receive({ ...snapshot(), reactionTiming: timing(4000) }));
  expect(document.querySelector(`[data-testid="${TESTIDS.jinnangDetail}"]`) === null).toBe(true);
  expect(control(TESTIDS.reactionConfirm).disabled).toBe(true);
  await chooseReaction("识破诡计");
  expect(controller.seatView.reaction?.selectedCard?.handIndex).toBe(1);
  await clock.advance(999);
  expect(reminders()).toEqual(["reactionOpen"]);
  await clock.advance(1);
  expect(reminders()).toEqual(["reactionOpen", "reactionTick"]);
  await clock.advance(2500);
  expect(reminders()).toEqual(["reactionOpen", "reactionTick"]);
});

it("联机大厅使用地图默认值，开局接受后等待权威首份棋局切屏", async () => {
  const createRequests: unknown[] = [];
  const startRequests: unknown[] = [];
  const response = Promise.withResolvers<Response>();
  await mountLobby((path, body) => {
    switch (path) {
      case "/room/new":
        createRequests.push(body);
        return Response.json({ ...ROOM, ok: true, seat: 0, seatToken: "host-seat", mapId: null });
      case "/room/start":
        startRequests.push(body);
        return response.promise;
      default:
        throw new Error(`未布置的大厅请求 ${path}`);
    }
  });

  for (let i = 0; i < 4; i++) await click(`${LID.seatCount}-minus`);
  await click(LID.create);
  expect(createRequests).toEqual([{ seats: 2 }]);
  expect(container.textContent).toContain("目标身价按地图默认");
  await act(async () => sockets[0]!.open());
  await act(async () => sockets[0]!.lobby(ROOM));
  expect(container.textContent).toContain(`地图默认 ${guanzhongData.targetNetWorth} 两`);

  await click(LID.start);
  expect(startRequests).toEqual([
    { roomId: ROOM.roomId, seatToken: "host-seat", connectionToken: sockets[0].connectionToken },
  ]);
  expect(container.textContent).toContain("正在开局…");
  await act(async () => response.resolve(Response.json({ ok: true })));
  expect(container.textContent).toContain("正在同步棋局…");
  expect(control(LID.start).disabled).toBe(true);
  expect(control(LID.roomCode).disabled).toBe(true);
  expect(control(LID.leave).disabled).toBe(true);
  expect(control(LID.roomCode).textContent).toBe(ROOM.roomId);
  expect(useGameStore.getState().screen).toBe("lobby");

  act(() => sockets[0]!.disconnect());
  expect(container.textContent).toContain("自动重连失败");
  expect(container.textContent).not.toContain("正在同步棋局…");

  await click(TESTIDS.connectionExit);
  await click(SCROLL_TESTIDS.confirmCancel);
  expect(useNetStore.getState().roomId).toBe(ROOM.roomId);
  await click(TESTIDS.connectionRetry);
  act(() => {
    sockets[1]!.open();
    sockets[1]!.lobby({ ...ROOM, started: true });
  });
  expect(useGameStore.getState().screen).toBe("lobby");

  const authority = startAuthority();
  await act(async () => {
    sockets[1]!.receive({
      type: "snapshot",
      decisionPoint: null,
      ...ROOM,
      seatCount: authority.players.length,
      ...projectSeatSummary(authority, 0),
      started: true,
    });
  });
  expect(useGameStore.getState().screen).toBe("game");
});

it("入房校准后播放房间配乐，断线停音乐并提示重连失败", async () => {
  const { App } = await import("@app/App");
  const played: Array<{ element: HTMLMediaElement; src: string | null }> = [];
  using _play = spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (
    this: HTMLMediaElement,
  ) {
    played.push({ element: this, src: this.getAttribute("src") });
    return Promise.resolve();
  });
  let attempts = 0;
  await mountLobby(
    (path) => {
      if (path !== "/room/join") throw new Error(`未布置的大厅请求 ${path}`);
      attempts++;
      if (attempts === 1) return Response.json({ ok: false, error: "房间未找到" }, { status: 404 });
      return Response.json({ ...ROOM, ok: true, seat: 1, seatToken: "guest-seat" });
    },
    () => <App />,
  );
  await act(async () => {
    const input = control<HTMLInputElement>(LID.joinInput);
    input.value = ROOM.roomId;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => {
    control(LID.join).click();
    control(LID.join).click();
  });
  expect(attempts).toBe(1);
  expect(container.textContent).toContain("房间未找到");
  expect(played).toHaveLength(0);

  await click(LID.join);
  await act(async () => sockets[0]!.open());
  expect(played).toHaveLength(0);
  await act(async () => sockets[0]!.lobby(ROOM));
  await act(async () => sockets[0]!.lobby(ROOM));
  expect(container.textContent).not.toContain("房间未找到");
  expect(played.map(({ src }) => src)).toEqual([BACKGROUND_MUSIC_TRACKS.room]);
  const roomMusic = played[0].element;
  expect(roomMusic.loop).toBe(true);
  expect(roomMusic.volume).toBeCloseTo(0.07943, 5);
  using pauseRoomMusic = spyOn(roomMusic, "pause");

  act(() => sockets[0]!.disconnect());
  expect(container.textContent).toContain("自动重连失败");
  expect(pauseRoomMusic).toHaveBeenCalledTimes(1);
  expect(played.map(({ src }) => src)).toEqual([
    BACKGROUND_MUSIC_TRACKS.room,
    "/assets/audio/playback/reconnect-failure.ogg",
  ]);
  const previousScreenCue = played.at(-1)!.element;
  await act(async () => useGameStore.getState().setScreen("solo-setup"));
  expect(previousScreenCue.getAttribute("src")).toBeNull();
  expect(played.at(-1)!.src).toBe(BACKGROUND_MUSIC_TRACKS.home);
  expect(played.at(-1)!.element.volume).toBe(0.1);
});

it("来宾从入座回包核对房间目标，离线期间换图后归座仍使用自定义目标", async () => {
  const room = { ...ROOM, customTarget: 3900 };
  await mountLobby((path) => {
    if (path !== "/room/join") throw new Error(`意外请求 ${path}`);
    return Response.json({ ...room, ok: true, seat: 1, seatToken: "guest-seat" });
  });
  await act(async () => {
    await controller.joinRoom(ROOM.roomId);
  });
  expect(container.textContent).toContain("自定义目标 3900 两");
  await act(async () => {
    sockets[0].open();
    sockets[0].lobby(room);
    sockets[0].disconnect();
  });
  await click(TESTIDS.connectionRetry);
  await act(async () => {
    sockets[1].open();
    sockets[1].lobby({ ...room, mapId: "zhongyuan" });
  });
  expect(control(LID.mapName).textContent).toBe("中原争霸");
  expect(container.textContent).toContain("自定义目标 3900 两");
  expect(container.querySelector(`[data-testid="${LID.selectMap}"]`)).toBeNull();
});

it("自定义目标随建房请求提交，换图期间可复制，广播后复用预览的地图并保留目标", async () => {
  const createRequests: unknown[] = [];
  const mapRequests: unknown[] = [];
  const mapReply = Promise.withResolvers<Response>();
  const room = { ...ROOM, customTarget: 25000 };
  const waitingRoom = { ...room, mapId: null };
  await mountLobby((path, body) => {
    switch (path) {
      case "/room/new":
        createRequests.push(body);
        return Response.json({ ...waitingRoom, ok: true, seat: 0, seatToken: "host-seat" });
      case "/room/map":
        mapRequests.push(body);
        return mapRequests.length === 1 ? Response.json({ ok: true }) : mapReply.promise;
      default:
        throw new Error(`未布置的大厅请求 ${path}`);
    }
  });

  await click(LID.targetCustom);
  await act(async () => {
    const target = control<HTMLInputElement>(LID.target);
    target.value = "25000";
    target.dispatchEvent(new Event("input", { bubbles: true }));
  });
  for (let i = 0; i < 4; i++) await click(`${LID.seatCount}-minus`);
  await click(LID.create);
  expect(createRequests).toEqual([{ seats: 2, target: 25000 }]);
  await act(async () => {
    sockets[0]!.open();
    sockets[0]!.lobby(waitingRoom);
  });
  expect(container.textContent).toContain("自定义目标 25000 两");

  await click(LID.selectMap);
  await click(TID.mapItem("guanzhong"));
  await click(TID.mapConfirm);
  await act(async () => sockets[0]!.lobby(room));
  expect(control(LID.mapName).textContent).toBe("关中图");

  await click(LID.selectMap);
  await click(TID.mapItem("zhongyuan"));
  await click(TID.mapConfirm);
  expect(mapRequests).toEqual([
    {
      roomId: ROOM.roomId,
      seatToken: "host-seat",
      connectionToken: sockets[0].connectionToken,
      mapId: "guanzhong",
    },
    {
      roomId: ROOM.roomId,
      seatToken: "host-seat",
      connectionToken: sockets[0].connectionToken,
      mapId: "zhongyuan",
    },
  ]);
  await click(LID.roomCode);
  expect(await navigator.clipboard.readText()).toBe(ROOM.roomId);

  // 选图时已加载中原争霸。即便此时无法再取资源，广播也能直接切换棋盘。
  using _offline = spyOn(globalThis, "fetch").mockRejectedValue(new Error("地图资源不可用"));
  await act(async () => {
    sockets[0]!.lobby({ ...room, mapId: "zhongyuan" });
    mapReply.resolve(Response.json({ ok: true }));
  });
  expect(controller.mapId).toBe("zhongyuan");
  expect(control(LID.mapName).textContent).toBe("中原争霸");
  expect(container.textContent).toContain("自定义目标 25000 两");
});
