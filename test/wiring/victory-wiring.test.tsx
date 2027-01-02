import type { PlayerCommand, SeatDecision } from "@dafung/core/protocol/wire";
import { reactionFrame, seatEventBatch, seatSummary } from "./seat-summary";
import { afterAll, afterEach, aroundEach, beforeAll, expect, it, spyOn } from "bun:test";
import { MediaAudioPlayer, setAudio, subscribeAudioPlayback, type SoundEvent } from "@app/fx/audio";
import { setSnapPin } from "@app/fx/catchup";
import { useFxStore } from "@app/fx/fxStore";
import { seatCashEntries } from "@app/fx/seat-cash-history";
import { resetFxOrchestration } from "@app/fx/orchestrator";
import { soundEventOf } from "./record-audio";
import {
  cardImpactMs,
  CEREMONY,
  CITY_STRIKE,
  DUEL,
  FX,
  MARCH,
  nextFrame,
  UI,
} from "@app/fx/timings";
import { archiveGameLog, loadArchivedGame, waitForGameArchive } from "@app/gameLogArchive";
import { getMapSource } from "@app/map-sources";
import { GAME_DIAG_TID } from "@app/screens/shared/testids";
import { SCROLL_TESTIDS as T } from "@app/screens/game/scroll/testids";
import { TESTIDS } from "@app/screens/game/testids";
import { useGameStore } from "@app/store/gameStore";
import { useNetStore } from "@app/store/netStore";
import { GameEngine } from "@dafung/core/engine/authority";
import { loadMap, type MapData } from "@dafung/core/engine/board-loader";
import { TOKEN_SLOT_OFFSETS } from "@dafung/core/engine/constants";
import { requireContestPrizes } from "@dafung/core/engine/contest-prize";
import { createDice } from "@dafung/core/engine/dice";
import { readSeatBoard } from "@dafung/core/protocol/seat-queries";
import { beginGameEventBatch } from "@dafung/core/engine/game-events";
import {
  armDebt,
  armFirstTrend,
  armLanding,
  armPhase,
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
import { IDBObjectStore } from "fake-indexeddb";
import type { Window as HappyDomWindow } from "happy-dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import rawMap from "../../packages/core/maps/guanzhong.json";
import { grantIncomeCity } from "../city-route";
import { finishTurn } from "../turn-end";
import { prepareContestDuel } from "../contest-duel";
import { androidBack } from "./android-back";
import { installControlledClock } from "./controlled-clock";
import { changeMotion, ensureHappyDom, releaseHappyDom } from "./happy-dom-register";
import { withIndexedDb } from "../infra/indexed-db";

aroundEach(withIndexedDb);

const map = loadMap(rawMap);

type WiringController = import("@app/controllers/controller").GameController & {
  resync(reconnect?: boolean): void;
  playCurrentBatch(): void;
  receiveCalibrationBatch(): void;
  playDuelBatch(remainingMs: number): void;
};
let createController: (engine: GameEngine) => WiringController;
let getController: typeof import("@app/controllers/registry").getController;
let setController: typeof import("@app/controllers/registry").setController;
let GameScreen: typeof import("@app/screens/game/GameScreen").GameScreen;
let dom: HappyDomWindow["happyDOM"];
let root: Root | undefined;
let mountedGameId: string;
let host: HTMLElement;
let clock: ReturnType<typeof installControlledClock>;
let restoreMediaPlay: (() => void) | undefined;

beforeAll(async () => {
  ensureHappyDom();
  dom = (window as unknown as HappyDomWindow).happyDOM;
  // 给根相对资源一个有效基址，happy-dom 禁用图像下载，只核对实际资源路径。
  dom.setURL("https://dafung.test");
  // 给无排版的 happy-dom 提供棋盘挂载尺寸。
  Object.defineProperty(SVGSVGElement.prototype, "clientWidth", {
    get: () => 844,
    configurable: true,
  });
  Object.defineProperty(SVGSVGElement.prototype, "clientHeight", {
    get: () => 390,
    configurable: true,
  });
  ({ GameScreen } = await import("@app/screens/game/GameScreen"));
  ({ getController, setController } = await import("@app/controllers/registry"));
  const { GameController } = await import("@app/controllers/controller");
  class TerminalController extends GameController {
    protected readonly mySeat = 0;

    constructor(private readonly authority: GameEngine) {
      super(authority);
    }

    protected override submitCommand(command: PlayerCommand): void {
      if (command.type !== "respondReaction" && command.type !== "chooseContestPrize")
        throw new Error("终局卷轴不发游戏命令");
      this.authority.submitCommand(command);
      this.playDuelBatch(0);
    }

    private prizeDecision(): SeatDecision | undefined {
      const g = this.authority;
      if (g.turnPhase !== "AwaitingContestPrize" || g.decisionOwner !== this.mySeat) return;
      return {
        decisionPoint: `领奖/${g.round}`,
        decisionOptions: {
          kind: "contestPrize",
          candidates: requireContestPrizes(g.contestPrizes),
        },
      };
    }

    playDuelBatch(remainingMs: number): void {
      const frame = seatEventBatch(this.authority, this.mySeat);
      this.acceptSeatEvents(
        {
          ...frame,
          ...reactionFrame(this.authority, this.mySeat, remainingMs),
          ...this.prizeDecision(),
        },
        performance.now(),
      );
      this.sync();
    }

    resync(reconnect = false): void {
      this.acceptSeatSummary(
        seatSummary(this.authority, this.mySeat, {
          ...reactionFrame(this.authority, this.mySeat),
          ...this.prizeDecision(),
        }),
        performance.now(),
        reconnect,
      );
      this.sync();
    }

    playCurrentBatch(): void {
      useNetStore.getState().pushEventBatch(this.authority.gameEvents);
      this.resync();
    }

    receiveCalibrationBatch(): void {
      this.receiveSeatEvents(
        { ...seatEventBatch(this.authority, this.mySeat), calibration: true },
        performance.now(),
      );
    }
  }
  createController = (engine) => new TerminalController(engine);
});

afterEach(async () => {
  setAudio(null);
  restoreMediaPlay?.();
  restoreMediaPlay = undefined;
  dom.settings.device.prefersReducedMotion = "no-preference";
  if (root === undefined) return;
  await clock.settle();
  const mounted = root;
  act(() => mounted.unmount());
  root = undefined;
  host.remove();
  setController(null);
  useGameStore.getState().reset();
  useNetStore.getState().reset();
  resetFxOrchestration();
  clock.restore();
  await Bun.sleep(0);
});

afterAll(releaseHappyDom);

function makeSetupEngine(
  guohaos: string[],
  seed = 1416,
  targetNetWorth = map.targetNetWorth,
): GameEngine {
  const engine = new GameEngine(map.board, map.catalog, createDice(seed), {
    seats: guohaos.map((guohao) => ({ name: guohao, guohao, isBot: false })),
    targetNetWorth,
    startingCash: map.startingCash,
    startingTreasures: map.startingTreasures,
    seed,
    mapId: "guanzhong",
  });
  engine.beginCapitalSelection();
  return engine;
}

function seedEngine(guohaos: string[], seed?: number, targetNetWorth?: number): GameEngine {
  const engine = makeSetupEngine(guohaos, seed, targetNetWorth);
  while (engine.phase === "Setup") {
    const result = engine.pickCapital(
      engine.currentSetupPlayerIndex,
      Math.min(...engine.offeredCapitals),
    );
    if (!result.ok) throw new Error(`选都失败 ${result.reason}`);
  }
  return engine;
}

function mount(engine: GameEngine, content = <GameScreen />): WiringController {
  const controller = createController(engine);
  mountedGameId = engine.gameId;
  setController(controller);
  clock = installControlledClock({ monotonic: true });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  const mounted = root;
  act(() => {
    controller.resync();
    useGameStore.getState().setScreen("game");
    mounted.render(content);
  });
  Object.defineProperty(document.getElementById("board"), "getScreenCTM", {
    value: () => new DOMMatrix(),
  });
  return controller;
}

function find<T extends Element = HTMLElement>(id: string, scope: ParentNode = host): T | null {
  return scope.querySelector<T>(`[data-testid="${id}"]`);
}

async function expectRestart(restart: HTMLButtonElement, back: ReturnType<typeof androidBack>) {
  using reload = spyOn(location, "reload").mockImplementation(() => {});
  expect(back.intercepted).toBe(true);
  act(() => {
    restart.click();
    restart.click();
  });
  expect(restart.disabled).toBe(true);
  await clock.settle();
  await act(async () => {
    await waitForGameArchive(mountedGameId);
    await Bun.sleep(0);
  });
  expect(back.intercepted).toBe(false);
  expect(useGameStore.getState().screen).toBe("setup");
  expect(getController()).toBeNull();
  expect(reload).not.toHaveBeenCalled();
  expect((await loadArchivedGame(mountedGameId))?.capture?.client.phase).toBe("GameOver");
}

function observeSounds(): SoundEvent[] {
  const sounds: SoundEvent[] = [];
  const play = spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (
    this: HTMLMediaElement,
  ) {
    sounds.push(soundEventOf(this.getAttribute("src")));
    return Promise.resolve();
  });
  restoreMediaPlay = () => play.mockRestore();
  setAudio(new MediaAudioPlayer());
  return sounds;
}

function finishVictorySeal(seal = find(T.victorySeal)) {
  if (seal === null) throw new Error("终局朱印尚未挂载");
  act(() => {
    seal.dispatchEvent(
      new AnimationEvent("animationend", {
        animationName: "victory-stamp-in",
        bubbles: true,
      }),
    );
  });
}

function simulateBackgroundReturn() {
  const previous = Object.getOwnPropertyDescriptor(document, "visibilityState");
  try {
    for (const state of ["hidden", "visible"]) {
      act(() => {
        Object.defineProperty(document, "visibilityState", { configurable: true, value: state });
        document.dispatchEvent(new Event("visibilitychange"));
      });
    }
  } finally {
    if (previous === undefined) Reflect.deleteProperty(document, "visibilityState");
    else Object.defineProperty(document, "visibilityState", previous);
  }
}

it("全员实际定都后只播放一次起兵主题，校准与回前台不重播", async () => {
  const engine = makeSetupEngine(["魏", "蜀", "吴"]);
  const controller = mount(engine);
  const sounds = observeSounds();
  for (let picked = 1; picked <= engine.players.length; picked++) {
    await act(async () => {
      beginGameEventBatch(engine);
      const result = engine.pickCapital(engine.currentSetupPlayerIndex, engine.offeredCapitals[0]);
      if (!result.ok) throw new Error(`选都失败 ${result.reason}`);
      controller.playCurrentBatch();
    });
    expect(sounds).not.toContain("gameStart");
    await clock.advance(FX.capitalRaiseMs);
    expect(sounds.filter((sound) => sound === "gameStart")).toHaveLength(
      picked === engine.players.length ? 1 : 0,
    );
  }
  simulateBackgroundReturn();
  act(() => controller.resync());
  await clock.advance(1000);
  expect(sounds.filter((sound) => sound === "gameStart")).toHaveLength(1);
});

