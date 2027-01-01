import { skillOptionId } from "@dafung/core/engine/choices";
import { afterAll, afterEach, aroundEach, beforeAll, expect, it, spyOn } from "bun:test";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { IDBObjectStore } from "fake-indexeddb";
import {
  getAudio,
  MediaAudioPlayer,
  setAudio,
  subscribeAudioPlayback,
  type AudioPlaybackEvent,
} from "@app/fx/audio";
import { loadArchivedGame } from "@app/gameLogArchive";
import { formatGameDiagnosticSummary } from "@app/game-diagnostic-summary";
import { BoundarySocket } from "./boundary-socket";
import { TESTIDS } from "@app/screens/game/testids";
import { SCROLL_TESTIDS } from "@app/screens/game/scroll/testids";
import { GAME_DIAG_TID } from "@app/screens/shared/testids";
import { useGameStore } from "@app/store/gameStore";
import { GameEngine } from "@dafung/core/engine/authority";
import { loadMap } from "@dafung/core/engine/board-loader";
import { createDice } from "@dafung/core/engine/dice";
import { armPhase, giveJinnang, pinDice, placePlayer, setCash } from "@dafung/core/engine/planter";
import { capitalChoiceOf } from "@dafung/core/engine/setup-flow";
import { reactionFrame } from "./seat-summary";
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { assembleGameLogDelta, projectSeatSummary } from "@dafung/core/room/seat-projection";
import { encodeDownlink, type ServerMsg } from "@dafung/core/protocol/wire";
import pkg from "../../package.json";
import rawGuanzhongData from "../../packages/core/maps/guanzhong.json";
import { unownedRoute } from "../city-route";
import { androidBack } from "./android-back";
import { installControlledClock } from "./controlled-clock";
import { ensureGameDom, releaseHappyDom } from "./happy-dom-register";
import { withIndexedDb } from "../infra/indexed-db";

aroundEach(withIndexedDb);

const MAP = loadMap(rawGuanzhongData);
const ROOM = {
  roomId: "DIAG",
  seatCount: 2,
  host: 0,
  mapId: "guanzhong",
  customTarget: null,
  started: true,
  seats: [0, 1].map((seat) => ({
    seat,
    kind: "human" as const,
    taken: true,
    online: true,
    autoPilot: false,
    guohao: null,
  })),
};
let OnlineController: (typeof import("@app/controllers/online"))["OnlineController"];
let setController: (typeof import("@app/controllers/registry"))["setController"];
let returnHome: (typeof import("@app/screens/shared/return-home"))["returnHome"];
let GameScreen: (typeof import("@app/screens/game/GameScreen"))["GameScreen"];
let originalFetch: typeof fetch;
let root: Root | null = null;
let container: HTMLDivElement | null = null;
let controlledClock: ReturnType<typeof installControlledClock> | null = null;

beforeAll(async () => {
  ensureGameDom();
  originalFetch = globalThis.fetch;
  globalThis.fetch = Object.assign(
    async (input: string | URL | Request) =>
      new URL(String(input)).pathname === "/health"
        ? Response.json({ ok: true, version: pkg.version })
        : Response.json({ ...ROOM, ok: true, seat: 1, seatToken: "seat-only-secret" }),
    { preconnect: originalFetch.preconnect },
  );
  localStorage.setItem("dafung.server-base", "http://diagnostics.test");
  ({ OnlineController } = await import("@app/controllers/online"));
  ({ setController } = await import("@app/controllers/registry"));
  ({ returnHome } = await import("@app/screens/shared/return-home"));
  ({ GameScreen } = await import("@app/screens/game/GameScreen"));
});

afterEach(() => {
  act(() => {
    returnHome();
    root?.unmount();
  });
  root = null;
  container?.remove();
  container = null;
  setAudio(null);
  useGameStore.getState().reset();
  controlledClock?.restore();
  controlledClock = null;
});

afterAll(async () => {
  localStorage.removeItem("dafung.server-base");
  globalThis.fetch = originalFetch;
  await Bun.sleep(0);
  await releaseHappyDom();
});

function startAuthority(): GameEngine {
  const engine = new GameEngine(MAP.board, MAP.catalog, createDice(2), {
    seats: [
      { name: "甲", isBot: false },
      { name: "乙", isBot: false },
    ],
    seed: 2,
    mapId: ROOM.mapId,
    targetNetWorth: MAP.targetNetWorth,
    startingCash: MAP.startingCash,
    startingTreasures: MAP.startingTreasures,
  });
  engine.beginCapitalSelection();
  return engine;
}

function snapshotOf(engine: GameEngine): Extract<ServerMsg, { type: "snapshot" }> {
  const capital = engine.phase === "Setup" && engine.currentSetupPlayerIndex === 1;
  const jinnang =
    engine.phase === "Playing" &&
    engine.turnPhase === "AwaitingJinnang" &&
    engine.decisionOwner === 1;
  const reaction = reactionFrame(engine, 1);
  return {
    type: "snapshot",
    ...ROOM,
    seatCount: engine.players.length,
    ...projectSeatSummary(engine, 1),
    decisionPoint: capital ? "test/capital/1" : jinnang ? "test/jinnang/1" : reaction.decisionPoint,
    decisionOptions: capital
      ? {
          kind: "pickCapital",
          options: engine.offeredCapitals.map((tileIndex) => {
            const option = capitalChoiceOf(engine, 1, tileIndex);
            if (!("tileIndex" in option)) throw new Error(option.reason);
            return option;
          }),
        }
      : jinnang
        ? { kind: "playJinnang" }
        : reaction.decisionOptions,
    reactionTiming: reaction.reactionTiming,
  };
}