it("正常胜局立即开放终榜和统计，再战回到首页后交还安卓系统返回", async () => {
  using back = androidBack();
  const engine = seedEngine(["东魏", "蜀", "吴", "魏", "燕", "赵", "楚", "齐"]);
  const target = engine.players[1].capitalIndex;
  for (const [activeIndex, cardId] of [
    [1, "布防"],
    [0, "投石"],
  ] as const) {
    armPhase(engine, { activeIndex, turnPhase: "AwaitingJinnang" });
    giveJinnang(engine, activeIndex, [cardId]);
    engine.submitCommand({ type: "useJinnang", cardId });
    engine.submitCommand({ type: "useJinnang", cardId, targets: [target] });
  }
  armPhase(engine, { activeIndex: 0, phase: "Playing", turnPhase: "EndTurn" });
  setCash(engine, 0, 30480);
  setCash(engine, 1, 32000);
  engine.gainSkill(0, "huogong");
  for (const id of ["zhijin", "yingzi", "huogong"]) engine.gainSkill(1, id);
  const controller = mount(engine);
  const sounds = observeSounds();
  expect(find(T.victoryScreen) === null).toBe(true);
  await act(async () => {
    finishTurn(engine);
    controller.playCurrentBatch();
  });

  expect(find(T.victoryScreen)).not.toBeNull();
  expect(find(T.victoryStandings)).not.toBeNull();
  expect(find<HTMLButtonElement>(T.victoryRestart)?.disabled).toBe(false);
  expect(sounds).toEqual(["victoryDrum"]);
  const rows = Array.from(find(T.victoryStandings)!.querySelectorAll("li"));
  expect(rows).toHaveLength(8);
  expect(rows[0].textContent).toContain("胜者");
  expect(rows[0].textContent).toContain("蜀");
  expect(rows[0].textContent).toContain("32000 两");
  expect(rows[1].textContent).toContain("东魏");
  expect(find(T.victoryTitle)?.textContent).toBe("蜀获胜");
  expect(find(T.victoryInfo)?.textContent).toContain("身价达标");
  expect(find(T.victoryInfo)?.textContent).toContain("终局现金 32000 两");
  expect(find(T.victoryStandings)?.textContent).toContain(`目标身价 ${engine.targetNetWorth} 两`);
  expect(find(T.victoryInfo)?.textContent).toContain("第 1 轮");
  const capital = engine.board.at(engine.players[1].capitalIndex);
  const victory = find(T.victoryScreen)!;
  expect(victory.textContent).toContain(`都城 ${capital.name}`);
  expect(find(TESTIDS.cityLedgerThumb(capital.propertyId!), victory) !== null).toBe(true);
  const skills = victory.querySelector('[aria-label="胜者技能"]');
  expect(Array.from(skills!.querySelectorAll("li"), (item) => item.textContent)).toEqual([
    "六六大顺",
    "八面威风",
    "火攻",
  ]);

  const tap = (id: string, scope: ParentNode = document) => {
    const button = find<HTMLButtonElement>(id, scope);
    if (button === null) throw new Error(`终局入口未挂载 ${id}`);
    act(() => button.click());
  };
  const stat = (id: string) => find(id, document);
  const selectMetric = (value: string) => {
    const metric = find<HTMLSelectElement>(T.statisticsMetric, document)!;
    act(() => {
      metric.value = value;
      metric.dispatchEvent(new Event("change", { bubbles: true }));
    });
  };
  tap(T.victoryStatistics, host);
  const categories = document.querySelectorAll('[aria-label="统计维度"] [role="tab"]');
  expect(Array.from(categories, (tab) => tab.textContent)).toEqual(["经济", "城池", "锦囊"]);
  selectMetric("blocked");
  expect(stat(T.statisticsChartSeat(1))?.getAttribute("aria-label")).toBe(
    "蜀 护盾吸收 3 点，查看明细",
  );
  for (const category of ["cards", "city", "economy"]) {
    tap(T.statisticsCategory(category));
    expect(stat(T.statisticsCategory(category))?.getAttribute("aria-selected")).toBe("true");
  }
  selectMetric("startingCash");
  tap(T.statisticsChartSeat(1));
  expect(stat(T.statisticsDetail)?.textContent).toContain("32000 两");
  tap(T.statisticsChooseSeat(0));
  expect(stat(T.statisticsDetail)?.textContent).toContain("30480 两");
  tap(T.statisticsCategory("cards"));
  back.press();
  expect(find<HTMLSelectElement>(T.statisticsMetric, document)?.value).toBe("startingCash");
  back.press();
  expect(stat(T.statisticsDialog)).toBeNull();
  tap(T.victoryRankSeat(1), host);
  expect(stat(T.statisticsDetail)?.textContent).toContain("32000 两");
  expect(stat(T.statisticsChooseSeat(1))?.getAttribute("aria-pressed")).toBe("true");
  tap(T.statisticsBack);
  tap(T.statisticsCategory("city"));
  expect(find<HTMLSelectElement>(T.statisticsMetric, document)?.value).toBe("blocked");
  tap(T.statisticsBack);

  const restart = find<HTMLButtonElement>(T.victoryRestart)!;
  restart.focus();
  expect(document.activeElement === restart).toBe(true);
  const seal = find(T.victorySeal);
  await expectRestart(restart, back);
  finishVictorySeal(seal);
  expect(sounds).toEqual(["victoryDrum"]);
});

it("归座终榜时带入末名的本人，翻回榜首查统计后保留位置", () => {
  const engine = seedEngine(["魏", "蜀", "吴", "燕", "赵", "齐", "楚", "秦"]);
  armPhase(engine, { activeIndex: 0, turnPhase: "EndTurn" });
  setCash(engine, 0, 1);
  setCash(engine, 1, engine.targetNetWorth);
  const controller = mount(engine);
  // 八席中只能放下五整行。这里只检验滚动位置，手势吸附在安卓上核对。
  const getRect = HTMLElement.prototype.getBoundingClientRect;
  using _measure = spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      if (!this.closest(`[data-testid="${T.victoryStandings}"]`)) return getRect.call(this);
      return new DOMRect(0, 0, 280, this.matches("ol") ? 336 : 238);
    },
  );
  act(() => {
    engine.endTurn();
    controller.resync(true);
  });
  const list = find(T.victoryStandings)!.querySelector("ol")!;
  expect(list.lastElementChild!.textContent).toContain("魏");
  const viewport = list.parentElement!;
  expect(viewport.scrollTop).toBe(126);
  viewport.scrollTop = 0;
  press(T.victoryStatistics);
  expect(find(T.statisticsDialog, document)).not.toBeNull();
  press(T.statisticsBack);
  expect(find(T.victoryStandings)!.querySelector("ol")!.parentElement!.scrollTop).toBe(0);
});

async function mountVictory() {
  const engine = seedEngine(["魏", "蜀", "吴", "燕", "赵", "齐"]);
  armPhase(engine, { activeIndex: 0, turnPhase: "EndTurn" });
  setCash(engine, 0, engine.targetNetWorth);
  const controller = mount(engine);
  await act(async () => {
    finishTurn(engine);
    controller.playCurrentBatch();
  });
  return engine;
}

function press(id: string, end: "pointerup" | "pointercancel" = "pointerup") {
  const button = find<HTMLButtonElement>(id, document)!;
  using _hit = spyOn(document, "elementFromPoint").mockReturnValue(button);
  const touch = { bubbles: true, pointerType: "touch", pointerId: 7, isPrimary: true };
  for (const type of ["pointerdown", end]) {
    act(() => {
      button.dispatchEvent(new PointerEvent(type, touch));
    });
  }
  return button;
}

it("终榜首触无 click 可进退统计和再战，迟到点击不多退一层", async () => {
  const engine = await mountVictory();
  press(T.victoryStatistics);
  expect(find(T.statisticsDialog, document)).not.toBeNull();
  press(T.statisticsBack);
  expect(find(T.statisticsDialog, document)).toBeNull();
  press(T.victoryRankSeat(1));
  expect(find(T.statisticsDetail, document)).not.toBeNull();
  const back = press(T.statisticsBack);
  act(() => {
    back.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
  });
  expect(find(T.statisticsMetric, document)).not.toBeNull();
  press(T.statisticsBack);
  press(T.victoryRestart);
  await clock.settle();
  await act(async () => {
    await waitForGameArchive(engine.gameId);
    await Bun.sleep(0);
  });
  expect(useGameStore.getState().screen).toBe("setup");
});

it("富甲天下开赛时，预告轮尚未飞抵的都城补给不算本场净减", async () => {
  const engine = seedEngine(["魏", "蜀"], 1417);
  armPhase(engine, { activeIndex: 0, round: 7, turnNumber: 14, turnPhase: "Roll" });
  armFirstTrend(engine, "富甲天下");
  placePlayer(
    engine,
    0,
    (engine.players[0].capitalIndex + engine.board.count - 1) % engine.board.count,
  );
  pinDice(engine, "march", [1]);
  const controller = mount(engine);
  const balance = engine.players[0].cash;
  await act(async () => {
    expect(engine.submitCommand({ type: "rollAndMove" })).toBeUndefined();
    controller.playDuelBatch(0);
  });
  const score = () => find(TESTIDS.worldTrend)!.getAttribute("aria-label");
  expect(find(TESTIDS.seatCash(0))!.textContent).toBe(String(balance));
  expect(score()).toContain("本席第 1 名，现金持平");
  press(TESTIDS.worldTrend);
  await clock.settle();
  const sheet = () => find(TESTIDS.trendStandings, document)!.textContent;
  expect(sheet()).not.toContain(`${balance + 1000} 两`);
  changeMotion("reduce");
  await clock.settle();
  expect(find(TESTIDS.seatCash(0))!.textContent).toBe(String(balance + 1000));
  expect(score()).toContain("本席第 1 名，现金持平");
  expect(sheet()).toContain(`${balance + 1000} 两`);
});

it("归座终榜保留同轮领奖记录，撤下富甲天下后可直接进退对局统计", () => {
  using back = androidBack();
  const engine = seedEngine(["魏", "蜀"]);
  armPhase(engine, {
    activeIndex: (engine.roundAnchor + 1) % 2,
    round: 7,
    turnNumber: 14,
    turnPhase: "AwaitingDecision",
  });
  armFirstTrend(engine, "富甲天下");
  setCash(engine, 0, engine.targetNetWorth - 150);
  engine.submitCommand({ type: "endDecision" });
  grantIncomeCity(engine, 0, "县");
  grantIncomeCity(engine, 1, "郡");
  for (let i = 0; i < 4; i++) {
    armPhase(engine, { turnPhase: "AwaitingDecision" });
    engine.submitCommand({ type: "endDecision" });
  }
  engine.submitCommand({ type: "chooseContestPrize", index: 1 });
  const controller = mount(engine);
  expect(find(T.victoryTitle)?.textContent).toBe("魏获胜");
  expect(prizeReceipts(controller)).toMatchObject([
    { kind: "notice", seat: 1, figure: { kind: "cards", count: 7 } },
  ]);
  expect(find(TESTIDS.worldTrend) === null).toBe(true);
  press(T.victoryStatistics);
  expect(find(T.statisticsDialog, document)).not.toBeNull();
  back.press();
  expect(find(T.statisticsDialog, document)).toBeNull();
  expect(find(T.victoryTitle)?.textContent).toBe("魏获胜");
});

it("等待后首按再战遭安卓取消不离场，连续再战只归档一次终局现场", async () => {
  using back = androidBack();
  await mountVictory();
  await clock.advance(36846);
  using writes = spyOn(IDBObjectStore.prototype, "put");
  const restart = press(T.victoryRestart, "pointercancel");
  await clock.settle();
  expect(restart.disabled).toBe(false);
  expect(useGameStore.getState().screen).toBe("game");
  expect(writes).not.toHaveBeenCalled();
  await expectRestart(restart, back);
  const captures = writes.mock.calls.filter(([record]) => record.client?.phase === "GameOver");
  expect(captures).toHaveLength(1);
  expect(captures[0][0].perf.stoppedAt).toBeNumber();
});

it("再战刚受理即切后台，后台保存与回首页共用同一次终局归档", async () => {
  const engine = await mountVictory();
  using writes = spyOn(IDBObjectStore.prototype, "put");
  press(T.victoryRestart);
  simulateBackgroundReturn();
  await clock.settle();
  await act(async () => {
    await waitForGameArchive(engine.gameId);
    await Bun.sleep(0);
  });
  expect(useGameStore.getState().screen).toBe("setup");
  expect(writes.mock.calls.filter(([record]) => record.client?.phase === "GameOver")).toHaveLength(
    1,
  );
});

// 真面、加点和判词以可见帧起算。接线时钟只接管定时器，绘制仍走原生帧。
async function readDuel(ms: number) {
  await act(async () => nextFrame());
  await clock.advance(ms);
}

it("终局保留轮末收入，依序播放重掷并揭晓胜者", async () => {
  const engine = seedEngine(["魏", "蜀", "吴"]);
  const lastSeat = (engine.roundAnchor + 2) % engine.players.length;
  armPhase(engine, { activeIndex: lastSeat, phase: "Playing", turnPhase: "EndTurn" });
  for (const seat of [0, 1, 2]) {
    setCash(engine, seat, engine.targetNetWorth);
    giveJinnang(engine, seat, []);
  }
  grantIncomeCity(engine, 0, "县");
  grantIncomeCity(engine, 1, "郡");
  // 县城和郡城分别到账 75、115 两，到账后方三家并列。
  setCash(engine, 0, engine.targetNetWorth - 75);
  setCash(engine, 1, engine.targetNetWorth - 115);
  pinDice(engine, "duel", [5, 4, 5, 6, 6, 6, 6, 2, 5]);
  const controller = mount(engine, <GameScreen withBroadcast />);
  act(() => find<HTMLButtonElement>(TESTIDS.pileBroadcast)!.click());
  const sounds = observeSounds();
  const ended: SoundEvent[] = [];
  using _audio = {
    [Symbol.dispose]: subscribeAudioPlayback((event) => {
      if (event.kind === "end") ended.push(event.sound);
    }),
  };

  await act(async () => {
    finishTurn(engine);
    controller.playCurrentBatch();
  });
  const sign = (seat: number) => find(TESTIDS.duelSign(seat), document.body);
  const signTexts = (...seats: number[]) => seats.map((seat) => sign(seat)?.textContent?.trim());
  const winnerRevealed = (revealed: boolean) => {
    expect(find(TESTIDS.seat(2))?.getAttribute("aria-label") === "吴 · 胜者").toBe(revealed);
    expect(host.textContent?.includes("决胜拼点胜出")).toBe(revealed);
  };
  winnerRevealed(false);
  expect(find(TESTIDS.cashFly(0), document.body)).toBeNull();
  expect(find(TESTIDS.cashFly(1), document.body)).toBeNull();
  for (const seat of [0, 1])
    expect(find(TESTIDS.seatCash(seat))?.textContent).toBe(String(engine.targetNetWorth));
  expect(find(T.victoryScreen) === null).toBe(true);
  expect(sounds).toEqual(["coin"]);
  expect(signTexts(0, 1, 2)).toEqual(["魏", "蜀", "吴"]);

  const curtain = find(TESTIDS.duelOverlay, document.body);
  async function reachVerdict(sides: number, repeat = false) {
    if (!repeat) await clock.advance(DUEL.curtainMs);
    await clock.advance(DUEL.windupMs);
    await clock.advance(repeat ? DUEL.shakeMs / 2 : DUEL.shakeMs);
    for (let side = 1; side < sides; side++) await clock.advance(DUEL.clackGapMs);
    winnerRevealed(false);
    await readDuel(DUEL.verdictMs);
  }
  await reachVerdict(3);
  expect(ended).toContain("coin");
  expect(signTexts(0, 1, 2)).toEqual(["魏五", "蜀四", "吴五"]);
  expect(sounds).toEqual(["coin", "diceLand", "diceLand", "diceLand", "verdictChime"]);
  expect(find(TESTIDS.duelVerdict, document.body)?.textContent).toBe("平");
  await readDuel(DUEL.holdMs);
  expect(find(T.victoryScreen)).toBeNull();
  expect(signTexts(1)).toEqual(["蜀四"]);
  expect(find(TESTIDS.duelOverlay, document.body) === curtain).toBe(true);

  // 两次 6 比 6 是两轮不同的结算，各自揭晓且各响一次。
  for (const ties of [2, 3]) {
    const previous = document.querySelector('[aria-label="决胜拼点记录"]')!;
    expect(previous.querySelectorAll("li")).toHaveLength(ties - 1);
    await reachVerdict(2, true);
    expect(signTexts(0, 2)).toEqual(["魏六", "吴六"]);
    expect(signTexts(1)).toEqual(["蜀四"]);
    expect(find(TESTIDS.duelVerdict, document.body)?.textContent).toBe("平");
    expect(sounds.filter((sound) => sound === "verdictChime")).toHaveLength(ties);
    await readDuel(DUEL.holdMs);
    expect(find(T.victoryScreen)).toBeNull();
  }

  await reachVerdict(2, true);
  winnerRevealed(true);
  expect(signTexts(0, 2)).toEqual(["魏二", "吴五"]);
  expect(sounds.slice(-3)).toEqual(["diceLand", "diceLand", "verdictChimeLose"]);
  await readDuel(DUEL.holdMs);
  // 旧轮随玄墨幕一起渐出。幕外的判词会单独压在亮起的地图上。
  const history = document.querySelector('[aria-label="决胜拼点记录"]')!;
  expect(curtain!.contains(history)).toBe(true);
  await clock.advance(DUEL.fadeOutMs);
  expect(history.isConnected).toBe(false);
  const rows = Array.from(find(T.victoryStandings)!.querySelectorAll("li"));
  expect(rows.filter((row) => row.textContent?.includes("胜者"))).toEqual([rows[0]]);
  expect(rows[0].textContent).toContain("吴");
  expect(find(T.victoryTitle)?.textContent).toBe("吴获胜");
  expect(find(T.victoryInfo)?.textContent).toContain("决胜拼点获胜");
  const rounds = Array.from(find(T.victoryInfo)!.querySelectorAll("li"), (row) => row.textContent);
  expect(rounds).toHaveLength(4);
  expect(rounds.filter((round) => round.includes("魏 6 点"))).toHaveLength(2);
  expect(rounds[0]).toContain("吴 5 点，获胜");
  expect(sounds.at(-1)).toBe("victoryDrum");
  await clock.advance(DUEL.fadeOutMs);
  expect(ended).toContain("verdictChimeLose");
  finishVictorySeal();
  finishVictorySeal();
  expect(sounds.slice(-2)).toEqual(["victoryDrum", "victory"]);
});

it("提前决胜立即撤下文和乱武，长按已定位席查看单席不提前揭晓判词", async () => {
  const engine = seedEngine(["魏", "蜀", "吴"]);
  armPhase(engine, { activeIndex: 0, turnPhase: "EndTurn", round: 8 });
  armFirstTrend(engine, "文和乱武");
  for (const seat of [1, 2]) {
    setCash(engine, seat, engine.targetNetWorth);
    giveJinnang(engine, seat, []);
  }
  pinDice(engine, "duel", [2, 5]);
  const controller = mount(engine);
  expect(find(TESTIDS.worldTrend)?.textContent).toContain("无人被追击");
  const seat = find<HTMLButtonElement>(TESTIDS.seatLocate(2))!;
  await act(async () => seat.click());
  await act(async () => {
    finishTurn(engine);
    controller.playCurrentBatch();
  });
  expect(find(TESTIDS.worldTrend) === null).toBe(true);
  const touch = { bubbles: true, pointerType: "touch", pointerId: 1, isPrimary: true };
  act(() => seat.dispatchEvent(new PointerEvent("pointerdown", touch)));
  const winner = () => find(TESTIDS.seat(2))?.getAttribute("aria-label");
  expect(winner()).not.toBe("吴 · 胜者");
  expect(find(TESTIDS.duelVerdict, document)?.dataset.verdict).toBe("pending");
  await clock.advance(DUEL.curtainMs);
  await clock.advance(DUEL.windupMs);
  await clock.advance(DUEL.shakeMs);
  act(() => seat.dispatchEvent(new PointerEvent("pointerup", touch)));
  const detail = find(TESTIDS.warlordsOverview, document)!;
  expect(detail.textContent).toContain("达标待结算");
  await clock.advance(DUEL.clackGapMs);
  expect(winner()).not.toBe("吴 · 胜者");
  await readDuel(DUEL.verdictMs);
  expect(winner()).toBe("吴 · 胜者");
  expect(detail.textContent).not.toContain("待结算");
  expect(detail.textContent).toContain("胜者");
});

it("旁观席留在战报，竞赛领奖后并列达标，决胜判词才揭晓整局胜者", async () => {
  const engine = seedEngine(["魏", "蜀", "吴"]);
  prepareContestDuel(engine);
  setCash(engine, 1, engine.targetNetWorth - 1000);
  setCash(engine, 2, engine.targetNetWorth);
  setJinnangPiles(engine, [], []);
  setTreasureDeck(engine, []);
  pinDice(engine, "duel", [3, 6, 4, 2, 5]);
  const controller = mount(engine);
  await act(async () => find(TESTIDS.settingsButton, document.body)!.click());
  await act(async () => find(TESTIDS.settingsWarReport, document.body)!.click());
  await act(async () => {
    engine.submitCommand({ type: "endDecision" });
    controller.playCurrentBatch();
  });
  expect(controller.seatView.snapshot.winner).toBe(engine.players[2].id);
  const report = () => find(TESTIDS.logDrawer, document.body)!.textContent;
  const assets = () => find(TESTIDS.seatLocate(1))!.getAttribute("aria-label");
  const prize = "蜀 领取「猛攻时刻」奖励";
  expect(report()).not.toContain(prize);
  await clock.advance(DUEL.curtainMs);
  await clock.advance(DUEL.windupMs);
  await clock.advance(DUEL.shakeMs);
  await clock.advance(DUEL.clackGapMs);
  await clock.advance(DUEL.clackGapMs);
  await readDuel(DUEL.verdictMs);
  expect(report()).not.toContain(prize);
  expect(assets()).toContain("还差 1000 两");
  await readDuel(DUEL.holdMs);
  await clock.advance(DUEL.fadeOutMs);
  expect(report()).toContain(prize);
  expect(assets()).toContain("达标，待结算，并列领跑");
  expect(report()).not.toContain("称帝");
  expect(find(TESTIDS.duelSign(0), document.body)).toBeNull();
  const sounds = observeSounds();
  await clock.advance(DUEL.curtainMs);
  await clock.advance(DUEL.windupMs);
  await clock.advance(DUEL.shakeMs);
  await clock.advance(DUEL.clackGapMs);
  expect(report()).not.toContain("称帝");
  expect(sounds).toEqual(["diceLand", "diceLand"]);
  await readDuel(DUEL.verdictMs);
  expect(report()).toContain("吴 称帝");
  expect(sounds.at(-1)).toBe("verdictChime");
});

it("县城燃烧奖励与守城收益同拍合响再决胜，切回前台保留实收且不补响判词", async () => {
  const engine = seedEngine(["魏", "蜀", "吴", "汉"]);
  const city = grantIncomeCity(engine, 0, "县", 2);
  setDefense(engine, 0, city.propertyId, 11);
  placePlayer(engine, 1, city.index);
  engine.gainSkill(1, "huogong");
  armPhase(engine, { turnPhase: "AwaitingJinnang" });
  engine.submitCommand({ type: "useSkill", skillId: "huogong" });
  engine.submitCommand({ type: "useSkill", skillId: "huogong", targets: [city.index] });
  for (let i = 0; i < 3; i++) finishTurn(engine);
  for (const seat of engine.players.keys()) giveJinnang(engine, seat, []);
  setCash(engine, 0, engine.targetNetWorth - 75);
  setCash(engine, 1, engine.targetNetWorth - 5);
  pinDice(engine, "duel", [5, 4]);
  armPhase(engine, { turnPhase: "EndTurn" });
  const controller = mount(engine);
  const sounds = observeSounds();
  await act(async () => {
    finishTurn(engine);
    controller.playDuelBatch(0);
  });
  expect(sounds).toEqual(["cityBreach"]);
  await clock.advance(CITY_STRIKE.breachMs);
  await clock.advance(CITY_STRIKE.levelMs);
  await clock.advance(CITY_STRIKE.levelMs);
  const balance = (seat: number) => Number(find(TESTIDS.seatCash(seat))?.textContent);
  const curtain = () => find(TESTIDS.duelOverlay, document.body);
  expect([balance(0), balance(1)]).toEqual([14925, 14995]);
  expect(curtain()).toBeNull();
  const coin = find(TESTIDS.cashFly(1), document.body)!;
  await act(async () => {
    coin.dispatchEvent(new Event("animationend", { bubbles: true }));
  });
  expect([balance(0), balance(1)]).toEqual([15000, 15000]);
  expect(find(TESTIDS.seatLocate(1))!.getAttribute("aria-description")).toContain(
    "即时奖励 +5 两，达标待结算",
  );
  expect(curtain()).not.toBeNull();
  expect(sounds).toEqual(["cityBreach", "coin"]);
  simulateBackgroundReturn();
  expect(curtain()).toBeNull();
  expect(find(T.victoryRankSeat(0))?.textContent).toContain("守城 +75 两");
  expect(find(T.victoryRankSeat(1))?.textContent).toContain("燃烧 +5 两");
  expect(find(T.victoryInfo)?.textContent).toContain("决胜拼点获胜");
  finishVictorySeal();
  expect(sounds).toEqual(["cityBreach", "coin"]);
});

it("破产清算首帧早于归账时，两席余额从原值单向滚到实付与实收后的余额", async () => {
  const engine = seedEngine(["魏", "蜀"]);
  armPhase(engine, { activeIndex: 0 });
  setCash(engine, 0, 120);
  armDebt(engine, 1120, 1);
  const controller = mount(engine);
  const balances = () => [0, 1].map((seat) => Number(find(TESTIDS.seatCash(seat))!.textContent));
  const before = balances();
  await clock.advance(100);
  // 模拟繁忙帧延迟 70ms 执行回调，首个时间戳比这笔账的起点早 54ms。
  using _request = spyOn(window, "requestAnimationFrame").mockImplementation((callback) =>
    window.setTimeout(() => callback(performance.now() - 70), 16),
  );
  using _cancel = spyOn(window, "cancelAnimationFrame").mockImplementation((id) =>
    window.clearTimeout(id),
  );
  await act(async () => {
    engine.submitCommand({ type: "declareBankruptcy" });
    controller.playDuelBatch(0);
  });
  await clock.advance(16);
  expect(balances()).toEqual(before);
  let [debtor, creditor] = before;
  for (const ms of [160, 160, UI.cashCountSmallMs]) {
    await clock.advance(ms);
    const [paid, received] = balances();
    expect(paid).toBeLessThan(debtor);
    expect(received).toBeGreaterThan(creditor);
    [debtor, creditor] = [paid, received];
  }
  expect(balances()).toEqual([0, before[1] + 120]);
});

it("公道买卖挂债后破产，退场至终榜保留既成升级、退宝和唯一实收", async () => {
  const engine = seedEngine(["魏", "蜀"]);
  const city = "prop-hanzhong";
  armPhase(engine, { activeIndex: 0, turnPhase: "Roll", round: 8, turnNumber: 15 });
  armFirstTrend(engine, "百业兴旺");
  placePlayer(engine, 0, engine.tileIndexOfProperty(city) - 1);
  grantProperty(engine, 1, city, 2);
  giveTreasure(engine, 1, [{ id: "hubing", name: "胡饼", level: 1 }]);
  setCash(engine, 0, 40);
  setCash(engine, 1, 4100);
  pinDice(engine, "march", [1]);
  engine.submitCommand({ type: "rollAndMove" });
  engine.submitCommand({
    type: "resolveTreasureOwner",
    action: { type: "fair", treasureId: "hubing" },
  });
  expect(engine.turnPhase).toBe("AwaitingBankruptcySettle");
  const controller = mount(engine, <GameScreen withBroadcast />);
  const sellerHand = engine.players[1].jinnangHand.length;
  await act(async () => {
    engine.submitCommand({ type: "declareBankruptcy" });
    controller.playDuelBatch(0);
  });
  act(() => find<HTMLButtonElement>(TESTIDS.pileBroadcast)!.click());
  const verdict = host.querySelector('[aria-label="事件播报"]')?.textContent;
  expect(verdict).toMatch(/魏破产.*胡饼未成交.*蜀收余银 \+40 两/);
  const returned = find(TESTIDS.treasureTransfer);
  expect(returned?.getAttribute("aria-label")).toMatch(
    /汉中保留三级.*魏破产.*未成交.*胡饼归还牌堆.*蜀收余银 40 两/,
  );
  expect(returned?.textContent).toMatch(/汉中.*3 级.*余银 \+40 两/);
  expect(verdict).toContain("汉中保留三级");
  expect(engine.players[1].jinnangHand).toHaveLength(sellerHand);
  const receipt = [
    ...host.querySelectorAll<HTMLButtonElement>(
      '[aria-label="最近回合播报"] button[aria-expanded]',
    ),
  ].find((button) => button.textContent.includes("胡饼未成交"));
  await act(async () => receipt!.click());
  expect(find(TESTIDS.citySettlement)?.textContent).toMatch(/胡饼.*归.*堆/);
  await clock.advance(CEREMONY.settleMs);
  await act(async () => controller.resync(true));
  expect(find(T.victoryInfo)?.textContent).toMatch(
    /魏破产.*胡饼未成交.*回到牌堆.*蜀收余银 40 两.*汉中保留三级/,
  );
  expect(find(TESTIDS.treasureTransfer) === null).toBe(true);
  expect(find(T.victoryRankSeat(1))?.textContent).toContain("4140 两");
  expect(find(T.victoryRankSeat(0))?.textContent).toContain("0 两");
  expect(engine.treasureDeck.filter(({ id }) => id === "hubing")).toHaveLength(1);
});