async function join() {
  const sockets: BoundarySocket[] = [];
  const controller = new OnlineController(MAP, ROOM.mapId, {
    maxAttempts: 0,
    socketFactory: () => {
      const socket = new BoundarySocket();
      sockets.push(socket);
      return socket;
    },
  });
  setController(controller);
  await controller.joinRoom(ROOM.roomId);
  sockets[0]!.open();
  return { controller, sockets };
}

it("联机日志截止使用收包时钟，尾段和校准锚持续推进可信前缀", async () => {
  const authority = startAuthority();
  const { controller, sockets } = await join();
  const socket = sockets[0]!;
  const opening = snapshotOf(authority);
  const receivedAt = Date.now();
  const clock = spyOn(Date, "now").mockReturnValue(receivedAt);
  try {
    socket.receive(opening);
    expect((await loadArchivedGame(authority.gameId))?.log?.capturedAt).toBe(receivedAt);
    const pick = authority.pickCapital(
      authority.currentSetupPlayerIndex,
      authority.offeredCapitals[0],
    );
    expect(pick).toMatchObject({ ok: true });
    const logMessage = (offset: number, at: number) => {
      const { message } = assembleGameLogDelta(
        authority,
        { rawOffset: offset, publicOffset: offset },
        at,
      );
      if (message === null) throw new Error("缺少测试日志尾段");
      return message;
    };
    const tail = logMessage(opening.log.length, receivedAt - 500);
    clock.mockReturnValue(receivedAt + 10);
    socket.receive(tail);
    clock.mockReturnValue(receivedAt + 20);
    socket.receive(tail);
    const visibleLog = useGameStore.getState().snapshot;
    expect(visibleLog?.log).toEqual([...opening.log, ...tail.lines]);
    expect(visibleLog?.logCount).toBe(tail.offset + tail.lines.length);
    authority.logRoomEvent("离线记录", '{"type":"offline","seat":0}');
    authority.logRoomEvent("原座恢复记录", '{"type":"online","seat":0}');
    const end = tail.offset + tail.lines.length;
    socket.receive(logMessage(end + 1, Date.now()));
    socket.receive(logMessage(end, Date.now()));
    const beforeRejoin = await loadArchivedGame(authority.gameId);
    expect(beforeRejoin?.log?.lines).toHaveLength(end);
    expect(beforeRejoin?.log?.capturedAt).toBe(receivedAt + 10);

    socket.disconnect();
    controller.reconnect();
    const rejoined = sockets[1]!;
    rejoined.open();
    clock.mockReturnValue(receivedAt + 30);
    rejoined.receive(snapshotOf(authority));
    authority.logRoomEvent("托管记录", '{"type":"autopilot","seat":0,"on":true}');
    const afterRejoin = logMessage(authority.log.length - 1, receivedAt - 50);
    clock.mockReturnValue(receivedAt + 40);
    rejoined.receive(afterRejoin);
    returnHome();

    const game = await loadArchivedGame(authority.gameId);
    const complete = JSON.parse(encodeDownlink(snapshotOf(authority))) as typeof opening;
    expect(game).toMatchObject({
      mode: "online",
      mapId: ROOM.mapId,
      log: { capturedAt: receivedAt + 40, lines: complete.log },
    });
  } finally {
    clock.mockRestore();
  }
});

function GameRoute({ preparing = false }: { preparing?: boolean }) {
  return useGameStore((state) => state.screen) === "game" ? (
    <GameScreen preparing={preparing} />
  ) : null;
}

function mountGame(preparing = false): void {
  container = document.createElement("div");
  document.body.append(container);
  act(() => {
    root = createRoot(container!);
    root.render(
      <StrictMode>
        <GameRoute preparing={preparing} />
      </StrictMode>,
    );
  });
}

function clickTestId(testId: string): void {
  const button = document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
  if (button === null) throw new Error(`缺少操作入口 ${testId}`);
  button.click();
}

it("切入沙盘即开采，懒加载前后的首屏与同页下一局分开归档", async () => {
  const { checkpointGameDiagnostics, watchGameEntry } = await import("@app/game-diagnostics");
  const watch = watchGameEntry(pkg.version);
  try {
    const authority = startAuthority();
    const { sockets } = await join();
    sockets[0]!.receive(snapshotOf(authority));
    await checkpointGameDiagnostics(authority.gameId);
    const pending = (await loadArchivedGame(authority.gameId))!.capture!.perf!.opening!;
    expect(pending.mountedAt).toBeUndefined();
    expect(pending.decision).toBeUndefined();
    mountGame();
    act(() => returnHome());
    const before = (await loadArchivedGame(authority.gameId))!.capture!.perf!.opening!;
    expect(before.enteredAt).toBe(pending.enteredAt);
    expect(before.mountedAt!).toBeGreaterThanOrEqual(pending.enteredAt);
    const next = startAuthority();
    const rejoined = await join();
    act(() => rejoined.sockets[0]!.receive(snapshotOf(next)));
    await checkpointGameDiagnostics(next.gameId);
    const after = (await loadArchivedGame(next.gameId))!.capture!.perf!.opening!;
    expect(after.entry).toBe("again");
    expect(after.enteredAt).toBeGreaterThanOrEqual(before.mountedAt!);
  } finally {
    watch();
  }
});

it("单机确认选都的命令、快照复制与电脑首步在下一步配速前分别入窗", async () => {
  const { checkpointGameDiagnostics } = await import("@app/game-diagnostics");
  const { LocalController } = await import("@app/controllers/local");
  const { latestWorkerClock } = await import("@app/net/worker-clock");
  const controller = new LocalController(MAP, {
    seats: [
      { name: "玩家1", isBot: false, guohao: "魏" },
      { name: "玩家2", isBot: true },
      { name: "玩家3", isBot: true },
    ],
    seed: 1,
    mapId: "guanzhong",
  });
  setController(controller);
  latestWorkerClock()!.pause();
  useGameStore.getState().setScreen("game");
  mountGame();
  const { gameId } = controller.seatSnapshot!;
  const { tileIndex } = controller.seatView.capital!.options[0];
  act(() => {
    controller.dispatchIntent({ type: "selectCapital", tileIndex });
    expect(controller.dispatchIntent({ type: "confirm" }).status).toBe("submitted");
  });
  await act(async () => checkpointGameDiagnostics(gameId));
  const { work } = (await loadArchivedGame(gameId))!.capture!.perf!.opening!;
  expect(work).toMatchObject({
    localCommand: { count: 1 },
    snapshotCopy: { count: 1 },
    botDecision: { count: 1 },
  });
  const command = work.localCommand!;
  expect(work.snapshotCopy!.startTime).toBeGreaterThanOrEqual(command.startTime);
  expect(work.botDecision!.startTime).toBeGreaterThanOrEqual(command.startTime + command.duration);
});

it("卸载诊断观察时归档，正在播放的演出音效继续响", async () => {
  using _play = spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
  setAudio(new MediaAudioPlayer({ preload: false }));
  const authority = startAuthority();
  const { sockets } = await join();
  sockets[0]!.receive(snapshotOf(authority));
  mountGame();
  const playback: AudioPlaybackEvent[] = [];
  const unsubscribe = subscribeAudioPlayback((event) => {
    if (event.sound === "cityHit") playback.push(event);
  });
  try {
    await act(async () => getAudio().play("cityHit"));
    await act(async () => root!.unmount());
    root = null;

    expect(playback).toEqual([expect.objectContaining({ kind: "start" })]);
    const capture = (await loadArchivedGame(authority.gameId))?.capture;
    expect(capture?.perf?.stoppedAt).toBeNumber();
    expect(capture?.timeline?.events).toContainEqual(
      expect.objectContaining({ kind: "audio", sound: "cityHit", stage: "start" }),
    );
  } finally {
    unsubscribe();
  }
});

function startReaction(authority: GameEngine) {
  while (authority.phase === "Setup") {
    expect(
      authority.pickCapital(authority.currentSetupPlayerIndex, authority.offeredCapitals[0]).ok,
    ).toBe(true);
  }
  giveJinnang(authority, 0, ["横征暴敛", "半路杀出"]);
  giveJinnang(authority, 1, ["识破诡计", "兵粮寸断"]);
  armPhase(authority, { turnPhase: "AwaitingJinnang", activeIndex: 0 });
  authority.submitCommand({ type: "useJinnang", cardId: "横征暴敛" });
  const pending = authority.pendingReaction;
  if (pending == null) throw new Error("布场缺少挂起的反应窗");
  return pending;
}