it("与债主同城破产时在原都城倒旗，回前台不补演或重复收款", async () => {
  const engine = seedEngine(["魏", "蜀"]);
  const [debtor, survivor] = engine.players;
  const capital = engine.board.at(debtor.capitalIndex);
  const visit = engine.board.at(survivor.capitalIndex);
  grantProperty(engine, 0, capital.propertyId, 3);
  placePlayer(engine, 0, visit.index);
  armPhase(engine, { activeIndex: 0 });
  setCash(engine, 0, 120);
  armDebt(engine, 1120, 1);
  const before = survivor.cash;
  const controller = mount(engine);
  const sounds = observeSounds();

  await act(async () => {
    engine.submitCommand({ type: "declareBankruptcy" });
    controller.playDuelBatch(0);
  });
  expect(useFxStore.getState().bankruptcyExit?.event).toMatchObject({
    playerId: debtor.id,
    pawn: { tileIndex: visit.index, offset: TOKEN_SLOT_OFFSETS[0] },
    capitalIndex: capital.index,
  });
  expect(useGameStore.getState().snapshot!.players[0].properties).toEqual([]);
  expect(find(TESTIDS.seatCash(0))?.textContent).toBe("0");
  expect(sounds).toEqual(["bankrupt"]);
  simulateBackgroundReturn();
  await act(async () => controller.resync());
  await clock.advance(CEREMONY.settleMs);
  expect(useFxStore.getState().bankruptcyExit).toBeNull();
  expect(useGameStore.getState().snapshot!.players[1].cash).toBe(before + 120);
  expect(find(T.victoryInfo)?.textContent).toContain("群雄尽灭");
  expect(sounds).toEqual(["bankrupt"]);
});

it("清算时仍可定位，出局即撤旧城定位，点灰印直查该席破产状态", async () => {
  const engine = seedEngine(["魏", "蜀", "吴"]);
  armPhase(engine, { activeIndex: 1 });
  armDebt(engine, engine.activePlayer.cash + 1000, null);
  const controller = mount(engine);
  const inspect = () => find<HTMLButtonElement>(TESTIDS.seatLocate(1))!.click();
  const location = () => host.querySelector('#board-wrap [role="status"]')!.textContent;
  await act(async () => inspect());
  expect(location()).toBe(`蜀在${engine.board.at(engine.activePlayer.position).name} · 城主为蜀`);
  await act(async () => {
    engine.submitCommand({ type: "declareBankruptcy" });
    controller.playDuelBatch(0);
  });
  expect(location()).toBe("");
  expect(find(TESTIDS.seatLocateCancel)).toBeNull();
  await act(async () => inspect());
  const detail = find(TESTIDS.warlordsOverview, document)!;
  expect(detail.querySelector('[aria-label="查看蜀的详情"]')?.getAttribute("aria-pressed")).toBe(
    "true",
  );
  expect(detail.textContent).toContain("已破产");
  expect(location()).toBe("");
});

it("三席中一人破产，余下两席决胜开窗时立即让出沙盘，首触能应答", async () => {
  const engine = seedEngine(["魏", "蜀", "吴"]);
  armPhase(engine, { activeIndex: 2 });
  setCash(engine, 0, engine.targetNetWorth);
  setCash(engine, 1, engine.targetNetWorth);
  armDebt(engine, engine.activePlayer.cash + 1000, null);
  giveJinnang(engine, 0, ["略胜一筹"]);
  giveJinnang(engine, 1, []);
  pinDice(engine, "duel", [4, 5]);
  const controller = mount(engine);
  const sounds = observeSounds();
  await act(async () => {
    engine.submitCommand({ type: "declareBankruptcy" });
    controller.playDuelBatch(4000);
  });
  expect(controller.seatView.reaction?.canRespond).toBe(true);
  expect(useFxStore.getState().bankruptcyExit).toBeNull();
  await act(async () => find<HTMLButtonElement>(TESTIDS.reactionDecline)!.click());
  expect(engine.pendingReaction).toBeNull();
  expect(engine.winner).toBe(engine.players[1]);
  await clock.advance(CEREMONY.settleMs);
  expect(sounds).not.toContain("coinsBox");
});

it("末席破产判胜时，先播同次结算的破产仪式", async () => {
  const engine = seedEngine(["魏", "蜀"]);
  const lastSeat = (engine.roundAnchor + 1) % engine.players.length;
  armPhase(engine, { activeIndex: lastSeat });
  armDebt(engine, engine.activePlayer.cash + 1000, null);
  const controller = mount(engine);
  const sounds = observeSounds();

  await act(async () => {
    engine.submitCommand({ type: "declareBankruptcy" });
    controller.playCurrentBatch();
  });
  expect(engine.gameEvents.map(({ kind, turn }) => `${kind}@${turn}`)).toEqual([
    "assetTransferred@1",
    "bankruptcySwept@1",
    "playerBankrupt@1",
    "turnEnded@1",
    "roundEnded@1",
    "gameOver@1",
  ]);
  expect(sounds).toEqual(["bankrupt"]);
  expect(find(T.victoryScreen)).toBeNull();
  const survivor = engine.roundAnchor;
  const winnerMark = () =>
    find(survivor === 0 ? TESTIDS.seatSelf : TESTIDS.seat(survivor))?.getAttribute("aria-label");
  expect(winnerMark()).toBeNull();
  expect(find(TESTIDS.seatLocate(survivor))?.getAttribute("aria-label")).not.toContain("还差");
  await clock.advance(CEREMONY.blotAtMs);
  await clock.advance(CEREMONY.coinsAtMs - CEREMONY.blotAtMs);
  expect(sounds).toEqual(["bankrupt", "coinsBox"]);
  expect(winnerMark()).toBeNull();
  await clock.advance(CEREMONY.settleMs - CEREMONY.coinsAtMs);
  expect(winnerMark()).toBe(`${engine.players[survivor].guohao} · 胜者`);
  expect(find(T.victoryInfo)?.textContent).toContain("群雄尽灭");
  expect(find(T.victoryRankSeat(lastSeat))?.textContent).toContain("破产");
  finishVictorySeal();
  expect(sounds).toEqual(["bankrupt", "coinsBox", "victoryDrum", "victory"]);
});

it("末席破产吸附直达终榜，不补播退场和授印", async () => {
  const engine = seedEngine(["魏", "蜀"]);
  const last = 1 - engine.roundAnchor;
  armPhase(engine, { activeIndex: last });
  armDebt(engine, engine.activePlayer.cash + 1000, null);
  const controller = mount(engine);
  const sounds = observeSounds();
  setSnapPin(true);
  try {
    await act(async () => {
      engine.submitCommand({ type: "declareBankruptcy" });
      controller.playCurrentBatch();
    });
  } finally {
    setSnapPin(false);
  }
  expect(find(T.victoryInfo)?.textContent).toContain("群雄尽灭");
  expect(find<HTMLButtonElement>(T.victoryRestart)?.disabled).toBe(false);
  finishVictorySeal();
  await clock.advance(CEREMONY.settleMs);
  expect(sounds).toEqual([]);
});

it("断线期间跨批决胜，重开终局存档静显轮末实收和每轮签面", async () => {
  const engine = seedEngine(["魏", "蜀"]);
  armPhase(engine, { activeIndex: 1 - engine.roundAnchor, turnPhase: "EndTurn" });
  grantProperty(engine, 0, "prop-youzhou", 1);
  setCash(engine, 0, engine.targetNetWorth - 75);
  setCash(engine, 1, engine.targetNetWorth);
  giveJinnang(engine, 0, ["略胜一筹"]);
  giveJinnang(engine, 1, []);
  pinDice(engine, "duel", [3, 5, 6, 2]);
  finishTurn(engine);
  engine.submitCommand({
    type: "respondReaction",
    seat: 0,
    use: true,
    cardId: "略胜一筹",
    handIndex: 0,
  });
  const restored = makeSetupEngine(["魏", "蜀"]);
  restored.restoreFromSnapshot(JSON.parse(JSON.stringify(engine.snapshot())));
  const sounds = observeSounds();
  mount(restored);
  expect(find(T.victoryRankSeat(0))?.textContent).toContain("守城 +75 两");
  expect(find(T.victoryInfo)?.textContent).toContain("魏 3 + 2 = 5");
  expect(find(T.victoryInfo)?.textContent).toContain("魏 6 点");
  expect(find(TESTIDS.duelOverlay, document.body)).toBeNull();
  expect(sounds).toEqual([]);
});

async function arriveLevy(seat: number, inFlight?: () => void) {
  await clock.advance(cardImpactMs(false));
  const coin = find(TESTIDS.cashFly(seat), document.body)!;
  inFlight?.();
  await clock.advance(FX.cashFlyMs);
  await act(async () => coin.dispatchEvent(new Event("animationend", { bubbles: true })));
}

it("富甲天下一笔横征按实收同时揭晓三席变分和暂时名次", async () => {
  const engine = seedEngine(["魏", "蜀", "吴"]);
  armPhase(engine, { activeIndex: (engine.roundAnchor + 2) % 3, round: 7, turnNumber: 21 });
  armFirstTrend(engine, "富甲天下");
  setCash(engine, 0, 6);
  finishTurn(engine);
  armPhase(engine, { activeIndex: 1, turnPhase: "AwaitingJinnang" });
  for (const seat of engine.players.keys())
    giveJinnang(engine, seat, seat === 1 ? ["横征暴敛"] : []);
  const controller = mount(engine);
  const score = () => find(TESTIDS.worldTrend)!.getAttribute("aria-label");
  await act(async () => {
    expect(engine.submitCommand({ type: "useJinnang", cardId: "横征暴敛" })).toBeUndefined();
    controller.playDuelBatch(0);
  });
  expect(score()).toContain("本席第 1 名，现金持平");
  await arriveLevy(1);
  expect(score()).toContain("蜀+26 两，第 1 名");
  expect(score()).toContain("魏−6 两，第 2 名");
  expect(score()).toContain("吴−20 两，第 3 名");
});