it("选都与反应窗的现场记录本座可执行选项", async () => {
  const { checkpointGameDiagnostics } = await import("@app/game-diagnostics");
  const authority = startAuthority();
  if (authority.currentSetupPlayerIndex !== 1) {
    expect(authority.pickCapital(0, authority.offeredCapitals[0]).ok).toBe(true);
  }
  const { sockets } = await join();
  const socket = sockets[0]!;
  socket.receive(snapshotOf(authority));
  mountGame(true);
  await checkpointGameDiagnostics(authority.gameId);
  const preparing = (await loadArchivedGame(authority.gameId))?.capture?.perf?.opening;
  expect(preparing?.enteredAt).toBeNumber();
  expect(preparing?.revealedAt).toBeUndefined();
  expect(preparing?.decision).toBeUndefined();
  act(() =>
    root!.render(
      <StrictMode>
        <GameRoute />
      </StrictMode>,
    ),
  );
  await checkpointGameDiagnostics(authority.gameId);
  expect((await loadArchivedGame(authority.gameId))?.capture?.client).toMatchObject({
    setupPhase: "PickCapital",
    activeIndex: 0,
    decisionOwner: 1,
    seat: 1,
    capitalChoices: authority.offeredCapitals,
    lastLandOutcomeKind: null,
    lastLandOutcomeProperty: null,
  });
  const city = document.querySelector(TESTIDS.city(authority.offeredCapitals[0]));
  if (city === null) throw new Error("缺少选都候选城");
  act(() => city.dispatchEvent(new MouseEvent("click", { bubbles: true })));
  const confirmCapital = () =>
    document.querySelector<HTMLButtonElement>(`[data-testid="${TESTIDS.confirmCapitalOk}"]`);
  expect(confirmCapital()?.disabled).toBe(false);
  act(() => clickTestId(TESTIDS.capitalCandidate(authority.offeredCapitals[0])));
  expect(confirmCapital()?.disabled).toBe(true);
  await checkpointGameDiagnostics(authority.gameId);
  const selection = (await loadArchivedGame(authority.gameId))!.capture!;
  const opening = selection.perf!.opening!;
  expect(opening.enteredAt).toBe(preparing!.enteredAt);
  expect(opening.revealedAt!).toBeGreaterThanOrEqual(opening.enteredAt);
  expect(opening.candidatesAt!).toBeGreaterThanOrEqual(opening.revealedAt!);
  expect(opening.decision?.kind).toBe("pickCapital");
  expect(opening.decision!.at).toBeGreaterThanOrEqual(opening.candidatesAt!);
  expect(opening.selectedAt!).toBeGreaterThanOrEqual(opening.decision!.at);
  expect(opening.work.gameCommitWait?.count).toBeGreaterThan(1);
  expect(opening.work.localCommand).toBeUndefined();
  const capitalTimeline = selection.timeline;
  expect(
    capitalTimeline?.events.flatMap((event) =>
      event.kind === "state" && event.changes.controls
        ? [event.changes.controls.decisionScroll]
        : [],
    ),
  ).toEqual(["hidden", "available", "hidden"]);

  startReaction(authority);
  act(() => socket.receive(snapshotOf(authority)));
  const decline = () =>
    document.querySelector<HTMLButtonElement>(`[data-testid="${TESTIDS.reactionDecline}"]`);
  expect(decline()?.disabled).toBe(false);
  await act(async () => checkpointGameDiagnostics(authority.gameId));
  const client = (await loadArchivedGame(authority.gameId))?.capture?.client;
  expect(client).toMatchObject({
    turnPhase: "AwaitingReaction",
    seat: 1,
    capitalChoices: null,
    reaction: {
      kind: "jinnang",
      asked: true,
      answered: false,
      muted: false,
      playable: ["识破诡计"],
      canDecline: true,
    },
  });
  expect(JSON.stringify(client)).not.toContain("半路杀出");
  expect(JSON.stringify(client)).not.toContain("兵粮寸断");

  act(() => socket.receive(snapshotOf(authority)));
  await act(async () => clickTestId(TESTIDS.reactionMute));
  expect(decline()).toBeNull();
  await checkpointGameDiagnostics(authority.gameId);
  const capture = (await loadArchivedGame(authority.gameId))?.capture;
  expect(capture?.perf?.opening?.decision).toEqual(opening.decision);
  expect(capture?.perf?.opening?.work.boardOccupancy?.count).toBeGreaterThan(0);
  expect(capture?.client).toMatchObject({
    pending: true,
    reaction: { asked: true, muted: true, playable: [], canDecline: false },
  });
  const timeline = capture?.timeline;
  expect(timeline).toMatchObject({
    timeOrigin: capture?.perf?.timeOrigin,
    baseline: {
      state: { turn: { phase: "Setup", decisionOwner: 1 }, controls: { reaction: "hidden" } },
    },
    authorityAnchorBeforeStart: { source: "snapshot", offset: 0, count: expect.any(Number) },
    omitted: 0,
  });
  expect(timeline!.authorityAnchorBeforeStart!.at).toBeLessThanOrEqual(timeline!.baseline.at);
  const changes = timeline!.events.flatMap((event) =>
    event.kind === "state" ? [event.changes] : [],
  );
  expect(changes.flatMap((change) => (change.turn ? [change.turn.turnPhase] : []))).toEqual([
    "AwaitingReaction",
  ]);
  const reactionControls = [
    timeline!.baseline.state.controls.reaction,
    ...changes.flatMap((change) => (change.controls ? [change.controls.reaction] : [])),
  ];
  expect(reactionControls.filter((state, index) => state !== reactionControls[index - 1])).toEqual([
    "hidden",
    "available",
    "hidden",
  ]);
});

it("反应倒计时禁用实际应答按钮时立即采集锁定", async () => {
  controlledClock = installControlledClock({ monotonic: true });
  const { checkpointGameDiagnostics } = await import("@app/game-diagnostics");
  const authority = startAuthority();
  const pending = startReaction(authority);
  const { sockets } = await join();
  sockets[0]!.receive(snapshotOf(authority));
  mountGame();
  const decline = document.querySelector<HTMLButtonElement>(
    `[data-testid="${TESTIDS.reactionDecline}"]`,
  );
  expect(decline?.disabled).toBe(false);
  await controlledClock.advance(pending.view.windowMs);
  expect(decline?.disabled).toBe(true);
  await checkpointGameDiagnostics(authority.gameId);
  const expired = (await loadArchivedGame(authority.gameId))?.capture;
  expect(expired?.timeline?.events).toContainEqual(
    expect.objectContaining({
      kind: "state",
      changes: expect.objectContaining({
        controls: expect.objectContaining({ reaction: "locked" }),
      }),
    }),
  );
});

async function openDiagnostics(gameId: string) {
  act(() => clickTestId(TESTIDS.settingsButton));
  await act(async () => clickTestId(TESTIDS.settingsDiagnostic));
  return act(async () => loadArchivedGame(gameId));
}