it("横征分帧校准不倒扣余额，铜钱抵达只归账一次，恢复不补浮标或起签", async () => {
  const engine = seedEngine(["魏", "蜀"]);
  armPhase(engine, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
  giveJinnang(engine, 0, ["横征暴敛", "横征暴敛"]);
  giveJinnang(engine, 1, []);
  const controller = mount(engine);
  const sounds = observeSounds();
  const balances = () => [0, 1].map((seat) => Number(find(TESTIDS.seatCash(seat))!.textContent));
  const before = balances();
  const delta = () => find(TESTIDS.seatSelf)?.querySelector(".game-cash-float")?.textContent;
  const levy = () =>
    expect(engine.submitCommand({ type: "useJinnang", cardId: "横征暴敛" })).toBeUndefined();
  levy();
  await act(async () => controller.receiveCalibrationBatch());
  expect(balances()).toEqual(before);
  await act(async () => controller.resync());
  expect(balances()).toEqual(before);
  expect(delta()).toBeUndefined();
  await arriveLevy(0, () => expect(balances()).toEqual(before));
  expect(balances()).toEqual([before[0] + 20, before[1] - 20]);
  expect(delta()).toBe("+20 两");
  simulateBackgroundReturn();
  expect(balances()).toEqual([before[0] + 20, before[1] - 20]);
  expect(delta()).toBeUndefined();

  sounds.length = 0;
  levy();
  expect(engine.turnPhase).toBe("Roll");
  act(() => controller.resync(true));
  expect(balances()).toEqual(engine.players.map(({ cash }) => cash));
  expect(delta()).toBeUndefined();
  expect(sounds).toEqual([]);
});

it("横征实付让出领跑，到账才达标，反向征收跌回线下，实收反超", async () => {
  const engine = seedEngine(["魏", "蜀"], 1416, 22000);
  armPhase(engine, { activeIndex: 1 - engine.roundAnchor, turnPhase: "AwaitingDecision" });
  armLanding(engine, { kind: "PropertyAvailable", propertyId: "prop-wujun" });
  grantProperty(engine, 0, "prop-youzhou", 1);
  setCash(engine, 0, engine.targetNetWorth - 85);
  setCash(engine, 1, engine.targetNetWorth - 20);
  for (const seat of [0, 1]) giveJinnang(engine, seat, ["横征暴敛"]);
  const controller = mount(engine);
  const float = () => find(TESTIDS.seatSelf)?.querySelector(".game-cash-float")?.textContent;
  const leader = () => find(TESTIDS.seatLocate(1))!.getAttribute("aria-label");
  const change = (seat: number) => find(TESTIDS.seatLocate(seat))!.getAttribute("aria-description");
  await act(async () => {
    engine.submitCommand({ type: "endDecision" });
    controller.playDuelBatch(0);
  });
  const balance = engine.players[0].cash;
  expect(float()).toBe("+75 两");
  expect(change(0)).toContain("守城收益 +75 两，魏领跑");
  for (const seat of [1, 0]) {
    armPhase(engine, { activeIndex: seat, turnPhase: "AwaitingJinnang" });
    await act(async () => {
      engine.submitCommand({ type: "useJinnang", cardId: "横征暴敛" });
      controller.playDuelBatch(0);
    });
    expect(leader()).toContain(seat === 1 ? "还差 20 两" : "达标，待结算");
    if (seat === 1) expect(change(1)).not.toContain("横征暴敛");
    await arriveLevy(seat);
    expect(leader()).toContain(seat === 1 ? "达标，待结算" : "还差 20 两");
    expect(leader()).not.toContain("胜者");
    if (seat === 1) {
      expect(float()).toBe("−20 两");
      expect(change(0)).toContain("横征暴敛 −20 两，蜀领跑");
      expect(change(1)).toContain("横征暴敛 +20 两，达标待结算");
    }
  }
  expect(change(1)).toContain("横征暴敛 −20 两，跌回目标以下");
  expect(change(0)).toMatch(/横征暴敛 −20 两，蜀领跑.*横征暴敛 \+20 两，魏领跑/);
  expect(engine.players[0].cash).toBe(balance);
  expect(float()).toBe("−20 两+20 两");
});

it("减动八席横征，狭窄两端保留决策席实收和同端大笔实付，滚回接续原账", async () => {
  changeMotion("reduce");
  const engine = seedEngine(["魏", "蜀", "吴", "燕", "赵", "齐", "楚", "秦"]);
  armPhase(engine, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
  for (const seat of engine.players.keys())
    giveJinnang(engine, seat, seat === 0 ? ["横征暴敛", "急行令"] : []);
  setCash(engine, 5, 6);
  const controller = mount(engine);
  const rail = find(TESTIDS.seatRail)!;
  Object.defineProperties(rail, { clientHeight: { value: 120 }, scrollHeight: { value: 320 } });
  // happy-dom 不排版，棋子左侧只够每行一席，底沿有城匾。只核对公开结果的取舍。
  host.querySelector("#board-wrap")!.getBoundingClientRect = () => new DOMRect(0, 0, 220, 120);
  host.querySelector(".bv-pawn")!.getBoundingClientRect = () => new DOMRect(55, 0, 165, 120);
  host.querySelector("#bv-tiles [data-tile]")!.getBoundingClientRect = () =>
    new DOMRect(0, 78, 55, 36);
  const measure = HTMLElement.prototype.getBoundingClientRect;
  using _size = spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    const edge = this.closest(".seat-edge-receipts");
    if (!edge) return measure.call(this);
    const width =
      (this.hasAttribute("data-principal") ? this.dataset.principal! : this.textContent).length * 8;
    return new DOMRect(0, edge.classList.contains("below") ? 104 : 0, width, 16);
  });
  const scroll = (top: number) =>
    act(() => {
      rail.scrollTop = top;
      rail.dispatchEvent(new Event("scroll"));
    });
  scroll(80);
  await act(async () => {
    expect(engine.submitCommand({ type: "useJinnang", cardId: "横征暴敛" })).toBeUndefined();
    controller.playDuelBatch(0);
  });
  await clock.settle();
  const note = (seat: number) => find(TESTIDS.seatEdgeReceipt(seat))!;
  expect(note(0).style.visibility).toBe("visible");
  expect(note(0).dataset.decision).toBe("当前行动");
  expect(note(1).style.visibility).toBe("visible");
  expect(note(0).textContent).toBe("魏+126");
  expect(note(1).textContent).toBe("蜀−20");
  expect(note(6).style.visibility).toBe("visible");
  expect(note(6).textContent).toBe("楚−20");
  expect(note(7).style.visibility).toBe("visible");
  expect(note(7).textContent).toBe("秦−20");
  expect(note(5).style.visibility).toBe("hidden");
  const paid = engine.players.map(({ cash }) => String(cash));
  // 下一计进入限时待答，不再扣一遍，上一计仍按原席短留。
  armPhase(engine, { activeIndex: 3, turnPhase: "AwaitingJinnang" });
  giveJinnang(engine, 0, ["识破诡计"]);
  giveJinnang(engine, 3, ["横征暴敛"]);
  act(() => controller.resync());
  await act(async () => {
    expect(engine.submitCommand({ type: "useJinnang", cardId: "横征暴敛" })).toBeUndefined();
    controller.playDuelBatch(8000);
  });
  expect(note(0).dataset.decision).toBe("待答");
  expect(note(0).textContent).toBe("魏+126");
  expect(paid.map((_, seat) => find(TESTIDS.seatCash(seat))!.textContent)).toEqual(paid);
  expect(rail.scrollTop).toBe(80);
  scroll(0);
  expect(find(TESTIDS.seatEdgeReceipt(0)) === null).toBe(true);
  expect(find(TESTIDS.seatSelf)!.querySelector('[role="status"]')!.textContent).toBe("+126 两");
});

it("减动八席最近两席同额追赶，一席在屏外追平，归座保留原位，屏外不重复显示差额", async () => {
  changeMotion("reduce");
  const engine = seedEngine(["魏", "蜀", "吴", "燕", "赵", "齐", "楚", "秦"], 1416, 22000);
  armPhase(engine, { activeIndex: 7, turnPhase: "AwaitingJinnang" });
  for (const seat of engine.players.keys())
    giveJinnang(engine, seat, seat === 7 ? ["横征暴敛"] : []);
  setCash(engine, 0, 21920);
  setCash(engine, 6, 21760);
  setCash(engine, 7, 21760);
  const controller = mount(engine);
  const rail = find(TESTIDS.seatRail)!;
  Object.defineProperties(rail, { clientHeight: { value: 280 }, scrollHeight: { value: 320 } });
  act(() => rail.dispatchEvent(new Event("scroll")));
  const edge = () => find(TESTIDS.seatEdgeLead(7));
  const progress = (seat: number) => find(TESTIDS.seatLocate(seat))!.getAttribute("aria-label");
  for (const seat of [6, 7]) {
    expect(progress(seat)).toContain("距领跑还差 160 两");
    expect(find(TESTIDS.seatLocate(seat))!.parentElement!.textContent).not.toContain("160");
  }
  expect(edge()?.textContent).toBe("秦");
  await act(async () => {
    engine.submitCommand({ type: "useJinnang", cardId: "横征暴敛" });
    controller.playDuelBatch(0);
  });
  expect(rail.scrollTop).toBe(0);
  const payment = find(TESTIDS.seatEdgeReceipt(7))!;
  expect(payment.textContent).toBe("秦+140");
  expect(payment.dataset.cashShift).toBe("tie");
  expect(edge()).toBeNull();
  expect(find(TESTIDS.seatLocate(7))!.getAttribute("aria-description")).toContain(
    "横征暴敛 +140 两，魏、秦并列领跑",
  );
  act(() => controller.resync(true));
  expect(edge()?.textContent).toBe("秦");
  expect(progress(6)).toContain("距领跑还差 160 两");
  for (const seat of [0, 7]) {
    expect(progress(seat)).toContain("目标身价 22000 两，还差 100 两，并列领跑");
  }
  expect(rail.scrollTop).toBe(0);
  act(() => {
    rail.scrollTop = 40;
    rail.dispatchEvent(new Event("scroll"));
  });
  expect(edge()).toBeNull();
  await act(async () => find<HTMLButtonElement>(TESTIDS.topbarOverview)!.click());
  for (const seat of [0, 7]) {
    const row = find(TESTIDS.warlordsRow(seat), document)!;
    expect(row.textContent).toContain("并列领跑");
    expect(row.textContent).toContain("100 两");
  }
});

// 关中固定首动为蜀，魏掷 5 点走 4 格回都。只有蜀能应答决胜拼点。
function capitalDuel(activeIndex: number, guarding: boolean) {
  const engine = seedEngine(["魏", "蜀"], 1417);
  for (const seat of [0, 1]) {
    const capital = engine.players[seat].capitalIndex;
    placePlayer(engine, seat, (capital + engine.board.count - 4) % engine.board.count);
  }
  armPhase(engine, { activeIndex, turnPhase: "Roll" });
  pinDice(engine, "march", [5, 5]);
  pinDice(engine, "duel", [5, 3]);
  giveJinnang(engine, 0, []);
  giveJinnang(engine, 1, ["略胜一筹"]);
  setJinnangPiles(engine, Array(8).fill("横征暴敛"), []);
  if (guarding) grantProperty(engine, 1, "prop-youzhou", 1);
  setCash(engine, 0, 14000);
  setCash(engine, 1, guarding ? 14925 : 15000);
  return engine;
}

it.each([
  { when: "行军中", income: 75 },
  { when: "飞钱中", income: 75 },
  { when: "到账后", income: 75 },
  { when: "飞钱中", income: 0 },
])(
  "末席回都并列，$when 收到决胜结果仍按序归账一次（守城 $income 两）",
  async ({ when, income }) => {
    const engine = capitalDuel(0, income > 0);
    const before = engine.players.map((player) => player.cash);
    const controller = mount(engine, <GameScreen withBroadcast />);
    act(() => find<HTMLButtonElement>(TESTIDS.pileBroadcast)!.click());
    const sounds = observeSounds();
    const balances = () => [0, 1].map((seat) => Number(find(TESTIDS.seatCash(seat))?.textContent));
    const shift = (seat: number) =>
      find(TESTIDS.seatLocate(seat))!.getAttribute("aria-description");
    const decline = async () => {
      await act(async () => {
        engine.submitCommand({ type: "respondReaction", seat: 1, use: false });
        controller.playDuelBatch(0);
      });
      expect(engine.phase).toBe("GameOver");
      expect(host.textContent).not.toContain("决胜拼点胜出");
    };
    await act(async () => {
      engine.submitCommand({ type: "rollAndMove" });
      controller.playDuelBatch(8000);
    });
    await act(async () => nextFrame());
    await clock.frames(MARCH.maxSegMs);
    if (when === "行军中") await decline();
    expect(balances()).toEqual(before);
    for (let step = 1; step < 4; step++) {
      expect(host.textContent).not.toContain("驻跸");
      await clock.frames(MARCH.maxSegMs);
    }
    const coin = find(TESTIDS.cashFly(0), document.body)!;
    if (when === "飞钱中") await decline();
    expect(coin.isConnected).toBe(true);
    expect(balances()).toEqual(before);
    expect(host.textContent).toContain("驻跸");
    expect(host.textContent).toContain("4/5");
    expect(host.textContent).not.toContain("补给 +1000");
    expect(shift(0)).not.toContain("都城补给");
    expect(sounds).toEqual(["diceLand"]);
    await act(async () => {
      coin.dispatchEvent(new Event("animationend", { bubbles: true }));
    });
    if (when === "到账后") await decline();
    expect(balances()).toEqual([15000, 15000]);
    expect(host.textContent).toContain("补给 +1000");
    if (income > 0) {
      expect(shift(0)).toContain("都城补给 +1000 两，达标待结算，魏领跑");
      expect(shift(1)).toContain("守城收益 +75 两，达标待结算，魏、蜀并列领跑");
    } else expect(shift(0)).toContain("都城补给 +1000 两，达标待结算，魏、蜀并列领跑");
    // 补给与守城分账，后者在补给抵达同拍揭晓，两笔普通收入合响一次。
    expect(sounds).toEqual(["diceLand", "coin"]);
    await clock.advance(DUEL.curtainMs);
    expect(find(TESTIDS.duelSign(0), document.body)?.textContent?.trim()).toBe("魏五");
    await readDuel(DUEL.verdictMs);
    expect(shift(0)).not.toContain("待结算");
    expect(sounds.at(-1)).toBe("verdictChimeWin");
  },
);