function diagnosticData(text: string): unknown {
  return JSON.parse(text.split("\n【采集明细】\n")[1]);
}

async function saveDiagnosticFile(
  target: string,
  action: "save" | "focus" = "save",
): Promise<string> {
  const saved = Promise.withResolvers<string>();
  mockIPC((command, payload) => {
    if (command === "plugin:diagnostic-save|save") {
      const { content, fileName } = payload as { content: string; fileName: string };
      expect(fileName.startsWith("dafung-focus-")).toBe(action === "focus");
      saved.resolve(content);
      return { path: target, bytes: Buffer.byteLength(content) };
    }
    throw new Error(`未预期的原生命令 ${command}`);
  });
  try {
    return await act(async () => {
      clickTestId(GAME_DIAG_TID[action]);
      return saved.promise;
    });
  } finally {
    clearMocks();
  }
}

it("鸿蒙从历史对局保存精简和完整文件，取消后仍能重试", async () => {
  const game = startAuthority();
  const { sockets } = await join();
  sockets[0]!.receive(snapshotOf(game));
  returnHome();
  const { GameDiagnosticDialog } = await import("@app/screens/shared/GameDiagnosticDialog");
  using _native = androidBack();
  Object.defineProperty(window, "DafungHarmony", { configurable: true, value: true });
  const path = "file://docs/Download/diagnostic.txt";
  try {
    root = createRoot(document.createElement("div"));
    act(() => root!.render(<GameDiagnosticDialog onClose={() => root!.render(null)} />));
    await act(async () => loadArchivedGame(game.gameId));
    for (const [action, response, status] of [
      ["focus", null, "已取消保存"],
      ["save", { error: "回读校验失败" }, "保存失败：回读校验失败"],
      ["save", "ok", path],
    ] as const) {
      const request = Promise.withResolvers<{ name: string; text: string; length: number }>();
      Object.defineProperty(window, "DafungDiagnostic", {
        configurable: true,
        value: {
          async save(name: string, text: string, length: number) {
            request.resolve({ name, text, length });
            return JSON.stringify(
              response === "ok" ? { path, bytes: Buffer.byteLength(text) } : response,
            );
          },
        } satisfies Window["DafungDiagnostic"],
      });
      const { name, text, length } = await act(async () => {
        clickTestId(GAME_DIAG_TID[action]);
        return request.promise;
      });
      const dialog = document.querySelector(`[data-testid="${GAME_DIAG_TID.dialog}"]`)!;
      expect(dialog.textContent).toContain(status);
      expect(length).toBe(text.length);
      if (action === "focus") {
        expect(name).toStartWith(`dafung-focus-${game.gameId}`);
        expect(text).toContain(game.gameId);
        expect(text).not.toContain("【采集明细】");
      } else {
        expect(name).toStartWith(`dafung-diag-${game.gameId}`);
        expect(diagnosticData(text)).toMatchObject({
          gameId: game.gameId,
          logCount: snapshotOf(game).log.length,
        });
      }
    }
  } finally {
    Reflect.deleteProperty(window, "DafungDiagnostic");
    Reflect.deleteProperty(window, "DafungHarmony");
  }
});

it("终榜归座后保留本局诊断，等待保存确认，区分取消与失败并允许重试", async () => {
  const game = startAuthority();
  while (game.phase === "Setup") {
    expect(game.pickCapital(game.currentSetupPlayerIndex, game.offeredCapitals[0]).ok).toBe(true);
  }
  setCash(game, 1, MAP.targetNetWorth + 1);
  armPhase(game, { activeIndex: 1, turnPhase: "EndTurn" });
  game.endTurn();
  const { controller, sockets } = await join();
  sockets[0]!.receive(snapshotOf(game));
  mountGame();
  act(() => clickTestId(SCROLL_TESTIDS.victoryStatistics));
  await act(async () => clickTestId(SCROLL_TESTIDS.statisticsDiagnostic));
  await act(async () => loadArchivedGame(game.gameId));
  act(() => {
    sockets[0]!.disconnect();
    controller.reconnect();
    sockets[1]!.open();
    sockets[1]!.receive(snapshotOf(game));
  });

  const dialog = document.querySelector(`[data-testid="${GAME_DIAG_TID.dialog}"]`)!;
  const button = dialog.querySelector<HTMLButtonElement>(`[data-testid="${GAME_DIAG_TID.save}"]`)!;
  for (const failure of [false, true]) {
    const requested = Promise.withResolvers<void>();
    const saving = Promise.withResolvers<null>();
    mockIPC(() => {
      requested.resolve();
      return saving.promise;
    });
    try {
      await act(async () => {
        button.click();
        await requested.promise;
      });
      expect(button.disabled).toBe(true);
      expect(dialog.textContent).not.toContain("已保存");
      await act(async () => {
        if (failure) saving.reject({ message: "写入失败，空间不足" });
        else saving.resolve(null);
      });
      expect(button.disabled).toBe(false);
      expect(dialog.textContent).toContain(failure ? "空间不足" : "已取消保存");
    } finally {
      clearMocks();
    }
  }
  const target = "content://diagnostics/final.txt";
  expect(diagnosticData(await saveDiagnosticFile(target))).toMatchObject({
    gameId: game.gameId,
    statistics: snapshotOf(game).statistics,
  });
  expect(dialog.textContent).toContain(target);
});

it("在诊断面板直接保存和复制时均刷新当前局", async () => {
  const authority = startAuthority();
  while (authority.phase === "Setup") {
    expect(
      authority.pickCapital(authority.currentSetupPlayerIndex, authority.offeredCapitals[0]).ok,
    ).toBe(true);
  }
  const [start, landing] = unownedRoute(authority, 2);
  armPhase(authority, { activeIndex: 0, turnPhase: "Roll" });
  placePlayer(authority, 0, start.index);
  setCash(authority, 0, 5_000);
  pinDice(authority, "march", [1]);
  expect(authority.submitCommand({ type: "rollAndMove" })).toBeUndefined();
  const { sockets } = await join();
  sockets[0]!.receive(snapshotOf(authority));
  mountGame();
  await openDiagnostics(authority.gameId);

  const lateError = "打开诊断面板后才收到的错误";
  act(() => window.dispatchEvent(new ErrorEvent("error", { message: lateError })));
  const text = await saveDiagnosticFile("content://diagnostics/selected.txt");
  const bundle = diagnosticData(text);
  expect(bundle).toMatchObject({
    gameId: authority.gameId,
    client: {
      lastLandOutcomeKind: "PropertyAvailable",
      lastLandOutcomeProperty: landing.propertyId,
    },
    logCount: expect.any(Number),
    timeline: {
      timeOrigin: performance.timeOrigin,
      events: [expect.objectContaining({ kind: "error", message: lateError })],
    },
    perf: { timeOrigin: performance.timeOrigin },
    missing: {},
  });

  expect(text).toContain("\theader\t");
  const written = Promise.withResolvers<string>();
  using _clipboard = spyOn(navigator.clipboard, "writeText").mockImplementation(async (text) => {
    written.resolve(text);
  });
  const copyError = "保存文件之后才收到的错误";
  await act(async () => {
    window.dispatchEvent(new ErrorEvent("error", { message: copyError }));
    clickTestId(GAME_DIAG_TID.copy);
    await written.promise;
  });
  const summary = await written.promise;
  expect(summary).toContain(`局 ID ${authority.gameId}`);
  expect(summary).toContain(copyError);
});

it("升级播放被拒和载入失败各进一次摘要和近期错误，静音、播完只进时间线", async () => {
  const authority = startAuthority();
  const { sockets } = await join();
  sockets[0]!.receive(snapshotOf(authority));
  mountGame();
  const played: HTMLMediaElement[] = [];
  using _warn = spyOn(console, "warn").mockImplementation(() => {});
  using _play = spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (
    this: HTMLMediaElement,
  ) {
    played.push(this);
    if (played.length === 1) {
      const message = `缺少触摸 ${sockets[0].connectionToken} token=private-token Bearer private-auth`;
      return Promise.reject(new DOMException(message, "NotAllowedError"));
    }
    if (played.length === 2) {
      Object.defineProperty(this, "error", {
        value: { code: 2, message: "读取失败 content://private-path/clip.ogg" },
      });
      return Promise.reject(new DOMException("无法播放", "NotSupportedError"));
    }
    return Promise.resolve();
  });
  setAudio(new MediaAudioPlayer({ preload: false }));
  const player = getAudio();
  player.play("upgrade");
  player.play("upgrade");
  await Promise.resolve();
  player.setMuted(true);
  player.play("upgrade");
  player.setMuted(false);
  player.play("upgrade");
  await Promise.resolve();
  played[2].dispatchEvent(new Event("ended"));

  const game = await openDiagnostics(authority.gameId);
  const text = await saveDiagnosticFile("content://diagnostics/selected.txt");
  const bundle = diagnosticData(text);
  const summary = formatGameDiagnosticSummary(game!);
  const events = game!.capture!.timeline!.events.filter((event) => event.kind === "audio");
  const counts = game!.capture!.timeline!.history!.sounds.upgrade!;
  expect(counts.instances).toBe(4);
  expect(counts.clips).toEqual({ [decodeURIComponent(played[2].src.split("/").at(-1)!)]: 1 });
  expect(events.map((event) => (event.stage === "end" ? event.reason : "start"))).toEqual([
    "failed",
    "failed",
    "muted",
    "start",
    "natural",
  ]);
  expect(bundle).toMatchObject({
    errors: [
      { message: expect.stringContaining("NotAllowedError") },
      { message: expect.stringContaining("读取失败") },
    ],
    timeline: {
      events: expect.arrayContaining([
        expect.objectContaining({
          failure: expect.objectContaining({ source: "play", name: "NotAllowedError" }),
        }),
        expect.objectContaining({ failure: expect.objectContaining({ source: "media", code: 2 }) }),
      ]),
    },
  });
  expect(summary).toContain(`音效 #${events[0].instanceId} upgrade 结束（播放失败）`);
  expect(summary).toContain("NotAllowedError");
  expect(summary).toContain("缺少触摸");
  expect(summary).toContain("读取失败");
  expect(summary.match(/播放失败/gu)).toHaveLength(2);
  const overview = text.split("【逐回合经过】")[0];
  expect(overview).toMatch(/城防升级[^\n]*开播 1 次[^\n]*失败 2 次/u);
  expect(overview).toContain("NotAllowedError");
  const focused = await saveDiagnosticFile("content://diagnostics/focus.txt", "focus");
  expect(focused.match(/NotAllowedError/gu)).toHaveLength(1);
  expect(focused).toContain("读取失败");
  expect(focused).toMatch(/城防升级.*upgrade.*4 1 1.*播放失败.*2.*静音.*1/u);
  expect(focused).toContain(authority.gameId);
  expect(focused).not.toContain("【采集明细】");
  for (const output of [text, summary, focused]) {
    expect(output).not.toContain(sockets[0].connectionToken);
    expect(output).not.toContain("private-");
  }
});