it.each(["补给", "守城收益"])(
  "同席补给与守城收益，%s达标，减动和决胜待答时保留两笔",
  async (crossing) => {
    changeMotion("reduce");
    const engine = capitalDuel(0, false);
    grantIncomeCity(engine, 0, "县");
    const total = crossing === "补给" ? 15075 : 15000;
    setCash(engine, 0, total - 1075);
    setCash(engine, 1, total);
    const controller = mount(engine);
    await act(async () => {
      engine.submitCommand({ type: "rollAndMove" });
      controller.playDuelBatch(8000);
    });
    const note = () => find(TESTIDS.seatLocate(0))!.getAttribute("aria-description");
    expect(controller.seatView.snapshot.turnPhase).toBe("AwaitingReaction");
    expect(find(TESTIDS.seatCash(0))!.textContent).toBe(String(total));
    expect(find(TESTIDS.seatSelf)!.textContent).toContain("+1000 两+75 两");
    expect(note()).toContain(
      crossing === "补给"
        ? "都城补给 +1000 两，达标待结算，现金 15000 两"
        : "都城补给 +1000 两，现金 14925 两",
    );
    expect(note()).toContain(
      crossing === "补给"
        ? "守城收益 +75 两，魏、蜀并列领跑"
        : "守城收益 +75 两，达标待结算，魏、蜀并列领跑",
    );
    const before = note();
    await act(async () => root!.render(<GameScreen key="重挂" />));
    expect(note()).toBe(before);
    act(() => controller.resync(true));
    expect(note()).not.toContain("都城补给");
    expect(find(TESTIDS.seatLocate(0))!.getAttribute("aria-label")).toContain("并列领跑");
  },
);

it("回都途中可立即应答决胜，零防都城抵达才恢复，补给后再结守城收益", async () => {
  const engine = capitalDuel(0, true);
  const capital = engine.players[0].capitalIndex;
  setDefense(engine, 0, engine.board.at(capital).propertyId!, 0);
  giveJinnang(engine, 0, ["略胜一筹"]);
  giveJinnang(engine, 1, []);
  const controller = mount(engine, <GameScreen withBroadcast />);
  act(() => find<HTMLButtonElement>(TESTIDS.pileBroadcast)!.click());
  const sounds = observeSounds();
  const defense = () => host.querySelector(TESTIDS.city(capital))!.getAttribute("aria-description");
  const balances = () => [0, 1].map((seat) => Number(find(TESTIDS.seatCash(seat))?.textContent));
  await act(async () => {
    engine.submitCommand({ type: "rollAndMove" });
    controller.playDuelBatch(8000);
  });
  const reaction = controller.seatView.reaction!;
  expect(reaction.canRespond).toBe(true);
  expect(defense()).toContain("防御 0／40");
  expect(balances()).toEqual([14000, 14925]);
  await act(async () => nextFrame());
  await clock.frames(MARCH.maxSegMs);
  expect(controller.seatView.reaction!.deadlineAt).toBe(reaction.deadlineAt);
  await act(async () => find<HTMLButtonElement>(TESTIDS.reactionDecline)!.click());
  expect(engine.phase).toBe("GameOver");
  expect(defense()).toContain("防御 0／40");
  for (let step = 1; step < 4; step++) await clock.frames(MARCH.maxSegMs);
  expect(defense()).toContain("防御 40／40");
  expect(balances()).toEqual([14000, 14925]);
  expect(host.textContent).not.toContain("补给 +1000");
  // 决胜开窗与掷骰同拍，补给抵达再响铜钱声。
  expect([...sounds].sort()).toEqual(["diceLand", "reactionOpen"]);
  const coin = find(TESTIDS.cashFly(0), document.body)!;
  await act(async () => {
    coin.dispatchEvent(new Event("animationend", { bubbles: true }));
  });
  expect(balances()).toEqual([15000, 15000]);
  expect(host.textContent).toContain("补给 +1000");
  expect(sounds.slice(2)).toEqual(["coin"]);
});

it("两席接连回都后立即决胜，只撤掉前一回合的行军与补给", async () => {
  const engine = capitalDuel(1, true);
  setCash(engine, 1, 13925);
  const controller = mount(engine);
  const sounds = observeSounds();
  await act(async () => {
    engine.submitCommand({ type: "rollAndMove" });
    controller.playDuelBatch(0);
    engine.submitCommand({ type: "useJinnang", cardId: null });
    controller.playDuelBatch(0);
    engine.submitCommand({ type: "rollAndMove" });
    controller.playDuelBatch(8000);
    engine.submitCommand({ type: "respondReaction", seat: 1, use: false });
    controller.playDuelBatch(0);
  });
  expect(engine.phase).toBe("GameOver");
  expect(find(TESTIDS.seatCash(1))?.textContent).toBe("14925");
  expect(find(TESTIDS.seatCash(0))?.textContent).toBe("14000");
  await act(async () => nextFrame());
  for (let step = 0; step < 4; step++) await clock.frames(MARCH.maxSegMs);
  expect(find(TESTIDS.cashFly(1), document.body)).toBeNull();
  expect(find(TESTIDS.cashFly(0), document.body)).not.toBeNull();
  expect(sounds.filter((sound) => sound === "diceLand")).toHaveLength(1);
});

it("停留在上一回合的行军明细时，末席回都后仍等决胜判词才标出胜者", async () => {
  const engine = capitalDuel(1, true);
  setCash(engine, 1, 13925);
  const controller = mount(engine, <GameScreen withBroadcast />);
  await act(async () => {
    engine.submitCommand({ type: "rollAndMove" });
    controller.playDuelBatch(0);
  });
  act(() => find<HTMLButtonElement>(TESTIDS.pileBroadcast)!.click());
  const history = host.querySelector('[aria-label="最近回合播报"]')!;
  const row = Array.from(history.querySelectorAll("button")).find((button) =>
    button.textContent.includes("掷骰"),
  )!;
  await act(async () => row.click());
  expect(row.getAttribute("aria-expanded")).toBe("true");
  await act(async () => {
    engine.submitCommand({ type: "useJinnang", cardId: null });
    controller.playDuelBatch(0);
    engine.submitCommand({ type: "rollAndMove" });
    controller.playDuelBatch(8000);
  });
  await act(async () => nextFrame());
  await clock.frames(MARCH.maxSegMs);
  await act(async () => {
    engine.submitCommand({ type: "respondReaction", seat: 1, use: false });
    controller.playDuelBatch(0);
  });
  const winner = () => find(TESTIDS.seatSelf)!.getAttribute("aria-label");
  expect(winner()).toBeNull();
  for (let step = 1; step < 4; step++) await clock.frames(MARCH.maxSegMs);
  const coin = find(TESTIDS.cashFly(0), document.body)!;
  await act(async () => {
    coin.dispatchEvent(new Event("animationend", { bubbles: true }));
  });
  await clock.advance(DUEL.curtainMs);
  expect(find(TESTIDS.duelSign(0), document.body)?.textContent?.trim()).toBe("魏五");
  expect(winner()).toBeNull();
  await readDuel(DUEL.verdictMs);
  expect(winner()).toBe("魏 · 胜者");
});

it("决胜反应立即可答，判词不重响上一批的守城收益", async () => {
  const engine = seedEngine(["魏", "蜀"]);
  const last = 1 - engine.roundAnchor;
  armPhase(engine, { activeIndex: last, turnPhase: "AwaitingDecision" });
  armLanding(engine, { kind: "PropertyAvailable", propertyId: "prop-wujun" });
  grantProperty(engine, 0, "prop-youzhou", 1);
  setCash(engine, 0, engine.targetNetWorth - 75);
  setCash(engine, 1, engine.targetNetWorth);
  giveJinnang(engine, 0, ["略胜一筹"]);
  giveJinnang(engine, 1, []);
  pinDice(engine, "duel", [5, 5]);
  const controller = mount(engine, <GameScreen withBroadcast />);
  const sounds = observeSounds();

  await act(async () => {
    engine.submitCommand({ type: "endDecision" });
    controller.playDuelBatch(8000);
  });
  expect(engine.turnPhase).toBe("AwaitingReaction");
  expect(engine.pendingReaction?.view.kind).toBe("pindian");
  expect(engine.players[0].cash).toBe(engine.players[1].cash);
  expect(find(TESTIDS.cashFly(0), document.body)).toBeNull();
  expect(find(TESTIDS.seatCash(0))?.textContent).toBe(String(engine.targetNetWorth));
  expect(sounds.filter((sound) => sound === "coin")).toEqual(["coin"]);

  await act(async () => {
    engine.submitCommand({
      type: "respondReaction",
      seat: 0,
      use: true,
      cardId: "略胜一筹",
      handIndex: 0,
    });
    controller.playDuelBatch(0);
  });
  expect(
    engine.gameEvents.filter(({ kind }) => kind === "duelResolved" || kind === "gameOver"),
  ).toMatchObject([
    {
      kind: "duelResolved",
      sides: [
        { seat: 0, roll: 5, bonus: 2 },
        { seat: 1, roll: 5 },
      ],
      winnerSeat: 0,
    },
    { kind: "gameOver", seat: 0 },
  ]);
  act(() => find<HTMLButtonElement>(TESTIDS.pileBroadcast)!.click());
  expect(find(T.victoryScreen)).toBeNull();
  expect(sounds.filter((sound) => sound === "coin")).toEqual(["coin"]);
  expect(find(TESTIDS.duelOverlay, document.body)).not.toBeNull();
  // 应答时已经公开的原骰，在收窗后的第一拍仍然可读。
  const face = () => find(TESTIDS.duelSign(0), document.body)?.textContent?.trim();
  expect(face()).toBe("魏五");
  await clock.advance(DUEL.curtainMs);
  expect(sounds).not.toContain("diceLand");
  expect(face()).toBe("魏五");
  expect(host.textContent?.includes("决胜拼点胜出")).toBe(false);
  await readDuel(DUEL.landMs);
  expect(face()).toBe("魏五+2 = 7");
  expect(host.textContent?.includes("决胜拼点胜出")).toBe(false);
  await readDuel(DUEL.verdictMs - DUEL.landMs);
  expect(host.textContent?.includes("决胜拼点胜出")).toBe(true);
  expect(sounds.at(-1)).toBe("verdictChimeWin");
  await readDuel(DUEL.holdMs);
  await clock.advance(DUEL.fadeOutMs);
  expect(find(T.victoryTitle)?.textContent).toBe("魏获胜");
});

function prizeReceipts(controller: WiringController) {
  const end = controller.publicActions.getState().find(({ kind }) => kind === "roundEnd")!;
  return end.actions[0].receipts;
}

it("竞赛判词前不剧透，归座保留领奖草选，可返回改选且确认只提交一次", async () => {
  using back = androidBack();
  const engine = seedEngine(["魏", "蜀", "吴"]);
  prepareContestDuel(engine);
  engine.gainSkill(0, "delongwangshu");
  const [first, third] = engine.treasureDeck.filter(({ name }) => name === "青囊书残卷");
  const second = engine.treasureDeck.find(({ name }) => name === "小斛")!;
  setTreasureDeck(engine, [first, second, third]);
  giveJinnang(engine, 0, ["略胜一筹"]);
  pinDice(engine, "duel", [6, 6, 5]);
  const controller = mount(engine);
  press(TESTIDS.worldTrend);
  await clock.settle();
  expect(find(TESTIDS.trendStandings, document)).not.toBeNull();
  await act(async () => {
    engine.submitCommand({ type: "endDecision" });
    controller.playDuelBatch(8000);
  });
  expect(controller.seatView.reaction?.canRespond).toBe(true);
  expect(find(TESTIDS.trendStandings, document)).toBeNull();
  expect(find(TESTIDS.worldTrend)).toBeNull();
  expect(host.textContent).toContain("猛攻时刻 · 竞赛拼点");
  expect(find(TESTIDS.reactionText)!.contains(document.activeElement)).toBe(true);
  await act(async () => find<HTMLButtonElement>(TESTIDS.reactionConfirm)!.click());
  expect(engine.trendContest).toMatchObject({ winnerSeat: 0 });
  expect(find(T.contestPrizeConfirm)).toBeNull();
  await clock.advance(DUEL.curtainMs);
  await readDuel(DUEL.landMs);
  await readDuel(DUEL.verdictMs - DUEL.landMs);
  expect(find(T.scrollTitle)?.textContent).toBe("猛攻时刻");
  using commands = spyOn(engine, "submitCommand");
  expect(find<HTMLButtonElement>(T.contestPrizeConfirm)!.disabled).toBe(true);
  const cards = find(T.contestPrizeOption(1))!;
  expect(cards.textContent).toContain("7 张");
  expect(cards.textContent).not.toContain("投石");
  const treasures = controller.seatView.contestPrize!.candidates[2].treasures;
  const preview = () => find(T.contestPrizeOption(2))!.textContent;
  for (const { name } of treasures) expect(preview()).toContain(name);
  press(T.contestPrizeOption(0));
  await act(async () => {
    controller.discardPresentation();
    controller.resync(true);
  });
  expect(find(TESTIDS.worldTrend)).toBeNull();
  expect(find(TESTIDS.duelOverlay, document.body)).toBeNull();
  expect(find(T.victoryScreen)).toBeNull();
  for (const { name } of treasures) expect(preview()).toContain(name);
  expect(find(T.contestPrizeOption(0))!.getAttribute("aria-pressed")).toBe("true");
  press(TESTIDS.modalMinimize);
  expect(find(TESTIDS.worldTrend)).toBeNull();
  back.press();
  expect(find(T.contestPrizeOption(0))!.getAttribute("aria-pressed")).toBe("true");
  back.press();
  expect(find<HTMLButtonElement>(T.contestPrizeConfirm)!.disabled).toBe(true);
  press(T.contestPrizeOption(1));
  press(T.contestPrizeOption(2));
  const balance = controller.seatView.snapshot.players[0].cash;
  expect(find(T.scrollShell)!.querySelector('[role="status"]')!.textContent).toContain(
    `现银 ${balance} 两`,
  );
  expect(commands).not.toHaveBeenCalled();
  await act(async () => {
    const confirm = press(T.contestPrizeConfirm);
    confirm.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
  });
  expect(commands.mock.calls).toEqual([[{ type: "chooseContestPrize", index: 2 }]]);
  expect(controller.seatView.snapshot.contestPrize).toEqual({
    seat: 0,
    kind: "treasure",
    treasures,
  });
  const payments = () => {
    const end = controller.publicActions.getState().find(({ kind }) => kind === "roundEnd")!;
    const { players, log } = controller.seatView.snapshot;
    return seatCashEntries(0, readSeatBoard(players, engine), end, end.actions[0], log);
  };
  const expected = [
    { reason: "招财进宝", amount: 75, detail: "魏领取竞赛珍宝 · 第 1 件青囊书残卷" },
    { reason: "招财进宝", amount: 75, detail: "魏领取竞赛珍宝 · 第 2 件小斛" },
    { reason: "招财进宝", amount: 75, detail: "魏领取竞赛珍宝 · 第 3 件青囊书残卷" },
  ];
  expect(payments()).toMatchObject(expected);
  expect(controller.seatView.snapshot.players[0].cash).toBe(balance + 225);
  expect(useFxStore.getState().seals.filter(({ char }) => char === "得")).toHaveLength(1);
  expect(find(T.contestPrizeConfirm)).toBeNull();
  await act(async () => controller.resync(true));
  expect(payments()).toMatchObject(expected);
  expect(find(TESTIDS.worldTrend)).toBeNull();
  await act(async () => find(TESTIDS.settingsButton)!.click());
  await act(async () => find(TESTIDS.settingsWarReport, document)!.click());
  expect(find(TESTIDS.logDrawer, document)!.textContent).toContain(
    "魏 领取「猛攻时刻」奖励 「青囊书残卷」、「小斛」、「青囊书残卷」",
  );
  back.press();
});