it("未决提交遇到连接错误，导出的诊断隐去当前授权及迟到错误中的连接授权", async () => {
  const authority = startAuthority();
  const { controller, sockets } = await join();
  const socket = sockets[0]!;
  socket.receive(snapshotOf(authority));
  mountGame();
  const previous = crypto.randomUUID();
  act(() => {
    controller.dispatchIntent({ type: "selectCapital", tileIndex: authority.offeredCapitals[0] });
    expect(controller.dispatchIntent({ type: "confirm" }).status).toBe("submitted");
    const frame = socket.sent.at(-1);
    if (frame === undefined || frame.type !== "submit") throw new Error("选都缺少座位提交");
    socket.receive({
      type: "error",
      requestId: frame.requestId,
      error: `连接失败 ${socket.connectionToken}`,
    });
    window.dispatchEvent(
      new ErrorEvent("error", { message: `旧连接 connectionToken=${previous}` }),
    );
  });
  // 连接失败时须先从遮罩归座，才可打开设置中的对局诊断。
  act(() => {
    clickTestId(TESTIDS.connectionRetry);
    sockets[1]!.open();
    sockets[1]!.receive(snapshotOf(authority));
  });
  await openDiagnostics(authority.gameId);
  const text = await saveDiagnosticFile("content://diagnostics/connection.txt");
  expect(text).toContain("连接失败");
  expect(text).toContain("旧连接");
  expect(text.includes(socket.connectionToken)).toBe(false);
  expect(text.includes(sockets[1]!.connectionToken)).toBe(false);
  expect(text.includes(previous)).toBe(false);
});

it("保存时刷新归档失败，会注明失败并导出已有记录", async () => {
  const authority = startAuthority();
  const { sockets } = await join();
  sockets[0]!.receive(snapshotOf(authority));
  mountGame();
  const previous = await openDiagnostics(authority.gameId);
  expect(previous?.capture).toBeDefined();

  const put = IDBObjectStore.prototype.put;
  using _failWrite = spyOn(IDBObjectStore.prototype, "put").mockImplementationOnce(function (
    this: globalThis.IDBObjectStore,
    value: unknown,
    key?: IDBValidKey,
  ) {
    const request = put.call(this, value, key);
    request.addEventListener("success", () => this.transaction.abort());
    return request;
  });
  const target = "content://diagnostics/retained.txt";
  expect(diagnosticData(await saveDiagnosticFile(target))).toMatchObject({
    gameId: authority.gameId,
    capturedAt: previous!.capture!.capturedAt,
    captureRefreshFailure: "当前局现场刷新失败：对局归档事务已中止",
  });
  const dialog = document.querySelector(`[data-testid="${GAME_DIAG_TID.dialog}"]`);
  expect(dialog?.textContent).toContain("当前局现场刷新失败");
  expect(dialog?.textContent).toContain(target);
});