it("招财进宝逐件到账达标，归座终榜按实收判胜", () => {
  const engine = seedEngine(["魏", "蜀", "吴"]);
  prepareContestDuel(engine);
  pinDice(engine, "duel", [6, 5, 4]);
  setCash(engine, 0, engine.targetNetWorth - 225);
  engine.gainSkill(0, "delongwangshu");
  engine.submitCommand({ type: "endDecision" });
  engine.submitCommand({ type: "chooseContestPrize", index: 2 });
  mount(engine);
  expect(find(T.victoryTitle)?.textContent).toBe("魏获胜");
  expect(find(TESTIDS.worldTrend)).toBeNull();
  expect(find(T.victoryInfo)?.textContent).toContain(`${engine.targetNetWorth} 两`);
});

it("旁观席在竞赛拼点时收到三件珍宝，判词退场后才揭晓件数和技能收入", async () => {
  const engine = seedEngine(["魏", "蜀", "吴"]);
  prepareContestDuel(engine);
  pinDice(engine, "duel", [5, 6, 4]);
  engine.gainSkill(1, "delongwangshu");
  const controller = mount(engine);
  const before = engine.players[1].treasures.length;
  const count = () => find(TESTIDS.seatAttr(1, "treasure"))!.textContent;
  await act(async () => {
    expect(engine.submitCommand({ type: "endDecision" })).toBeUndefined();
    controller.playDuelBatch(0);
    expect(engine.submitCommand({ type: "chooseContestPrize", index: 2 })).toBeUndefined();
    controller.playDuelBatch(0);
  });
  expect(engine.players[1].treasures).toHaveLength(before + 3);
  expect(count()).toBe(String(before));
  const cash = () => find(TESTIDS.seatCash(1))!.textContent;
  const prior = cash();
  await clock.advance(DUEL.curtainMs);
  await clock.advance(DUEL.windupMs);
  await clock.advance(DUEL.shakeMs);
  await clock.advance(DUEL.clackGapMs);
  await clock.advance(DUEL.clackGapMs);
  await readDuel(DUEL.verdictMs);
  expect(cash()).toBe(prior);
  expect(count()).toBe(String(before));
  await readDuel(DUEL.holdMs);
  await clock.advance(DUEL.fadeOutMs);
  expect(count()).toBe(String(before + 3));
  expect(cash()).toBe(String(Number(prior) + 225));
});

it("仅剩银两自动领奖，拼点判词前余额不提前揭晓获奖席", async () => {
  const engine = seedEngine(["魏", "蜀", "吴"]);
  prepareContestDuel(engine);
  pinDice(engine, "duel", [5, 6, 4]);
  setJinnangPiles(engine, [], []);
  setTreasureDeck(engine, []);
  const controller = mount(engine);
  const balance = engine.players[1].cash;
  const assets = () => find(TESTIDS.seatLocate(1))!.getAttribute("aria-label");
  await act(async () => {
    engine.submitCommand({ type: "endDecision" });
    controller.playDuelBatch(0);
  });
  expect(controller.seatView.snapshot.contestPrize).toEqual({ seat: 1, kind: "cash", cash: 1000 });
  expect(find(TESTIDS.worldTrend)).toBeNull();
  await clock.advance(DUEL.curtainMs);
  expect(find(TESTIDS.duelVerdict, document)?.dataset.verdict).toBe("pending");
  expect(assets()).toContain(`现金 ${balance} 两`);
  await clock.advance(DUEL.windupMs);
  await clock.advance(DUEL.shakeMs);
  await clock.advance(DUEL.clackGapMs);
  await clock.advance(DUEL.clackGapMs);
  await readDuel(DUEL.verdictMs);
  expect(assets()).toContain(`现金 ${balance} 两`);
  await readDuel(DUEL.holdMs);
  await clock.advance(DUEL.fadeOutMs);
  expect(assets()).toContain(`现金 ${balance + 1000} 两`);
  expect(find(T.contestPrizeConfirm)).toBeNull();
});

it("两项可领时，点置灰锦囊不改动草选，确认银两当轮达标", async () => {
  const engine = seedEngine(["魏", "蜀", "吴"]);
  prepareContestDuel(engine);
  pinDice(engine, "duel", [6, 5, 4]);
  setCash(engine, 0, 14000);
  setJinnangPiles(engine, ["投石"], []);
  engine.submitCommand({ type: "endDecision" });
  const controller = mount(engine);
  const unavailable = find<HTMLButtonElement>(T.contestPrizeOption(1))!;
  expect(unavailable.disabled).toBe(true);
  expect(unavailable.textContent).toContain(
    controller.seatView.contestPrize!.candidates[1].unavailableReason!,
  );
  press(T.contestPrizeOption(0));
  press(T.contestPrizeOption(1));
  expect(find(T.contestPrizeOption(0))!.getAttribute("aria-pressed")).toBe("true");
  await act(async () => {
    press(T.contestPrizeConfirm);
  });
  expect(controller.seatView.snapshot).toMatchObject({
    phase: "GameOver",
    round: 9,
    contestPrize: { seat: 0, kind: "cash", cash: 1000 },
  });
  expect(prizeReceipts(controller)).toMatchObject([
    { kind: "notice", seat: 0, figure: { kind: "money", amount: 1000 } },
  ]);
});

async function closeThreeSeatDuel({ withBroadcast = false } = {}) {
  const engine = seedEngine(["魏", "青", "滇"]);
  armPhase(engine, { activeIndex: 0, turnPhase: "EndTurn" });
  for (const seat of engine.players.keys()) {
    setCash(engine, seat, engine.targetNetWorth);
    giveJinnang(engine, seat, seat === 1 ? ["略胜一筹"] : ["修缮"]);
  }
  pinDice(engine, "duel", [6, 4, 2, 6, 3]);
  const controller = mount(engine, <GameScreen withBroadcast={withBroadcast} />);
  act(() =>
    find<HTMLButtonElement>(withBroadcast ? TESTIDS.pileBroadcast : TESTIDS.pileSkills)!.click(),
  );
  const sounds = observeSounds();
  const sign = (seat: number) => find(TESTIDS.duelSign(seat), document.body);
  const reading = (seat: number) => sign(seat)?.getAttribute("aria-label");
  const verdict = () =>
    find(TESTIDS.duelOverlay, document.body)!.querySelector('[role="status"]')!.textContent;
  await act(async () => {
    finishTurn(engine);
    controller.playDuelBatch(0);
  });
  expect(reading(1)).toBe("青，原骰 4 点");
  await act(async () => {
    engine.submitCommand({
      type: "respondReaction",
      seat: 1,
      use: true,
      cardId: "略胜一筹",
      handIndex: 0,
    });
    controller.playDuelBatch(0);
  });
  return { reading, verdict, sounds };
}

it("决胜长帧期间原骰、加点和判词各自留到可读，切为减动直接查统计", async () => {
  const { reading, verdict, sounds } = await closeThreeSeatDuel();
  // #2076 首录两段长帧。定时器继续到期，但 WebView 暂无绘制机会。
  let frameMs = 2703;
  using _request = spyOn(window, "requestAnimationFrame").mockImplementation((callback) =>
    window.setTimeout(() => callback(performance.now()), frameMs),
  );
  using _cancel = spyOn(window, "cancelAnimationFrame").mockImplementation((id) =>
    window.clearTimeout(id),
  );
  await clock.advance(DUEL.curtainMs);
  await clock.advance(2702.9);
  expect(reading(1)).toBe("青，原骰 4 点");
  frameMs = 16;
  await clock.advance(33);
  await clock.advance(DUEL.landMs);
  expect(reading(1)).toContain("加 2，拼点值 6 点");
  expect(sounds).not.toContain("verdictChime");
  await clock.advance(32);
  frameMs = 3523;
  await clock.advance(DUEL.verdictMs - DUEL.landMs);
  expect(verdict()).toContain("魏、青重掷");
  await clock.advance(3522.1);
  expect(verdict()).toContain("魏、青重掷");
  expect(find(TESTIDS.seatSelf)!.getAttribute("aria-label")).toBeNull();
  changeMotion("reduce");
  await clock.settle();
  expect(find(TESTIDS.duelOverlay, document)).toBeNull();
  expect(find(T.victoryInfo)?.textContent).toContain("青 4 + 2 = 6 点，重掷");
  expect(find(T.victoryInfo)?.textContent).toContain("滇 2 点");
  expect(find(T.victoryInfo)?.textContent).toContain("魏 6 点，获胜");
  expect(sounds).not.toContain("verdictChimeWin");
  await act(async () => find<HTMLButtonElement>(T.victoryStatistics)!.click());
  expect(find(T.statisticsChartSeat(0), document)).not.toBeNull();
  await act(async () => find<HTMLButtonElement>(T.statisticsBack, document)!.click());
});

it("三席决胜的读屏只报公开原骰和实际加点，判词拍才报重掷席或胜者", async () => {
  const { reading, verdict, sounds } = await closeThreeSeatDuel({ withBroadcast: true });
  await clock.advance(DUEL.curtainMs);
  expect(reading(1)).toBe("青，原骰 4 点");
  await readDuel(DUEL.landMs);
  expect(reading(1)).toBe("青，原骰 4 点，加 2，拼点值 6 点");
  expect(verdict()).not.toContain("重掷");
  await readDuel(DUEL.verdictMs - DUEL.landMs);
  expect(verdict()).toContain("魏、青重掷");
  expect(sounds.at(-1)).toBe("verdictChime");
  await readDuel(DUEL.holdMs);
  expect(reading(2)).toContain("滇，原骰 2 点");
  await clock.advance(DUEL.windupMs);
  await clock.advance(DUEL.rerollShakeMs / 2);
  expect(reading(0)).not.toMatch(/点|胜/);
  await clock.advance(DUEL.rerollShakeMs / 2);
  await clock.advance(DUEL.clackGapMs);
  expect([reading(0), reading(1)]).toEqual(["魏，原骰 6 点", "青，原骰 3 点"]);
  expect(verdict()).not.toMatch(/获胜|胜者/);
  expect(find(TESTIDS.seatSelf)!.getAttribute("aria-label")).toBeNull();
  expect(host.textContent).not.toContain("决胜拼点胜出");
  await readDuel(DUEL.verdictMs);
  expect(verdict()).toContain("魏获胜");
  expect(find(TESTIDS.seatSelf)!.getAttribute("aria-label")).toBe("魏 · 胜者");
  expect(host.textContent).toContain("决胜拼点胜出");
  expect(sounds.at(-1)).toBe("verdictChimeWin");
  // 判词已出、画卷未接管时回前台，已完成的判词不再重播或补落印。
  const played = [...sounds];
  simulateBackgroundReturn();
  await clock.advance(DUEL.holdMs);
  expect(find(TESTIDS.duelOverlay, document.body)).toBeNull();
  const history = find(T.victoryInfo)!;
  expect(history.textContent).toContain("青 4 + 2 = 6 点，重掷");
  expect(history.textContent).toContain("魏 6 点，获胜");
  finishVictorySeal();
  expect(sounds).toEqual(played);
});