it("保存离场前的同局交互、报错和帧诊，另起一局各自可取", async () => {
  using _play = spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
  setAudio(new MediaAudioPlayer({ preload: false }));
  const authority = startAuthority();
  while (authority.phase === "Setup") {
    const pick = authority.pickCapital(
      authority.currentSetupPlayerIndex,
      authority.offeredCapitals[0],
    );
    if (!pick.ok) throw new Error("布场选都被拒");
  }
  giveJinnang(authority, 0, ["火烧连营"]);
  giveJinnang(authority, 1, ["横征暴敛"]);
  authority.gainSkill(1, "huogong");
  placePlayer(authority, 1, authority.players[0].capitalIndex);
  armPhase(authority, { turnPhase: "AwaitingJinnang", activeIndex: 1 });
  const { controller, sockets } = await join();
  const initialSocket = sockets[0]!;
  initialSocket.receive(snapshotOf(authority));
  mountGame();
  const passButton = () =>
    document.querySelector<HTMLButtonElement>(`[data-testid="${TESTIDS.actionbarPass}"]`);
  expect(passButton()?.disabled).toBe(false);
  act(() => clickTestId(TESTIDS.jinnangToggle));
  expect(passButton()?.disabled).toBe(false);
  act(() => clickTestId(TESTIDS.pileSkills));
  await act(async () => getAudio().play("cityHit"));
  Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
  try {
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
  } finally {
    Reflect.deleteProperty(document, "visibilityState");
  }
  const background = await loadArchivedGame(authority.gameId);
  expect(background?.capture?.client.interactive).toBe(true);
  expect(background?.capture?.perf?.stoppedAt).toBeNull();
  const backgroundTimeline = background?.capture?.timeline;
  expect(backgroundTimeline?.baseline.state.controls.jinnang).toBe("available");
  expect(
    backgroundTimeline?.events.flatMap((event) =>
      event.kind === "state" && event.changes.controls ? [event.changes.controls.jinnang] : [],
    ),
  ).toEqual([]);
  const march = backgroundTimeline?.events
    .filter((event) => event.kind === "audio")
    .filter((event) => event.sound === "cityHit");
  expect(march).toEqual([
    expect.objectContaining({ stage: "start", instanceId: expect.any(Number) }),
    expect.objectContaining({ stage: "end", reason: "background", instanceId: expect.any(Number) }),
  ]);
  expect(march![1].instanceId).toBe(march![0].instanceId);
  expect(march![1].at).toBeLessThanOrEqual(backgroundTimeline!.capturedAt);

  act(() => {
    initialSocket.disconnect();
    controller.reconnect();
    sockets[1]!.open();
    sockets[1]!.receive(snapshotOf(authority));
  });
  await act(async () => getAudio().play("cityConquest"));

  act(() => {
    const socket = sockets[1]!;
    controller.dispatchIntent({
      type: "selectSkill",
      optionId: skillOptionId("huogong"),
    });
    expect(controller.dispatchIntent({ type: "confirm" }).status).toBe("submitted");
    const frame = socket.sent.at(-1);
    if (frame === undefined || frame.type !== "submit") throw new Error("主动技缺少座位提交");
    socket.receive({
      type: "submissionResult",
      requestId: frame.requestId,
      submissionId: frame.submission.submissionId,
      outcome: "rejected",
      reasonCode: "wrongSeat",
      reason: `令牌失效：${socket.connectionToken} token=seat-only-secret wss://diagnostics.test/ws`,
    });
    controller.dispatchIntent({ type: "selectCard", handIndex: 0 });
    expect(controller.dispatchIntent({ type: "confirm" }).status).toBe("submitted");
    useGameStore.getState().pushHint("出牌等待回包");
    window.dispatchEvent(
      new ErrorEvent("error", {
        message: "连接异常 wss://diagnostics.test/ws?token=seat-only-secret (seat-only-secret)",
      }),
    );
    returnHome();
  });

  const first = await loadArchivedGame(authority.gameId);
  const firstText = JSON.stringify(first?.capture);
  const firstStoppedAt = first?.capture?.perf?.stoppedAt;
  expect(first?.capture).toMatchObject({
    appVersion: pkg.version,
    client: {
      phase: "Playing",
      turnPhase: "AwaitingJinnang",
      decisionOwner: 1,
      choices: expect.arrayContaining([{ id: "横征暴敛", available: true }]),
      seat: 1,
      interactive: false,
      selfPresenting: true,
      pending: true,
    },
    connection: { roomId: ROOM.roomId, status: "open", failure: null },
    errors: expect.arrayContaining([
      expect.objectContaining({ message: "出牌等待回包" }),
      expect.objectContaining({ message: expect.stringContaining("连接异常") }),
    ]),
    perf: { stoppedAt: expect.any(Number) },
  });
  expect(firstText).not.toContain("seat-only-secret");
  expect(firstText).not.toContain(sockets[1].connectionToken);
  expect(firstText).not.toContain("wss://diagnostics.test");
  expect(firstText).not.toContain("火烧连营");
  const events = first?.capture?.timeline?.events;
  const connections = events?.flatMap((event) =>
    event.kind === "state" && event.changes.connection ? [event.changes.connection.status] : [],
  );
  expect(connections).toEqual(["closed", "gaveUp", "connecting", "calibrating", "open"]);
  expect(events?.filter((event) => event.kind === "command")).toEqual([
    expect.objectContaining({ stage: "sent", command: "useSkill", id: 1 }),
    expect.objectContaining({
      stage: "result",
      id: 1,
      outcome: "rejected",
      reason: expect.stringContaining("令牌失效"),
    }),
    expect.objectContaining({ stage: "sent", command: "useJinnang", id: 2 }),
  ]);
  const conquest = events
    ?.filter((event) => event.kind === "audio")
    .filter((event) => event.sound === "cityConquest");
  expect(conquest).toEqual([
    expect.objectContaining({ stage: "start", instanceId: expect.any(Number) }),
    expect.objectContaining({ stage: "end", reason: "cancelled", instanceId: expect.any(Number) }),
  ]);
  expect(conquest![1].instanceId).toBe(conquest![0].instanceId);

  const next = startAuthority();
  const nextJoin = await join();
  act(() => nextJoin.sockets[0]!.receive(snapshotOf(next)));
  act(() => nextJoin.sockets[0]!.receive({ type: "dismissed", roomId: ROOM.roomId }));
  const second = await loadArchivedGame(next.gameId);
  expect(second?.capture?.perf?.startedAt).toBeGreaterThanOrEqual(firstStoppedAt!);
  expect(second?.capture).toMatchObject({
    client: { phase: "Setup", pending: false },
    errors: [{ message: "房主已解散房间", at: expect.any(Number) }],
    perf: { stoppedAt: expect.any(Number) },
    timeline: {
      events: [{ kind: "error", message: "房主已解散房间", at: expect.any(Number) }],
    },
  });
  expect(JSON.stringify((await loadArchivedGame(authority.gameId))?.capture)).toBe(firstText);
});