it("略胜一筹追平后只给领先席重掷，独立截止立即可答，减少动态效果直接查读判词", async () => {
  const engine = seedEngine(["魏", "蜀", "吴"]);
  armPhase(engine, { activeIndex: 0, phase: "Playing", turnPhase: "EndTurn" });
  for (const seat of [0, 1, 2]) setCash(engine, seat, engine.targetNetWorth);
  giveJinnang(engine, 0, ["略胜一筹"]);
  giveJinnang(engine, 1, ["略胜一筹"]);
  giveJinnang(engine, 2, []);
  pinDice(engine, "duel", [6, 4, 2, 4, 4, 4, 3]);
  const controller = mount(engine);
  changeMotion("reduce");
  const sounds = observeSounds();
  const points = (seat: number) => find(TESTIDS.duelSign(seat), document.body)?.textContent?.trim();
  await act(async () => {
    finishTurn(engine);
    controller.playDuelBatch(4000);
  });
  const first = controller.seatView.reaction!;
  expect(first.canRespond).toBe(true);
  expect([points(0), points(1), points(2)]).toEqual(["魏六", "蜀四", "吴二"]);
  await act(async () => find<HTMLButtonElement>(TESTIDS.reactionDecline)!.click());
  await act(async () => {
    engine.submitCommand({
      type: "respondReaction",
      seat: 1,
      use: true,
      cardId: "略胜一筹",
      handIndex: 0,
    });
    controller.playDuelBatch(11000);
  });
  const next = controller.seatView.reaction!;
  expect(next.seq).toBeGreaterThan(first.seq);
  expect(next.deadlineAt!).toBeGreaterThan(first.deadlineAt!);
  expect(next.canRespond).toBe(true);
  expect([points(0), points(1), points(2)]).toEqual(["魏四", "蜀四", "吴二"]);
  await act(async () => {
    engine.submitCommand({ type: "respondReaction", seat: 0, use: false });
    controller.playDuelBatch(8000);
  });
  const last = controller.seatView.reaction!;
  simulateBackgroundReturn();
  expect([points(0), points(1), points(2)]).toEqual(["魏四", "蜀三", "吴二"]);
  const history = host.querySelector('[aria-label="决胜拼点记录"]')!;
  expect(history.querySelectorAll("li")).toHaveLength(2);
  expect(history.textContent).toContain("蜀 4 + 2 = 6 点，重掷");
  expect(history.closest("[inert]")).toBeNull();
  expect(controller.seatView.reaction?.deadlineAt).toBe(last.deadlineAt);
  changeMotion("no-preference");
  let terminal!: NonNullable<ReturnType<typeof useGameStore.getState>["snapshot"]>;
  await act(async () => {
    find<HTMLButtonElement>(TESTIDS.reactionConfirm)!.click();
    // 收窗后、签面出队前替换显示快照，上一轮淘汰席的原骰仍取收窗时的事实。
    terminal = useGameStore.getState().snapshot!;
    useGameStore.setState({
      snapshot: { ...terminal, statistics: { ...terminal.statistics!, duels: [] } },
    });
  });
  expect(engine.players[0].jinnangHand).toEqual([]);
  expect([points(0), points(1), points(2)]).toEqual(["魏四", "蜀三", "吴二"]);
  expect(find(TESTIDS.seatSelf)!.getAttribute("aria-label")).toBeNull();
  act(() => useGameStore.setState({ snapshot: terminal }));
  changeMotion("reduce");
  await clock.advance(DUEL.curtainMs + DUEL.verdictMs);
  expect(find(T.victoryTitle)?.textContent).toBe("魏获胜");
  expect(find(T.victoryInfo)?.textContent).toContain("蜀 4 + 2 = 6");
  expect(find(T.victoryInfo)?.textContent).toContain("魏 4 + 2 = 6");
  expect(sounds.filter((sound) => sound === "reactionOpen")).toHaveLength(3);
  expect(sounds).not.toContain("diceLand");
  expect(sounds).not.toContain("verdictChimeWin");
  expect(sounds.slice(-2)).toEqual(["victoryDrum", "victory"]);
});

it.each([
  { motion: "no-preference", cash: 13000, route: "直达" },
  { motion: "no-preference", cash: 14000, route: "直达" },
  { motion: "reduce", cash: 13000, route: "直达" },
  { motion: "reduce", cash: 13000, route: "经过己城" },
  { motion: "reduce", cash: 14000, route: "直达" },
] as const)(
  "回都抵达才恢复零防都城，补给归账后交给下席或胜利画卷 · $cash 两 · $motion · $route",
  async ({ motion, cash, route }) => {
    dom.settings.device.prefersReducedMotion = motion;
    const engine = seedEngine(["魏", "蜀"]);
    const seat = engine.roundAnchor;
    const capital = engine.players[seat].capitalIndex;
    setDefense(engine, seat, engine.board.at(capital).propertyId!, 0);
    if (route === "经过己城")
      grantProperty(engine, seat, engine.board.at(capital - 1).propertyId, 1);
    placePlayer(engine, seat, (capital + engine.board.count - 2) % engine.board.count);
    armPhase(engine, { turnPhase: "Roll" });
    pinDice(engine, "march", [3]);
    setCash(engine, seat, cash);
    // 下席没有可用牌，未判胜时会直接进入自动掷骰。
    giveJinnang(engine, 1 - seat, []);
    setJinnangPiles(engine, ["横征暴敛", "识破诡计", "识破诡计"], []);
    const controller = mount(engine, <GameScreen withBroadcast={motion === "no-preference"} />);
    act(() => find<HTMLButtonElement>(TESTIDS.jinnangToggle)!.click());
    const sounds = observeSounds();

    await act(async () => {
      engine.submitCommand({ type: "rollAndMove" });
      controller.playDuelBatch(0);
    });
    if (motion === "no-preference") {
      const defense = () =>
        host.querySelector(TESTIDS.city(capital))!.getAttribute("aria-description");
      const status = () =>
        host.querySelector('[aria-label="事件播报"][role="status"]')?.textContent;
      expect(defense()).toContain("防御 0／40");
      expect(status()).toBeUndefined();
      expect(find(TESTIDS.jinnangRack)).not.toBeNull();
      await act(async () => nextFrame());
      await clock.frames(MARCH.maxSegMs);
      expect(defense()).toContain("防御 0／40");
      expect(status()).toBeUndefined();
      act(() => find<HTMLButtonElement>(TESTIDS.pileBroadcast)!.click());
      expect(status()).toContain("魏");
      expect(status()).toContain("骰 3");
      expect(status()).toContain("1/3");
      expect(status()).not.toContain("伤害榜已清空");
      act(() => find<HTMLButtonElement>(TESTIDS.jinnangToggle)!.click());
      await clock.frames(MARCH.maxSegMs);
      expect(defense()).toContain("防御 40／40");
      const progress = host.querySelector('[aria-label="行军进度"]')!.textContent;
      expect(progress).toContain("2/3");
      expect(progress).toContain(`驻跸${engine.board.at(capital).name}`);
      expect(progress).toContain("余 1 步作废");
      expect(progress).toContain("补给在途 1000 两");
      act(() => find<HTMLButtonElement>(TESTIDS.pileBroadcast)!.click());
      expect(status()).toContain("2/3");
      expect(status()).toContain("驻跸");
      expect(status()).toContain("余 1 步作废");
      expect(status()).toContain("防御 +40 · 伤害榜已清空");
      expect(status()).toContain("补给在途 +1000");
      if (cash === 14000) expect(status()).toContain("14000→15000 两 · 达标");
      expect(sounds).toEqual(["diceLand"]);
      const coin = find(TESTIDS.cashFly(seat), document.body)!;
      expect(coin).not.toBeNull();
      expect(find(T.victoryScreen) === null).toBe(true);
      expect(find(TESTIDS.seatCash(seat))?.textContent).toBe(String(cash));
      await act(async () => {
        coin.dispatchEvent(new Event("animationend", { bubbles: true }));
      });
      if (cash === 13000) {
        expect(status()).toContain("补给 +1000");
        expect(status()).not.toContain("在途");
        act(() => find<HTMLButtonElement>(TESTIDS.jinnangToggle)!.click());
      } else {
        expect(sounds.slice(-2)).toEqual(["coin", "victoryDrum"]);
      }
    } else {
      expect(sounds).not.toContain("jinnangDraw");
    }
    if (cash === 13000) {
      expect(find(TESTIDS.seatCash(seat))!.textContent).toBe("14000");
      expect(find(TESTIDS.seatLocate(1 - seat))!.getAttribute("aria-label")).toContain(
        "当前回合 2",
      );
      expect(find(TESTIDS.seatRail)!.querySelector("[aria-current]")).toBeNull();
      expect(find(TESTIDS.decisionProgress)!.textContent).toBe("自动掷骰");
      return;
    }
    const result = find(T.victoryRankSeat(seat))?.textContent;
    expect(result).toContain("15000 两");
    expect(result).toContain("补给 +1000 两");
    expect(result).not.toContain("守城");
    const played = [...sounds];
    simulateBackgroundReturn();
    finishVictorySeal();
    expect(sounds).toEqual(played);
    expect(find<HTMLButtonElement>(T.victoryRestart)?.disabled).toBe(false);
  },
);

it("恢复已结束的双席对局时立即显示实际都城与终榜，断线后仍可再战", async () => {
  using back = androidBack();
  const engine = seedEngine(["魏", "蜀"]);
  const debtor = engine.activePlayer;
  const controller = mount(engine);
  const sounds = observeSounds();
  act(() => {
    engine.payOrLiquidate(debtor, null, debtor.cash + 1000);
    engine.declareBankruptcy();
    controller.resync();
  });
  const rows = Array.from(find(T.victoryStandings)!.querySelectorAll("li"));
  expect(rows).toHaveLength(2);
  expect(rows[1].textContent).toContain(debtor.guohao);
  expect(rows[1].textContent).toContain("破产");
  expect(find(T.victoryInfo)?.textContent).toContain("群雄尽灭");
  const capital = engine.board.at(engine.winner!.capitalIndex);
  const victory = find(T.victoryScreen)!;
  expect(find(TESTIDS.cityLedgerThumb(capital.propertyId!), victory) !== null).toBe(true);
  expect(victory.querySelectorAll("figure").length).toBe(1);
  finishVictorySeal();
  expect(sounds).toEqual([]);
  await act(async () => useNetStore.getState().setConnection("gaveUp"));
  expect(find(TESTIDS.connectionBanner, document) === null).toBe(true);
  press(T.victoryStatistics);
  press(T.statisticsCategory("economy"));
  press(T.statisticsTurns);
  const review = () => find(T.victoryTurns, document);
  expect(review()?.textContent).toContain("群雄尽灭");
  expect(review()?.textContent).toContain(debtor.guohao);
  const live = review()!.textContent;
  act(() => controller.resync(true));
  expect(review()?.textContent).toContain("群雄尽灭");
  back.press();
  expect(review()).toBeNull();
  expect(find(T.statisticsCategory("economy"), document)?.getAttribute("aria-selected")).toBe(
    "true",
  );
  back.press();
  const restart = find<HTMLButtonElement>(T.victoryRestart)!;
  expect(restart.closest("[inert]") === null).toBe(true);
  await archiveGameLog(
    { gameId: engine.gameId, mode: "solo", mapId: engine.mapId },
    controller.seatView.snapshot.log,
    Date.now(),
  );
  await expectRestart(restart, back);

  const { GameDiagnosticDialog } = await import("@app/screens/shared/GameDiagnosticDialog");
  const readingMap = Promise.withResolvers<string>();
  using _localMap = spyOn(getMapSource(), "loadMapData").mockImplementation(async (mapId) => {
    readingMap.resolve(mapId);
    return rawMap as MapData;
  });
  act(() => root!.render(<GameDiagnosticDialog onClose={() => root!.render(null)} />));
  await act(async () => loadArchivedGame(engine.gameId));
  await act(async () => {
    find<HTMLButtonElement>(GAME_DIAG_TID.turns, document)!.click();
    expect(await readingMap.promise).toBe(engine.mapId);
  });
  expect(review()?.textContent).toBe(live);
  back.press();
  expect(review()).toBeNull();
  expect(find(GAME_DIAG_TID.game(engine.gameId), document)?.getAttribute("aria-checked")).toBe(
    "true",
  );
});

it("减少动态效果时，作废面板立即开放独立的再战出口", async () => {
  using back = androidBack();
  const engine = seedEngine(["魏", "蜀"]);
  dom.settings.device.prefersReducedMotion = "reduce";
  const controller = mount(engine);
  const sounds = observeSounds();
  await act(async () => {
    beginGameEventBatch(engine);
    engine.abortGame("接线测试");
    controller.playCurrentBatch();
  });
  expect(find(T.victoryAbortedTitle)?.textContent).toBe("对局作废");
  expect(find(T.victoryStatistics)).toBeNull();
  const restart = find<HTMLButtonElement>(T.victoryRestart)!;
  expect(restart.disabled).toBe(false);
  expect(find(T.victoryStandings) !== null).toBe(false);
  expect(sounds).toEqual([]);

  // 作废没有统计页。再战时归档失败，安卓返回应撤销确认并允许重试。
  await waitForGameArchive(engine.gameId);
  using _fail = spyOn(IDBObjectStore.prototype, "put").mockImplementationOnce(() => {
    throw new Error("对局归档写入失败");
  });
  act(() => restart.click());
  await clock.settle();
  await act(async () => {
    await waitForGameArchive(engine.gameId);
  });
  expect(find(T.confirmDialog, document)).not.toBeNull();
  back.press();
  expect(find(T.confirmDialog, document)).toBeNull();
  await expectRestart(restart, back);
});
