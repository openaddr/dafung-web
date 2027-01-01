import type { PlayerCommand } from "@dafung/core/protocol/wire";
import { reactionFrame, seatEventBatch, seatSummary } from "./seat-summary";
import { soundEventOf } from "./record-audio";
// 关键接线:真实组件与控制器验证命令/状态或私密信息通路,不验证几何和演出。
import {
  afterAll,
  afterEach,
  aroundEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  spyOn,
} from "bun:test";
import { AudioProvider } from "@app/fx/AudioProvider";
import { setSnapPin } from "@app/fx/catchup";
import { skillCardArt } from "@app/components/card/skill-card-art";
import { SOUND_CLIPS, soundClipUrl } from "@app/fx/sound-clips";
import { cardMotionMs, CITY_STRIKE, FX, PUBLIC_CARDS } from "@app/fx/timings";
import type { WebSocketLike } from "@app/net/reconnecting-socket";
import { getServerBase, setServerBase } from "@app/net/server-base";
import { SCROLL_TESTIDS } from "@app/screens/game/scroll/testids";
import { TESTIDS } from "@app/screens/game/testids";
import { createRackPreview } from "@app/screens/game/use-hand-rack-gesture";
import { useGameStore } from "@app/store/gameStore";
import { useNetStore } from "@app/store/netStore";
import type { GameCommand, GameEngine, SeatConfig } from "@dafung/core/engine/authority";
import { tileIndexOfProperty, type TileDef } from "@dafung/core/engine/board";
import { applyCityDamage } from "@dafung/core/engine/defense";
import { jinnangCardOf } from "@dafung/core/engine/jinnang";
import {
  armBankrupt,
  armFirstTrend,
  armStratagem,
  armHeldSkill,
  armLanding,
  armDebt,
  armPhase,
  filterTreasureDeckByLevel,
  giveJinnang,
  giveTreasure,
  grantProperty,
  leaveSkillCandidates,
  pinDice,
  placePlayer,
  setBot,
  setCash,
  setDefense,
  setJinnangPiles,
} from "@dafung/core/engine/planter";
import { skillById } from "@dafung/core/engine/skills";
import { createTreasureDeck } from "@dafung/core/engine/treasures";
import { AUTO_ROLL_DELAY_MS } from "@dafung/core/engine/timings";
import { redactEvents } from "@dafung/core/room/seat-projection";
import type { Window as HappyDomWindow } from "happy-dom";
import { act, useLayoutEffect, useState } from "react";
import pkg from "../../package.json";
import { MAP } from "../../scripts/engine-helpers";
import { click, docQ as modalQ, matchScreenHost, q, seedPlayingEngine } from "./match-screen";
import { setController } from "@app/controllers/registry";
import { HeadlessPlayer } from "../../scripts/headless-player";
import { landActiveAt, unownedRoute } from "../city-route";
import { openHeadlessTestRoom, type TestRoom } from "../online/headless-player-room";
import { answerRoundSkillDraft } from "../round-skill-answers";
import { finishTurnAndDraft } from "../turn-end";
import { changeMotion, ensureGameDom, releaseHappyDom } from "./happy-dom-register";
import { installControlledClock } from "./controlled-clock";
import { androidBack } from "./android-back";
import { BoundarySocket } from "./boundary-socket";
import { withIndexedDb } from "../infra/indexed-db";

aroundEach(withIndexedDb);

// 这里只引用模块类型，实际加载推迟到测试 DOM 就绪后。
type GameScreenModule = typeof import("@app/screens/game/GameScreen");
type GameControllerClass = import("@app/controllers/controller").GameController;
type ExtractModule = typeof import("@app/fx/event-extract");
type OrchestratorModule = typeof import("@app/fx/orchestrator");
type SinksModule = typeof import("@app/fx/sinks");
let GameScreen: GameScreenModule["GameScreen"];
let OnlineController: (typeof import("@app/controllers/online"))["OnlineController"];
let extractBatchEvents: ExtractModule["extractBatchEvents"];
let present: OrchestratorModule["present"];
let createEngineSink: SinksModule["createEngineSink"];

/** 接线控制器面(GameController 生产基类的最小子型 + resync 测试口;构造见 beforeAll)。 */
type WiringController = GameControllerClass & {
  resync(remainingMs?: number, reconnect?: boolean): void;
  viewFrom(seat: number): void;
  play(...commands: GameCommand[]): void;
  completeCommand(rejection?: string): void;
};
let newWiringController: (e: GameEngine, deferCommands: boolean) => WiringController;

const NativeWebSocket = WebSocket; // happy-dom 注册前保留 Bun 的真实传输。

const screen = matchScreenHost();
let online: { room: TestRoom; previousServer: string } | null = null;
let clock: ReturnType<typeof installControlledClock> | null = null;

function startGame(
  plant: (e: GameEngine) => void,
  deferCommands = false,
  content = <GameScreen />,
  seats?: SeatConfig[],
) {
  const engine = seedPlayingEngine(seats);
  plant(engine);
  const controller = newWiringController(engine, deferCommands);
  return {
    ...screen.mountPlaying(engine, controller, content),
    completeCommand: (rejection?: string) => act(() => controller.completeCommand(rejection)),
  };
}

function startWithBroadcast(plant: (e: GameEngine) => void) {
  return startGame(plant, false, <GameScreen withBroadcast />);
}

function recordMediaPlayback() {
  const sounds: (string | null)[] = [];
  const play = spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (
    this: HTMLMediaElement,
  ) {
    sounds.push(this.getAttribute("src"));
    return Promise.resolve();
  });
  return { sounds, [Symbol.dispose]: () => play.mockRestore() };
}

it("掷骰时进入沙盘默认显示锦囊，手动查看播报后仍能回到原技能位置", () => {
  const { el } = startWithBroadcast((e) => {
    giveJinnang(e, 0, ["急行令"]);
    armPhase(e, { activeIndex: 0, turnPhase: "Roll" });
  });
  const viewport = el.querySelector<HTMLElement>("[data-peek-scroll]")!;
  const history = () => viewport.querySelector('[aria-label="最近回合播报"]');
  const treasures = q(el, TESTIDS.pileTreasures)!;
  const skills = q(el, TESTIDS.pileSkills)!;
  const broadcast = q(el, TESTIDS.pileBroadcast)!;
  const selected = () =>
    q(el, TESTIDS.pileButtons)!
      .querySelector('[role="tab"][aria-selected="true"]')
      ?.getAttribute("data-testid");

  expect(selected()).toBe(TESTIDS.jinnangToggle);
  expect(q(viewport, TESTIDS.jinnangCard("急行令"))).not.toBeNull();
  expect(history()).toBeNull();
  click(treasures);
  expect(selected()).toBe(TESTIDS.pileTreasures);
  expect(viewport.querySelector('section[aria-label="珍宝"]')).not.toBeNull();
  click(skills);
  expect(q(viewport, TESTIDS.heldSkills)?.closest("[hidden]")).toBeNull();
  viewport.scrollTop = 25;
  click(skills);
  expect(selected()).toBe(TESTIDS.pileSkills);
  expect(viewport.scrollTop).toBe(25);
  expect(history()).toBeNull();
  expect(el.textContent).not.toContain("自动掷骰行军");
  click(broadcast);
  expect(el.textContent).toContain("自动掷骰行军");
  expect(selected()).toBe(TESTIDS.pileBroadcast);
  expect(history()).not.toBeNull();
  click(skills);
  expect(viewport.scrollTop).toBe(25);
});

it("锦囊草选及提交待权威回应时保持静默", async () => {
  using media = recordMediaPlayback();
  const { el } = startGame(
    (e) => {
      giveJinnang(e, 0, ["横征暴敛"]);
      armPhase(e, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
    },
    true,
    <AudioProvider>
      <GameScreen />
    </AudioProvider>,
  );
  media.sounds.length = 0;
  click(q(el, TESTIDS.jinnangToggle)!);
  const card = q(el, TESTIDS.jinnangCard("横征暴敛"))!;
  click(card);
  click(card); // 取消选中。
  click(card);
  click(q(el, TESTIDS.actionbarPlay)!);
  expect(media.sounds).toEqual([]);
  await settle();
});

it("挂载既有手牌、重开牌架和手牌校准均不补播入手音", async () => {
  using media = recordMediaPlayback();
  const { el, writeEngine } = startGame(
    (e) => {
      giveJinnang(e, 0, ["兵粮寸断"]);
      armPhase(e, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
    },
    false,
    <AudioProvider>
      <GameScreen />
    </AudioProvider>,
  );
  const toggle = q(el, TESTIDS.jinnangToggle)!;
  click(toggle);
  click(q(el, TESTIDS.pileTreasures)!);
  click(toggle);
  writeEngine((e) => giveJinnang(e, 0, ["兵粮寸断", "兵粮寸断"]));
  await settle();
  expect(media.sounds).toEqual([]);
});

it("本座可答时响开窗和一次末段提醒，反识破另起，后台错过的提醒不补播", async () => {
  clock = installControlledClock({ monotonic: true });
  const { advance } = clock;
  const opening = soundClipUrl(SOUND_CLIPS.reactionOpen);
  const late = soundClipUrl(SOUND_CLIPS.reactionTick);
  const reminders: { source: string; media: HTMLMediaElement }[] = [];
  using _play = spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (
    this: HTMLMediaElement,
  ) {
    const source = this.getAttribute("src");
    if (source === opening || source === late) reminders.push({ source, media: this });
    return Promise.resolve();
  });
  const { el, writeEngine, snap, completeCommand } = startGame(
    (e) => {
      for (let seat = 0; seat < e.players.length; seat++) giveJinnang(e, seat, []);
      giveJinnang(e, 0, ["识破诡计", "识破诡计"]);
      giveTreasure(
        e,
        0,
        createTreasureDeck().filter(({ level }) => level === 7),
      );
      giveJinnang(e, 1, ["窃玉偷香", "识破诡计"]);
      placePlayer(e, 1, e.players[0].position);
      armPhase(e, { activeIndex: 1, turnPhase: "AwaitingJinnang" });
    },
    true,
    <AudioProvider>
      <GameScreen />
    </AudioProvider>,
  );
  reminders.length = 0;
  const sounded = () => reminders.map(({ source }) => source);
  const remainingWindow = () => snap().pendingReaction!.view.windowMs;
  writeEngine((e) => {
    e.submitCommand({ type: "useJinnang", cardId: "窃玉偷香" });
    e.submitCommand({ type: "useJinnang", cardId: "窃玉偷香", targets: [0] });
  });
  const firstDeadline = useGameStore.getState().reactionDeadlineAt;
  expect(q(el, TESTIDS.reactionDecline)?.hasAttribute("disabled")).toBe(false);
  expect(sounded()).toEqual([opening]);
  await advance(remainingWindow() - 3001);
  expect(sounded()).toEqual([opening]);
  await advance(1);
  expect(sounded()).toEqual([opening, late]);
  await advance(1000);
  expect(sounded()).toEqual([opening, late]);

  const previousReminder = reminders[1].media;
  const previousVolume = previousReminder.volume;
  click(q(el, TESTIDS.reactionConfirm)!);
  expect(previousReminder.hasAttribute("src")).toBe(true);
  completeCommand();
  // 原出牌者即时反识破。只有回到本座的后续窗再响一次。
  expect(snap().pendingReaction?.view.cardId).toBe("识破诡计");
  expect(useGameStore.getState().reactionDeadlineAt).toBeGreaterThan(firstDeadline!);
  expect(q(el, TESTIDS.reactionDecline)?.hasAttribute("disabled")).toBe(false);
  expect(sounded()).toEqual([opening, late, opening]);
  await advance(48);
  expect(previousReminder.volume).toBeGreaterThan(0);
  expect(previousReminder.volume).toBeLessThan(previousVolume);
  await advance(112);
  expect(previousReminder.hasAttribute("src")).toBe(false);
  const visibility = Object.getOwnPropertyDescriptor(document, "visibilityState");
  const setVisibility = (value: DocumentVisibilityState) =>
    act(() => {
      Object.defineProperty(document, "visibilityState", { configurable: true, value });
      document.dispatchEvent(new Event("visibilitychange"));
    });
  try {
    setVisibility("hidden");
    expect(reminders[2].media.hasAttribute("src")).toBe(false);
    await advance(remainingWindow() - 2500);
    setVisibility("visible");
    expect(q(el, TESTIDS.reactionDecline)?.hasAttribute("disabled")).toBe(false);
    await advance(1000);
    expect(sounded()).toEqual([opening, late, opening]);
    const deadline = useGameStore.getState().reactionDeadlineAt!;
    await advance(deadline - performance.now());
    expect(q(el, TESTIDS.reactionTimer)?.textContent).toBe("0");
    expect(q(el, TESTIDS.reactionDecline)?.hasAttribute("disabled")).toBe(true);
    expect(q(el, TESTIDS.reactionBanner)?.textContent).toContain("等待房间结算");
    writeEngine((e) => e.respondReaction(0, false));
    expect(q(el, TESTIDS.reactionEntry)).toBeNull();
  } finally {
    if (visibility === undefined) Reflect.deleteProperty(document, "visibilityState");
    else Object.defineProperty(document, "visibilityState", visibility);
  }
});

it("bot 同批答完时，根牌亮相与公开目标席同时出现", async () => {
  const fakeClock = installControlledClock({ monotonic: true });
  clock = fakeClock;
  const { el, engine, snap, writeEngine } = startWithBroadcast((game) => {
    giveJinnang(game, 0, ["横征暴敛"]);
    giveJinnang(game, 1, ["识破诡计"]);
    giveJinnang(game, 2, []);
    giveJinnang(game, 3, []);
    armPhase(game, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
  });
  click(q(el, TESTIDS.pileBroadcast)!);
  writeEngine((game) => {
    expect(game.submitCommand({ type: "useJinnang", cardId: "横征暴敛" })).toBeUndefined();
  });
  expect(snap().pendingReaction).toBeNull();

  const events = extractBatchEvents(engine, redactEvents(engine.gameEvents, 0));
  let playback!: Promise<void>;
  act(() => {
    playback = present(events, createEngineSink());
  });
  const notice = q(el, TESTIDS.noticeBanner);
  const marked = (seat: number) =>
    q(el, TESTIDS.seatCash(seat))?.closest("[data-seat-reaction-target]");
  expect(notice?.textContent).toContain("横征暴敛");
  expect(q(el, TESTIDS.publicReactionStatus)?.textContent).toContain("等待响应");
  expect(marked(0)).toBeNull();
  expect(marked(1)).not.toBeNull();
  expect(marked(2)).not.toBeNull();
  expect(marked(3)).not.toBeNull();

  await fakeClock.advance(PUBLIC_CARDS.enterMs);
  await fakeClock.advance(PUBLIC_CARDS.enterMs);
  await playback;
  expect(marked(1)).toBeNull();
});

it("反识破等待时区分原计恢复与作废，事件与同一活窗的判词一致", async () => {
  const reply = { type: "respondReaction", use: true, cardId: "识破诡计" } as const;
  const { el, engine, snap, writeEngine } = startWithBroadcast((game) => {
    setBot(game, 1, false);
    giveJinnang(game, 0, ["横征暴敛", "识破诡计", "识破诡计"]);
    giveJinnang(game, 1, ["识破诡计", "识破诡计"]);
    giveJinnang(game, 2, []);
    giveJinnang(game, 3, []);
    armPhase(game, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
    expect(game.submitCommand({ type: "useJinnang", cardId: "横征暴敛" })).toBeUndefined();
    expect(game.submitCommand({ ...reply, seat: 1 })).toBeUndefined();
    expect(game.submitCommand({ ...reply, seat: 0 })).toBeUndefined();
  });
  click(q(el, TESTIDS.pileBroadcast)!);
  const status = () => q(el, TESTIDS.publicReactionStatus)?.textContent;
  const before = snap();
  const spoken = () =>
    Array.from(el.querySelectorAll('[aria-label*="打出横征暴敛"]'))
      .filter((node) => !node.closest('[hidden], [inert], [aria-hidden="true"]'))
      .map((node) => node.getAttribute("aria-label"));
  const rival = before.players[1].guohao;
  const first = `魏打出横征暴敛，${rival}用识破诡计应对魏的横征暴敛，魏用识破诡计应对第1张识破（${rival}）`;
  expect(spoken()).toEqual([first]);
  expect(status()).toContain("原来的锦囊恢复生效");

  writeEngine((game) => {
    expect(game.submitCommand({ ...reply, seat: 1 })).toBeUndefined();
  });
  expect(q(el, TESTIDS.reactionText)?.textContent).toContain("识破 魏 的「横征暴敛」");
  const announced = `${first}，${rival}用识破诡计应对第2张识破（魏）`;
  expect(spoken()).toEqual([announced]);
  const deadline = useGameStore.getState().reactionDeadlineAt;
  // 牌间留白下的城格仍由应答接管。草选的下一张识破不能进入公开读数。
  click(el.querySelector(TESTIDS.city(1))!);
  expect(q(el, SCROLL_TESTIDS.tileDetailScroll)).toBeNull();
  expect(useGameStore.getState().seatView!.reaction!.selectedCard?.cardId).toBe("识破诡计");
  expect(useGameStore.getState().reactionDeadlineAt).toBe(deadline);
  expect(spoken()).toEqual([announced]);
  click(q(el, TESTIDS.reactionMinimize)!);
  expect(spoken()).toEqual([announced]);
  const resumed = status();
  expect(resumed).toContain("反识破");
  expect(resumed).toContain("原来的锦囊失效");
  const events = extractBatchEvents(
    engine,
    redactEvents(engine.gameEvents, 0),
    before.players.map(({ position }) => position),
    0,
    undefined,
    null,
    before.pendingReaction,
  );
  await act(() => present(events, createEngineSink()));
  expect(status()).toBe(resumed);
});

function repeatedLevy(e: GameEngine) {
  for (let seat = 0; seat < e.players.length; seat++) giveJinnang(e, seat, []);
  giveJinnang(e, 0, ["识破诡计", "识破诡计"]);
  giveJinnang(e, 1, Array(3).fill("横征暴敛"));
  armPhase(e, { activeIndex: 1, turnPhase: "AwaitingJinnang" });
}

it("手册进入应答，长帧后余 114.9 毫秒松手就交付识破，等待回执时不重复消耗", async () => {
  clock = installControlledClock({ monotonic: true });
  const { el, writeEngine, snap, completeCommand } = startGame(repeatedLevy, true);
  click(q(el, TESTIDS.settingsButton)!);
  await clock.settle();
  click(q(document, TESTIDS.settingsManual)!);
  await clock.settle();
  writeEngine((e) => e.submitCommand({ type: "useJinnang", cardId: "横征暴敛" }));
  const deadline = useGameStore.getState().reactionDeadlineAt!;
  click(q(document, TESTIDS.reactionEntry)!);
  const confirm = q(el, TESTIDS.reactionConfirm)!;
  using _hit = spyOn(document, "elementFromPoint").mockReturnValue(confirm);
  const touch = { bubbles: true, pointerType: "touch", isPrimary: true, pointerId: 1 };
  await clock.advance(deadline - performance.now() - 306.9);
  act(() => confirm.dispatchEvent(new PointerEvent("pointerdown", touch)));
  await clock.advance(192, { stalled: true });
  expect(deadline - performance.now()).toBeCloseTo(114.9);
  expect(useGameStore.getState().interactive).toBe(true);
  act(() => confirm.dispatchEvent(new PointerEvent("pointerup", touch)));
  expect(useGameStore.getState().interactive).toBe(false);
  expect(snap().players[0].jinnangHand).toHaveLength(2);
  act(() => confirm.dispatchEvent(new MouseEvent("click", { ...touch, detail: 1 })));
  completeCommand();
  expect(snap().players[0].jinnangHand).toEqual(["识破诡计"]);
});

it("回前台时同窗首帧保留原牌位并按原截止读秒，逾期立即撤权", () => {
  let now = 0;
  using _clock = spyOn(performance, "now").mockImplementation(() => now);
  const { el, writeEngine } = startGame(repeatedLevy);
  writeEngine((e) => e.submitCommand({ type: "useJinnang", cardId: "横征暴敛" }));
  click(q(el, TESTIDS.reactionHand)!.querySelector('[data-hand-index="1"]')!);
  const deadline = useGameStore.getState().reactionDeadlineAt!;
  for (const [left, shown] of [
    [3000, "3"],
    [1000, "1"],
    [-1, "0"],
  ] as const) {
    now = deadline - left;
    act(() => {
      // 事件返回时就得可用，不能等下一拍定时器或 act 收尾才追上。
      document.dispatchEvent(new Event("visibilitychange"));
      expect(q(el, TESTIDS.reactionTimer)?.textContent).toBe(shown);
      expect(q(el, TESTIDS.reactionConfirm)?.hasAttribute("disabled")).toBe(left < 0);
      expect(useGameStore.getState().interactive).toBe(left > 0);
    });
    if (left > 0)
      expect(useGameStore.getState().seatView?.reaction?.selectedCard?.handIndex).toBe(1);
  }
});

it("主线程越过截止却尚未执行计时回调时，明确应答未提交，不能按主动不出处理", () => {
  let now = 0;
  using _clock = spyOn(performance, "now").mockImplementation(() => now);
  const { el, writeEngine, snap } = startGame(repeatedLevy);
  writeEngine((e) => e.submitCommand({ type: "useJinnang", cardId: "横征暴敛" }));
  now = useGameStore.getState().reactionDeadlineAt! + 1;
  click(q(el, TESTIDS.reactionConfirm)!);
  expect(snap().pendingReaction?.answers).toEqual([]);
  expect(snap().players[0].jinnangHand).toHaveLength(2);
  expect(q(el, TESTIDS.reactionBanner)?.textContent).toContain("未提交");
  expect(q(el, TESTIDS.reactionTimer)?.textContent).toBe("0");

  // 原窗由房间代答，后续同名锦囊在提示过期前再次受询。
  const seq = snap().pendingReaction!.seq;
  writeEngine((e) => e.submitCommand({ type: "respondReaction", seat: 0, use: false }));
  expect(q(el, TESTIDS.hint) === null).toBe(true);
  writeEngine((e) => e.submitCommand({ type: "useJinnang", cardId: "横征暴敛" }));
  expect(snap().pendingReaction!.seq).toBeGreaterThan(seq);
  expect(q(el, TESTIDS.reactionBanner)?.textContent).not.toContain("未提交");
  expect(q(el, TESTIDS.reactionDecline)?.hasAttribute("disabled")).toBe(false);
});

it("本回合不再询问后，连续两窗自动不出在途也没有应答入口、计时或新提醒", async () => {
  clock = installControlledClock({ monotonic: true });
  using playback = recordMediaPlayback();
  const { el, writeEngine, snap, completeCommand } = startGame(
    repeatedLevy,
    true,
    <AudioProvider>
      <GameScreen />
    </AudioProvider>,
  );
  const ask = () => writeEngine((e) => e.submitCommand({ type: "useJinnang", cardId: "横征暴敛" }));
  ask();
  click(q(el, TESTIDS.reactionMute)!);
  completeCommand();
  for (let i = 0; i < 2; i++) {
    ask();
    await clock.settle();
    expect(useGameStore.getState().seatView!.reaction?.muted).toBe(true);
    expect(q(el, TESTIDS.reactionTimer) === null).toBe(true);
    expect(q(el, TESTIDS.reactionEntry) === null).toBe(true);
    completeCommand();
    expect(snap().pendingReaction).toBeNull();
  }
  expect(snap().players[0].jinnangHand).toHaveLength(2);
  expect(
    playback.sounds.filter((src) => src === soundClipUrl(SOUND_CLIPS.reactionOpen)),
  ).toHaveLength(1);
});

it("挂载过程中越过截止时，倒计时归零同时锁住应答", async () => {
  const { ReactionBanner } = await import("@app/screens/game/ReactionBanner");
  const { useReactionExpired } = await import("@app/screens/game/ReactionCountdown");
  let now = 0;
  using _clock = spyOn(performance, "now").mockImplementation(() => now);
  const decline = () => {
    throw new Error("应答已截止");
  };
  function ClosingReaction() {
    const [preview] = useState(createRackPreview);
    const expired = useReactionExpired(10);
    useLayoutEffect(() => {
      now = 11;
    }, []);
    return (
      <ReactionBanner
        preview={preview}
        deadlineAt={10}
        durationMs={10}
        expired={expired}
        confirmEnabled
        locked={false}
        submission={null}
        error={null}
        isRepeat={() => false}
        onDecline={decline}
        onConfirm={decline}
        onMute={decline}
      />
    );
  }

  const el = screen.mount(<ClosingReaction />);
  expect(q(el, TESTIDS.reactionTimer)?.textContent).toBe("0");
  expect(q(el, TESTIDS.reactionDecline)?.hasAttribute("disabled")).toBe(true);
  expect(q(el, TESTIDS.reactionConfirm)?.hasAttribute("disabled")).toBe(true);
});

it("应答可撤草选和暂收恢复，提交在途或被拒保留现场，确认已答才回查阅", () => {
  using back = androidBack();
  const { el, writeEngine, snap, completeCommand, controller } = startGame((e) => {
    for (let seat = 0; seat < e.players.length; seat++) giveJinnang(e, seat, []);
    giveJinnang(e, 0, ["识破诡计", ...Array(16).fill("冲车")]);
    giveJinnang(e, 1, ["横征暴敛", "急行令"]);
    giveJinnang(e, 2, ["识破诡计"]);
    setBot(e, 1, false);
    setBot(e, 2, false);
    armPhase(e, { activeIndex: 1, turnPhase: "AwaitingJinnang" });
  }, true);
  const seat = (index: number) => q(el, TESTIDS.seatLocate(index))!;
  click(seat(3));
  const revealed: HTMLElement[] = [];
  using _reveal = spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(function (
    this: HTMLElement,
  ) {
    revealed.push(this);
  });
  writeEngine((e) => e.submitCommand({ type: "useJinnang", cardId: "横征暴敛" }));
  expect(seat(0).getAttribute("aria-current")).toBe("true");
  expect(seat(0).getAttribute("aria-label")).toContain("待答");
  expect(seat(1).getAttribute("aria-label")).toContain("当前回合");
  expect(seat(2).getAttribute("aria-label")).not.toContain("待答");
  const seq = snap().pendingReaction!.seq;
  const deadline = useGameStore.getState().reactionDeadlineAt;
  const decline = () => q(el, TESTIDS.reactionDecline) as HTMLButtonElement;
  // 普通牌架在应答期间隐藏，两个牌架都包含整手锦囊。
  const rack = () => q(el, TESTIDS.reactionHand)!;
  const card = () => q(rack(), TESTIDS.jinnangCard("识破诡计")) as HTMLButtonElement;
  expect(rack().querySelectorAll("[data-hand-index]")).toHaveLength(17);
  expect(card().getAttribute("aria-label")).toBe("识破诡计，第 17 张");
  expect(revealed.includes(card())).toBe(true);
  expect(card().getAttribute("aria-pressed")).toBe("true");
  card().focus();
  click(card());
  expect(card().getAttribute("aria-pressed")).toBe("false");
  const scroll = () => rack().closest<HTMLElement>("[data-peek-scroll]")!;
  scroll().scrollTop = 123;
  expect(q(el, TESTIDS.reactionConfirm)!.hasAttribute("disabled")).toBe(true);
  back.press();
  expect(q(el, TESTIDS.reactionBanner)).toBeNull();
  back.press();
  expect(document.activeElement === card()).toBe(true);
  expect(scroll().scrollTop).toBe(123);
  expect(card().getAttribute("aria-pressed")).toBe("false");
  expect(decline().disabled).toBe(false);
  expect(snap().pendingReaction).toMatchObject({ seq, answers: [] });
  expect(useGameStore.getState().reactionDeadlineAt).toBe(deadline);
  click(decline());
  expect(decline().disabled).toBe(true);
  expect(seat(0).getAttribute("aria-label")).not.toContain("已答");
  expect(q(el, TESTIDS.reactionBanner)?.textContent).toContain("正在提交");
  completeCommand("房间拒绝了本次应答");
  expect(el.querySelector('[role="alert"]')?.textContent).toBe("房间拒绝了本次应答");
  expect(decline().disabled).toBe(false);
  expect(useGameStore.getState().reactionDeadlineAt).toBe(deadline);

  click(decline());
  completeCommand();
  expect(snap().pendingReaction).toMatchObject({ seq, answers: [{ seat: 0, use: false }] });
  expect(seat(0).getAttribute("aria-label")).toContain("已答");
  expect(seat(3).getAttribute("aria-pressed")).toBe("true");
  expect(q(el, TESTIDS.seatRail)!.querySelector("[aria-current]")).toBeNull();
  expect(q(el, TESTIDS.reactionEntry) === null).toBe(true);
  expect(q(el, TESTIDS.reactionBanner) === null).toBe(true);
  expect(q(el, TESTIDS.hint) === null).toBe(true);
  const waiting = () => q(el, TESTIDS.decisionProgress)?.textContent;
  expect(waiting()).toContain("已答");
  act(() => controller.resync());
  expect(seat(0).getAttribute("aria-label")).toContain("已答");
  act(() => controller.viewFrom(1));
  click(q(el, TESTIDS.pileTreasures)!);
  expect(q(el, TESTIDS.seatRail)!.querySelector("[aria-current]")).toBeNull();
  expect(seat(0).getAttribute("aria-label")).not.toContain("已答");
  expect(waiting()).toContain("等待应答");
  expect(waiting()).not.toContain("已答");
  expect(q(el, TESTIDS.reactionTimer)).toBeNull();
  expect(q(el, TESTIDS.actionbarPass)).toBeNull();
  writeEngine((e) => expect(e.respondReaction(2, false)).toBeUndefined());
  expect(waiting()).toBeUndefined();
  expect(q(el, TESTIDS.pileTreasures)!.getAttribute("aria-selected")).toBe("true");
  expect(q(el, TESTIDS.actionbarPass)!.hasAttribute("disabled")).toBe(false);
  expect(seat(1).getAttribute("aria-current")).toBe("true");
});

it("同一城主连续拦检，首城放行后右栏换城，第二城可直接出牌", () => {
  using back = androidBack();
  const { el, engine, writeEngine, snap, completeCommand } = startGame((e) => {
    armPhase(e, { activeIndex: 1, turnPhase: "Roll" });
    giveJinnang(e, 0, ["半路杀出", "急行令", "半路杀出"]);
  }, true);
  const [start, first, second] = unownedRoute(engine, 4);
  writeEngine((e) => {
    placePlayer(e, 1, start.index);
    for (const city of [first, second]) grantProperty(e, 0, city.propertyId, 1);
    pinDice(e, "march", [3]);
    e.rollAndMove();
  });
  const confirm = () => q(el, TESTIDS.reactionConfirm) as HTMLButtonElement;
  const notice = () => q(el, TESTIDS.reactionText)!.textContent;
  expect(notice()).toContain(first.name);
  expect(confirm().disabled).toBe(false);
  click(q(el, TESTIDS.reactionDecline)!);
  completeCommand();

  expect(notice()).toContain(second.name);
  expect(snap().players[0].jinnangHand).toHaveLength(3);
  expect(confirm().disabled).toBe(false);
  const otherCard = () => q(el, TESTIDS.reactionHand)!.querySelector('[data-hand-index="2"]')!;
  click(otherCard());
  back.press();
  expect(q(el, TESTIDS.reactionBanner)).toBeNull();
  click(q(el, TESTIDS.reactionEntry)!);
  expect(otherCard().getAttribute("aria-pressed")).toBe("true");
  click(confirm());
  completeCommand();
  expect(snap().players[1].position).toBe(second.index);
  expect(snap().players[0].jinnangHand).toEqual(["半路杀出", "急行令"]);
});

it("三十六张锦囊连续陈列，换页和撤目标后回到末张布防，最终只扣这张", async () => {
  const hand = [
    "布防",
    ...Array(14).fill("投石"),
    ...Array(14).fill("冲车"),
    "布防",
    ...Array(6).fill("急行令"),
  ];
  const room = await openJinnangRoom([], (game) => giveJinnang(game, 0, hand));
  const el = await mountOnlineJinnang(room);
  const player = () => useGameStore.getState().snapshot!.players[0];
  const cards = () =>
    Array.from(
      q(el, TESTIDS.jinnangHand)!.querySelectorAll<HTMLButtonElement>("[data-hand-index]"),
    );
  click(q(el, TESTIDS.jinnangToggle)!);
  expect(cards().map((card) => Number(card.dataset.handIndex))).toEqual([
    30,
    31,
    32,
    33,
    34,
    35,
    ...Array.from({ length: 28 }, (_, i) => i + 1),
    0,
    29,
  ]);
  expect(new Set(cards().map((card) => card.getAttribute("aria-label"))).size).toBe(hand.length);
  const viewport = el.querySelector<HTMLElement>("[data-peek-scroll]")!;
  viewport.scrollTop = 320;
  click(q(el, TESTIDS.pileTreasures)!);
  click(q(el, TESTIDS.jinnangToggle)!);
  expect(viewport.scrollTop).toBe(320);
  expect(useGameStore.getState().seatView!.jinnang!.selectedOption).toBeNull();
  click(cards().at(-1)!);
  click(q(el, TESTIDS.pileSkills)!);
  click(q(el, TESTIDS.actionbarReturn)!);
  expect(cards().at(-1)!.getAttribute("aria-pressed")).toBe("true");
  const target = async () => {
    click(q(el, TESTIDS.actionbarPlay)!);
    await waitForGameState(
      "布防选城",
      (s) => s.interactive && s.seatView?.jinnang?.stage === "target",
    );
  };
  await target();
  click(q(el, TESTIDS.actionbarCancel)!);
  await waitForGameState("撤回布防", (s) => s.interactive && s.seatView?.jinnang?.stage === "hand");
  expect(document.activeElement === cards().at(-1)!).toBe(true);
  expect(player().jinnangHand).toEqual(hand);
  click(cards().at(-1)!);
  await target();
  click(el.querySelector(TESTIDS.cityTarget(player().capitalIndex))!);
  expect(
    el.querySelector(TESTIDS.city(player().capitalIndex))!.getAttribute("aria-description"),
  ).toContain("0→6");
  click(q(el, TESTIDS.actionbarTarget)!);
  await waitForGameState(
    "布防归账",
    (s) => s.interactive && s.snapshot?.jinnangDiscard.includes("布防") === true,
  );
  expect(player().jinnangHand).toEqual([...hand.slice(0, 29), ...hand.slice(30)]);
});

it("相邻锦囊按下和横滑时抬牌、牌文和目标同步，滑出还原，松手才草选", () => {
  clock = installControlledClock({ monotonic: true });
  const hand = ["识破诡计", "窃玉偷香", "军情密探"];
  const { el, snap } = startGame((engine) => {
    giveJinnang(engine, 0, hand);
    giveTreasure(engine, 2, []);
    giveTreasure(engine, 3, []);
    armPhase(engine, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
  });
  click(q(el, TESTIDS.jinnangToggle)!);
  const card = (id: string) => q(el, TESTIDS.jinnangCard(id))!;
  const spy = card("军情密探");
  const thief = card("窃玉偷香");
  const counter = card("识破诡计");
  spy.getBoundingClientRect = () => new DOMRect(10, 20, 60, 80);
  thief.getBoundingClientRect = () => new DOMRect(45, 20, 60, 80);
  counter.getBoundingClientRect = () => new DOMRect(80, 20, 60, 80);
  using _hit = spyOn(document, "elementFromPoint").mockReturnValue(thief);
  const point = (type: string, clientX = 60) =>
    act(() => {
      thief.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          pointerType: "touch",
          pointerId: 5,
          isPrimary: true,
          clientX,
          clientY: 60,
        }),
      );
    });
  const selected = () => useGameStore.getState().seatView!.jinnang!.selectedHandIndex;
  const play = () => q(el, TESTIDS.actionbarPlay) as HTMLButtonElement;
  const reading = (id: string, summary: string) => {
    expect(card(id).hasAttribute("data-raised")).toBe(true);
    const text = q(el, TESTIDS.selectedJinnangText)!;
    expect(text.textContent).toBe(jinnangCardOf(id).text);
    expect(text.parentElement!.textContent).toContain(summary);
  };
  click(spy);
  reading("军情密探", "可选 3 人");
  point("pointerdown");
  reading("窃玉偷香", "可选 1 人");
  expect(play().disabled).toBe(true);
  play().click();
  expect(selected()).toBe(2);
  point("pointermove", 95);
  reading("识破诡计", "仅可在应答时打出");
  expect(play().textContent).toBe("出牌");
  expect(play().disabled).toBe(true);
  point("pointermove", 170);
  reading("军情密探", "可选 3 人");
  expect(play().disabled).toBe(false);
  point("pointerup");
  expect(selected()).toBe(2);
  point("pointerdown");
  point("pointercancel");
  reading("军情密探", "可选 3 人");
  expect(selected()).toBe(2);
  point("pointerdown");
  point("pointerup");
  expect(selected()).toBe(1);
  reading("窃玉偷香", "可选 1 人");
  expect(play().disabled).toBe(false);
  expect(snap().players[0].jinnangHand).toEqual(hand);
  click(play());
  expect(useGameStore.getState().seatView!.jinnang!.pendingJinnang?.cardId).toBe("窃玉偷香");
});

it("不可用锦囊可选读、取消或换牌，出牌只扣所选的同名锦囊", () => {
  const hand = ["急行令", "窃玉偷香", "识破诡计", "急行令"];
  const { el, snap } = startGame((engine) => {
    for (let seat = 0; seat < engine.players.length; seat++) giveTreasure(engine, seat, []);
    giveJinnang(engine, 0, hand);
    armPhase(engine, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
  });
  click(q(el, TESTIDS.jinnangToggle)!);
  const card = (id: string) => q(el, TESTIDS.jinnangCard(id))!;
  const orders = el.querySelectorAll(`[data-testid="${TESTIDS.jinnangCard("急行令")}"]`);
  const play = () => q(el, TESTIDS.actionbarPlay) as HTMLButtonElement;
  const unavailable = useGameStore
    .getState()
    .seatView!.jinnang!.options.find((option) => option.handIndex === 1)!;
  expect(card("窃玉偷香").getAttribute("aria-description")).toContain(unavailable.reason!);
  click(orders[0]);
  expect(orders[0].getAttribute("aria-pressed")).toBe("true");
  expect(q(el, TESTIDS.actionbarPass)).toBeNull();
  expect(snap().players[0].jinnangHand).toEqual(hand);

  click(card("窃玉偷香"));
  expect(orders[0].getAttribute("aria-pressed")).toBe("false");
  expect(card("窃玉偷香").getAttribute("aria-pressed")).toBe("true");
  expect(q(el, TESTIDS.selectedJinnangText)).not.toBeNull();
  expect(play().disabled).toBe(true);
  play().click();
  expect(snap().players[0].jinnangHand).toEqual(hand);

  click(card("识破诡计"));
  expect(play().disabled).toBe(true);
  click(card("识破诡计"));
  expect(q(el, TESTIDS.actionbarPass)?.hasAttribute("disabled")).toBe(false);
  click(card("窃玉偷香"));
  click(q(el, TESTIDS.actionbarCancel)!);
  expect(q(el, TESTIDS.actionbarPass)?.hasAttribute("disabled")).toBe(false);

  click(card("窃玉偷香"));
  click(orders[1]);
  expect(Array.from(orders, (card) => card.getAttribute("aria-pressed"))).toEqual([
    "false",
    "true",
  ]);
  click(play());
  expect(snap().players[0].jinnangHand).toEqual(["急行令", "窃玉偷香", "识破诡计"]);
  expect(snap().jinnangDiscard).toContain("急行令");
});

it("制衡滑读同名牌时保留已选牌位，跨排多选累计换牌总数", () => {
  const { el } = startGame((game) => {
    armPhase(game, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
    armHeldSkill(game, 0, "zhiheng");
    giveJinnang(game, 0, Array(10).fill("投石"));
  });
  click(q(el, TESTIDS.pileSkills)!);
  click(q(el, TESTIDS.skillCard("zhiheng"))!);
  click(q(el, TESTIDS.actionbarPlay)!);
  const rack = q(el, TESTIDS.jinnangHand)!;
  const cards = () => Array.from(rack.querySelectorAll<HTMLButtonElement>("[data-hand-index]"));
  const [first, second, third, fourth] = cards();
  click(first);
  click(second);
  [first, second, third, fourth].forEach((button, i) => {
    button.getBoundingClientRect = () => new DOMRect(i * 50, 0, 50, 80);
  });
  using _hit = spyOn(document, "elementFromPoint").mockReturnValue(third);
  const point = (type: string, clientX: number) =>
    act(() => {
      third.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          pointerType: "touch",
          pointerId: 6,
          isPrimary: true,
          clientX,
          clientY: 36,
        }),
      );
    });
  point("pointerdown", 120);
  point("pointermove", 170);
  expect(
    cards()
      .filter((card) => card.hasAttribute("data-raised"))
      .map((card) => card.dataset.handIndex),
  ).toEqual(["0", "1", "3"]);
  expect(fourth.getAttribute("aria-pressed")).toBe("false");
  point("pointercancel", 170);
  click(cards()[8]);
  expect(
    cards()
      .filter((card) => card.getAttribute("aria-pressed") === "true")
      .map((card) => card.dataset.handIndex),
  ).toEqual(["0", "1", "8"]);
  expect(q(el, TESTIDS.actionbarTarget)!.textContent).toContain("换3张");
});

it("一次攻后两次磨枪，待选、选投石和选城时都能读到加伤与剩余次数", () => {
  const { el, snap } = startGame((game) => {
    armPhase(game, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
    const target = game.players[1].capitalIndex;
    placePlayer(game, 0, target);
    giveJinnang(game, 1, []);
    giveJinnang(game, 0, ["冲车", "临阵磨枪", "临阵磨枪", "投石"]);
    const ram = { type: "useJinnang", cardId: "冲车", handIndex: 0 } as const;
    expect(game.submitCommand(ram)).toBeUndefined();
    expect(game.submitCommand({ ...ram, targets: [target] })).toBeUndefined();
    for (let i = 0; i < 2; i++)
      expect(
        game.submitCommand({ type: "useJinnang", cardId: "临阵磨枪", handIndex: 0 }),
      ).toBeUndefined();
  });
  const count = "本回合还可打 2 张「攻」";
  click(q(el, TESTIDS.jinnangToggle)!);
  expect(el.textContent).toContain(count);
  const seat = (index: number) => q(el, TESTIDS.seatLocate(index))!.getAttribute("aria-label");
  expect(seat(0)).toContain("临阵磨枪累计 2 点");
  expect(seat(1)).not.toContain("临阵磨枪");
  const checkReading = () => {
    const id = q(el, TESTIDS.selectedJinnangText)!.getAttribute("aria-describedby")!;
    const summary = document.getElementById(id)!;
    expect(summary.querySelector('[role="math"]')!.getAttribute("aria-label")).toContain(
      "基础 3，临阵磨枪加 2，合计 5 点",
    );
    expect(summary.textContent).toContain(count);
    expect(seat(0)).toContain("临阵磨枪累计 2 点");
  };
  click(q(el, TESTIDS.jinnangCard("投石"))!);
  checkReading();
  click(q(el, TESTIDS.actionbarPlay)!);
  click(el.querySelector(TESTIDS.cityTarget(snap().players[1].capitalIndex))!);
  checkReading();
});

it("磨枪后投石被识破，减动时连营按保城、误伤击穿和攻陷分别读出磨枪与东风的实际加伤", async () => {
  clock = installControlledClock({ monotonic: true });
  changeMotion("reduce");
  let route: TileDef[];
  const { el, controller } = startGame((game) => {
    armPhase(game, { round: 8, activeIndex: 0, turnPhase: "AwaitingJinnang" });
    armFirstTrend(game, "东风已至");
    route = unownedRoute(game, 3);
    placePlayer(game, 0, route[0].index);
    // 同为 4 点残防，空城计保住最后一点，二级己城击穿，一级敌城攻陷即止。
    for (const [index, seat] of [1, 0, 2].entries()) {
      grantProperty(game, seat, route[index].propertyId, seat === 2 ? 1 : 2);
      setDefense(game, seat, route[index].propertyId, 4);
    }
    armHeldSkill(game, 1, "kongchengji");
    setBot(game, 1, false);
    giveJinnang(game, 1, ["识破诡计"]);
    giveJinnang(game, 2, []);
    giveJinnang(game, 0, ["临阵磨枪", "临阵磨枪", "投石", "火烧连营", "急行令"]);
  });
  await act(async () => controller.viewFrom(3));
  const [saved, own, breached] = route!;
  const read = (city: TileDef) =>
    el.querySelector(TESTIDS.city(city.index))!.getAttribute("aria-description");
  const sharpen = { type: "useJinnang", cardId: "临阵磨枪", handIndex: 0 } as const;
  const stone = { type: "useJinnang", cardId: "投石" } as const;
  const fire = { type: "useJinnang", cardId: "火烧连营" } as const;
  await act(async () =>
    controller.play(sharpen, sharpen, stone, { ...stone, targets: [saved.index] }),
  );
  await act(async () =>
    controller.play({
      type: "respondReaction",
      seat: 1,
      use: true,
      cardId: "识破诡计",
      handIndex: 0,
    }),
  );
  expect(read(saved)).toContain("免损");
  expect(read(saved)).not.toContain("临阵磨枪");
  act(() => controller.resync(undefined, true));
  expect(q(el, TESTIDS.seatLocate(0))!.getAttribute("aria-label")).toContain("临阵磨枪累计 2 点");
  await act(async () => controller.play(fire, { ...fire, targets: [saved.index] }));
  expect(read(saved)).toMatch(/扣防 3 点.*临阵磨枪.*实际加伤 0 点.*空城计/);
  expect(read(saved)).not.toContain("东风");
  expect(read(own)).toMatch(/扣防 6 点.*临阵磨枪.*实际加伤 2 点.*东风已至加伤 1 点.*防御 38／40/);
  expect(read(breached)).toMatch(/扣防 4 点.*临阵磨枪.*实际加伤 1 点/);
  expect(read(breached)).not.toContain("东风");
});

it("两张冲车后制衡换来两张投石，手牌架和选牌读屏都保留本回合最后一次攻", () => {
  const { el, snap } = startGame((game) => {
    armPhase(game, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
    armHeldSkill(game, 0, "zhiheng");
    const target = game.players[1].capitalIndex;
    placePlayer(game, 0, target);
    giveJinnang(game, 1, []);
    giveJinnang(game, 0, ["冲车", "冲车", "急行令", "识破诡计", "布防"]);
    setJinnangPiles(game, ["投石", "投石"], []);
    const ram = { type: "useJinnang", cardId: "冲车", handIndex: 0 } as const;
    for (let i = 0; i < 2; i++) {
      expect(game.submitCommand(ram)).toBeUndefined();
      expect(game.submitCommand({ ...ram, targets: [target] })).toBeUndefined();
    }
  });
  const tap = (id: string) => click(q(el, id)!);
  tap(TESTIDS.pileSkills);
  tap(TESTIDS.skillCard("zhiheng"));
  tap(TESTIDS.actionbarPlay);
  tap(TESTIDS.jinnangCard("急行令"));
  tap(TESTIDS.jinnangCard("识破诡计"));
  tap(TESTIDS.actionbarTarget);
  expect(snap().players[0].jinnangHand).toEqual(["布防", "投石", "投石"]);
  const count = "本回合还可打 1 张「攻」";
  expect(el.textContent).toContain(count);
  tap(TESTIDS.jinnangCard("投石"));
  const description = q(el, TESTIDS.selectedJinnangText)!.getAttribute("aria-describedby")!;
  expect(document.getElementById(description)!.textContent).toContain(count);
});

function attackPreviews(el: HTMLElement) {
  return MAP.board.tiles
    .filter(({ index }) =>
      el.querySelector(TESTIDS.city(index))!.getAttribute("aria-description")!.includes("攻城预览"),
    )
    .map(({ index }) => index);
}

it("同城先预看投石再取消，冲车按实扣防御发即时奖励，越界点按不改选", async () => {
  let route: TileDef[];
  const { el, engine, snap } = startGame((e) => {
    route = unownedRoute(e, 5);
    const [guarded, , , , far] = route;
    placePlayer(e, 0, guarded.index);
    grantProperty(e, 1, guarded.propertyId, 3);
    grantProperty(e, 1, far.propertyId, 1);
    armPhase(e, { activeIndex: 1, turnPhase: "AwaitingJinnang" });
    giveJinnang(e, 1, ["布防"]);
    const shield = { type: "useJinnang", cardId: "布防" } as const;
    e.submitCommand(shield);
    e.submitCommand({ ...shield, targets: [guarded.index] });
    armPhase(e, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
    giveJinnang(e, 0, ["投石", "冲车"]);
  });
  const [guarded, , , , far] = route!;
  const city = () => el.querySelector(TESTIDS.city(guarded.index))!;
  const read = () => city().getAttribute("aria-description");
  const cash = snap().players[0].cash;
  click(q(el, TESTIDS.jinnangToggle)!);
  const pick = (card: string) => {
    click(q(el, TESTIDS.jinnangCard(card))!);
    click(q(el, TESTIDS.actionbarPlay)!);
    const before = engine.snapshot();
    click(city());
    expect(engine.snapshot()).toEqual(before);
    expect(read()).toContain("防御 20／20，护盾 6");
  };
  pick("投石");
  expect(read()).toContain("若本击生效，扣盾 3 点，扣防 0 点，余防 20 点，本席即时奖励 0 两");
  click(q(el, TESTIDS.actionbarCancel)!);
  await settle();
  expect(read()).not.toContain("若本击生效");
  expect(snap().players[0].jinnangHand).toEqual(["投石", "冲车"]);
  pick("冲车");
  const ram = read();
  expect(ram).toContain("若本击生效，扣盾 6 点，扣防 3 点，余防 17 点，本席即时奖励 15 两");
  click(el.querySelector(TESTIDS.city(far.index))!);
  expect(read()).toBe(ram);
  click(q(el, TESTIDS.actionbarTarget)!);
  await settle();
  expect(read()).not.toContain("若本击生效");
  expect(read()).toContain("防御 17／20，护盾 0");
  expect(snap().players[0].cash).toBe(cash + 15);
});

it("两次磨枪后投石草选区分空城计可用和已用，改选盾城只扣盾也能反超但不接城", () => {
  let route: TileDef[];
  const { el, engine } = startGame((e) => {
    route = unownedRoute(e, 4);
    const [guarded, ...unshielded] = route;
    grantProperty(e, 1, guarded.propertyId, 1);
    applyCityDamage(e, e.players[1], guarded.propertyId, 4, e.players[2]);
    unshielded.forEach((city, i) => {
      grantProperty(e, i + 1, city.propertyId, 1);
      setDefense(e, i + 1, city.propertyId, 4);
    });
    armHeldSkill(e, 2, "kongchengji");
    armHeldSkill(e, 3, "kongchengji", { lastFiredRound: e.round });
    armPhase(e, { activeIndex: 1, turnPhase: "AwaitingJinnang" });
    giveJinnang(e, 1, ["布防"]);
    const shield = { type: "useJinnang", cardId: "布防" } as const;
    e.submitCommand(shield);
    e.submitCommand({ ...shield, targets: [guarded.index] });
    armPhase(e, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
    giveJinnang(e, 0, ["临阵磨枪", "临阵磨枪", "投石"]);
    for (let i = 0; i < 2; i++)
      e.submitCommand({ type: "useJinnang", cardId: "临阵磨枪", handIndex: 0 });
  });
  const [guarded, plain, saved, spent] = route!;
  click(q(el, TESTIDS.jinnangToggle)!);
  click(q(el, TESTIDS.jinnangCard("投石"))!);
  expect(el.textContent).toContain("3＋2＝5");
  click(q(el, TESTIDS.actionbarPlay)!);
  const city = (tile: TileDef) => el.querySelector(TESTIDS.cityTarget(tile.index))!;
  click(city(plain));
  expect(city(plain).getAttribute("aria-description")).toContain(
    "扣防 4 点，余防 0 点，本席即时奖励 20 两",
  );
  click(city(saved));
  expect(city(plain).getAttribute("aria-description")).not.toContain("若本击生效");
  expect(city(saved).getAttribute("aria-description")).toContain(
    "扣防 3 点，余防 1 点，本席即时奖励 15 两，空城计保城",
  );
  const estimate = () => el.querySelector('[aria-label="攻城预估"]')!.textContent;
  expect(estimate()).toMatch(/空城计保城.*扣防 3 点.*即时奖励 · 魏 \+15 两/);
  click(city(spent));
  expect(city(spent).getAttribute("aria-description")).toContain("扣防 4 点，余防 0 点");
  expect(estimate()).toContain("魏接城");
  click(city(guarded));
  expect(city(guarded).getAttribute("aria-description")).toContain("扣盾 5 点，扣防 0 点");
  expect(city(guarded).getAttribute("aria-description")).toContain("护盾 6");
  expect(estimate()).toMatch(/未破防.*扣盾 5 点，扣防 0 点/);
  expect(estimate()).not.toMatch(/保城|接城|即时奖励/);
  expect(city(guarded).getAttribute("aria-description")).toContain(
    `${engine.players[0].guohao} 5 点反超，未破防`,
  );
  expect(el.textContent).toContain("3＋2＝5");
});

it("冲车再攻时草选原城，按空城计已用的城况预估，每次仍须确认", async () => {
  using back = androidBack();
  let route: TileDef[];
  const { el, snap } = startGame((e) => {
    armPhase(e, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
    route = unownedRoute(e, 2);
    placePlayer(e, 0, route[0].index);
    for (const city of route) grantProperty(e, 1, city.propertyId, 1);
    setDefense(e, 1, route[0].propertyId, 4);
    armHeldSkill(e, 1, "kongchengji");
    giveJinnang(e, 1, []);
    giveJinnang(e, 0, ["冲车", "冲车", "冲车"]);
  });
  const [first, other] = route!;
  const tap = (id: string) => click(q(el, id)!);
  const selectRam = () => {
    tap(TESTIDS.jinnangCard("冲车"));
    tap(TESTIDS.actionbarPlay);
  };
  const city = (tile: TileDef) => el.querySelector(TESTIDS.cityTarget(tile.index))!;
  const estimate = () => el.querySelector('[aria-label="攻城预估"]')?.textContent;
  tap(TESTIDS.jinnangToggle);
  selectRam();
  click(city(first));
  expect(estimate()).toContain("空城计保城");
  tap(TESTIDS.actionbarTarget);
  await settle();
  selectRam();
  expect(el.querySelector(TESTIDS.cityTargetPickedAny)).toBe(city(first));
  expect(estimate()).toMatch(/魏接城.*扣防 1 点/);
  expect(snap().attackJinnangPlayed).toBe(1);
  click(city(first));
  expect(q(el, TESTIDS.actionbarTarget)!.hasAttribute("disabled")).toBe(true);
  click(city(other));
  expect(el.querySelector(TESTIDS.cityTargetPickedAny)).toBe(city(other));
  back.press();
  await settle();
  expect(snap().players[0].jinnangHand).toEqual(["冲车", "冲车"]);
  selectRam();
  expect(el.querySelector(TESTIDS.cityTargetPickedAny)).toBe(city(first));
  tap(TESTIDS.actionbarTarget);
  await settle();
  expect(snap().attackJinnangPlayed).toBe(2);
  selectRam();
  expect(city(first)).toBeNull();
  expect(el.querySelector(TESTIDS.cityTargetPickedAny)).toBeNull();
  expect(q(el, TESTIDS.actionbarTarget)!.hasAttribute("disabled")).toBe(true);
});

it("改攻被拒后取消，重开投石仍草选上次打出的目标，换用冲车不沿用", () => {
  const { el, engine, completeCommand } = startGame((e) => {
    armPhase(e, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
    placePlayer(e, 0, e.players[1].capitalIndex);
    giveJinnang(e, 1, []);
    giveJinnang(e, 0, ["投石", "投石", "冲车"]);
  }, true);
  const tap = (id: string) => click(q(el, id)!);
  const submit = (id: string, rejection?: string) => {
    tap(id);
    completeCommand(rejection);
  };
  const choose = (name: string) => {
    tap(TESTIDS.jinnangCard(name));
    submit(TESTIDS.actionbarPlay);
  };
  const capital = (seat: number) =>
    el.querySelector(TESTIDS.cityTarget(engine.players[seat].capitalIndex))!;
  tap(TESTIDS.jinnangToggle);
  choose("投石");
  click(capital(1));
  submit(TESTIDS.actionbarTarget);
  choose("投石");
  click(capital(2));
  submit(TESTIDS.actionbarTarget, "目标不可用");
  submit(TESTIDS.actionbarCancel);
  choose("投石");
  expect(el.querySelector(TESTIDS.cityTargetPickedAny)).toBe(capital(1));
  submit(TESTIDS.actionbarCancel);
  choose("冲车");
  expect(el.querySelector(TESTIDS.cityTargetPickedAny)).toBeNull();
});

it("选牌先比较可攻击城，冲车仅含驿道三格内敌城，切页和取消撤掉预览", () => {
  let route: TileDef[];
  const { el, engine } = startGame((e) => {
    route = unownedRoute(e, 5);
    const [far, near] = route;
    placePlayer(e, 0, route[4].index);
    grantProperty(e, 1, near.propertyId, 1);
    grantProperty(e, 2, far.propertyId, 1);
    for (const [seat, player] of e.players.entries()) {
      if (seat !== 0) setDefense(e, seat, e.board.at(player.capitalIndex).propertyId, 0);
    }
    giveJinnang(e, 0, ["投石", "冲车", "布防", "识破诡计"]);
    armPhase(e, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
  });
  const [far, near] = route!;
  const select = (id: string) => click(q(el, TESTIDS.jinnangCard(id))!);
  const readingContext = () => {
    const id = q(el, TESTIDS.selectedJinnangText)!.getAttribute("aria-describedby");
    if (id === null) throw new Error("牌文缺少可选目标或使用限制");
    return document.getElementById(id)!;
  };
  click(q(el, TESTIDS.jinnangToggle)!);
  select("投石");
  expect(attackPreviews(el)).toEqual([near.index, far.index].sort((a, b) => a - b));
  expect(engine.pendingJinnang).toBeNull();
  select("布防");
  expect(attackPreviews(el)).toEqual([]);
  select("冲车");
  expect(attackPreviews(el)).toEqual([near.index]);
  const comparison = readingContext().querySelector('[aria-label="可攻击城池"]')!;
  expect(comparison.textContent).toContain(engine.players[1].guohao + near.name);
  expect(comparison.textContent).not.toContain(far.name);
  select("识破诡计");
  expect(attackPreviews(el)).toEqual([]);
  expect(readingContext().textContent).toContain("仅可在应答时打出");
  select("冲车");
  click(q(el, TESTIDS.pileTreasures)!);
  expect(attackPreviews(el)).toEqual([]);
  click(q(el, TESTIDS.actionbarReturn)!);
  expect(attackPreviews(el)).toEqual([near.index]);
  click(q(el, TESTIDS.actionbarPlay)!);
  expect(el.querySelectorAll(TESTIDS.cityTargetAny)).toHaveLength(1);
  expect(el.querySelector(TESTIDS.cityTarget(near.index))).not.toBeNull();
  expect(attackPreviews(el)).toEqual([near.index]);
  click(q(el, TESTIDS.actionbarCancel)!);
  expect(attackPreviews(el)).toEqual([]);
});

it("兵荒马乱在临淄选冲车，取消后重选洛阳，四格预览与确认实扣一致", async () => {
  const luoyang = MAP.board.at(8);
  const { el, snap } = startGame((e) => {
    armPhase(e, { round: 8, activeIndex: 0, turnPhase: "AwaitingJinnang" });
    armFirstTrend(e, "兵荒马乱");
    placePlayer(e, 0, 4); // 临淄。函谷关是五格外的敌都，辽东是相邻的零防敌都。
    grantProperty(e, 1, luoyang.propertyId, 1);
    setDefense(e, 3, e.board.at(e.players[3].capitalIndex).propertyId, 0);
    giveJinnang(e, 1, []);
    giveJinnang(e, 0, ["临阵磨枪", "冲车", "急行令"]);
    e.submitCommand({ type: "useJinnang", cardId: "临阵磨枪" });
  });
  click(q(el, TESTIDS.jinnangToggle)!);
  const range = () =>
    el.querySelector(TESTIDS.city(luoyang.index))!.getAttribute("aria-description");
  function choose() {
    click(q(el, TESTIDS.jinnangCard("冲车"))!);
    expect(q(el, TESTIDS.selectedJinnangText)!.textContent).toContain("3→4 格");
    expect(attackPreviews(el)).toEqual([luoyang.index]);
    expect(range()).toContain("兵荒马乱，冲车可攻第 4 格");
    click(q(el, TESTIDS.actionbarPlay)!);
    expect(el.querySelectorAll(TESTIDS.cityTargetAny)).toHaveLength(1);
    const target = () => el.querySelector(TESTIDS.cityTarget(luoyang.index))!;
    const description = q(el, TESTIDS.selectedJinnangText)!.getAttribute("aria-describedby")!;
    click(el.querySelector(TESTIDS.city(9))!); // 第五格函谷关
    expect(document.getElementById(description)!.textContent).toContain(
      "函谷关距你 5 格，超出射程 1 格。可改攻洛阳",
    );
    expect(q(el, TESTIDS.actionbarTarget)!.hasAttribute("disabled")).toBe(true);
    click(el.querySelector(TESTIDS.city(5))!); // 相邻的零防敌都
    expect(document.getElementById(description)!.textContent).not.toContain("超出射程");
    click(target());
    expect(range()).toContain("兵荒马乱，冲车可攻第 4 格");
    expect(target().getAttribute("aria-description")).toContain("扣防 10 点，余防 30 点");
  }
  choose();
  click(q(el, TESTIDS.actionbarCancel)!);
  await settle();
  expect(range()).not.toContain("兵荒马乱");
  expect(snap().players[0].jinnangHand).toEqual(["冲车", "急行令"]);
  expect(snap().attackJinnangPlayed).toBe(0);
  choose();
  click(q(el, TESTIDS.actionbarTarget)!);
  await settle();
  expect(snap().players[1].properties).toContainEqual(
    expect.objectContaining({ propertyId: luoyang.propertyId, defense: 30 }),
  );
  expect(snap().attackJinnangPlayed).toBe(1);
});

it("坚壁清野时改选修缮目标，取消后增援远城，预览与快查的实补一致", async () => {
  let route: TileDef[];
  const hand = ["修缮", "增援"];
  const { el, snap } = startGame((e) => {
    route = unownedRoute(e, 5);
    const [origin, own, , near, far] = route;
    armPhase(e, { round: 8, activeIndex: 0, turnPhase: "AwaitingJinnang" });
    armFirstTrend(e, "坚壁清野");
    placePlayer(e, 0, origin.index);
    grantProperty(e, 0, own.propertyId, 3);
    setDefense(e, 0, own.propertyId, 19);
    grantProperty(e, 1, near.propertyId, 1);
    setDefense(e, 1, near.propertyId, 10);
    grantProperty(e, 1, far.propertyId, 1);
    setDefense(e, 1, far.propertyId, 2);
    giveJinnang(e, 0, hand);
    giveJinnang(e, 1, []);
  });
  const [, own, , near, far] = route!;
  const tap = (id: string) => click(q(el, id)!);
  const target = (tile: TileDef) => el.querySelector(TESTIDS.cityTarget(tile.index))!;
  const choose = (tile: TileDef, preview: string) => {
    click(target(tile));
    expect(target(tile).getAttribute("aria-description")).toContain(`预计变化 ${preview}`);
  };
  tap(TESTIDS.jinnangToggle);
  tap(TESTIDS.jinnangCard("修缮"));
  expect(q(el, TESTIDS.selectedJinnangText)!.textContent).toContain("18 点");
  tap(TESTIDS.actionbarPlay);
  expect(el.querySelectorAll(TESTIDS.cityTargetAny)).toHaveLength(2);
  choose(own, "19→20");
  expect(target(own).getAttribute("aria-description")).toMatch(/常规恢复 1 点.*满防/);
  expect(target(own).getAttribute("aria-description")).not.toContain("坚壁清野");
  choose(near, "10→28");
  expect(target(near).getAttribute("aria-description")).toContain(
    "常规恢复 9 点，坚壁清野额外恢复 9 点",
  );
  expect(target(own).getAttribute("aria-description")).not.toContain("预计变化");
  tap(TESTIDS.actionbarCancel);
  await settle();
  expect(snap().players[0].jinnangHand).toEqual(hand);
  tap(TESTIDS.jinnangCard("增援"));
  expect(q(el, TESTIDS.selectedJinnangText)!.textContent).toContain("6 点");
  tap(TESTIDS.actionbarPlay);
  choose(far, "2→8");
  expect(target(far).getAttribute("aria-description")).toContain(
    "常规恢复 3 点，坚壁清野额外恢复 3 点",
  );
  tap(TESTIDS.actionbarTarget);
  await settle();
  expect(snap().players[0].jinnangHand).toEqual(["修缮"]);
  click(el.querySelector(TESTIDS.city(far.index))!);
  expect(q(el, SCROLL_TESTIDS.tileDetailDefense)!.textContent).toBe("8/40");
});

it("八席同城在棋子群与左翼逐席改选和撤销，取消不耗牌", async () => {
  const seats = Array.from({ length: 8 }, (_, i): SeatConfig => ({
    name: `座 ${i + 1}`,
    isBot: i !== 0,
  }));
  const together = 13;
  const { el, snap } = startGame(
    (e) => {
      for (let seat = 0; seat < seats.length; seat++) {
        placePlayer(e, seat, together);
        giveJinnang(e, seat, seat === 0 ? ["军情密探"] : []);
      }
      armPhase(e, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
    },
    false,
    undefined,
    seats,
  );
  click(q(el, TESTIDS.jinnangToggle)!);
  click(q(el, TESTIDS.jinnangCard("军情密探"))!);
  click(q(el, TESTIDS.actionbarPlay)!);
  const trigger = el.querySelector('button[aria-label="选择同城的 8 位玩家"]');
  expect(trigger).not.toBeNull();
  const openGroup = async () => {
    click(trigger!);
    await settle();
    const picker = document.querySelector('[aria-label="同城玩家"]')!;
    return (seat: number) => q(picker, TESTIDS.pawnTarget(snap().players[seat].id))!;
  };
  const target = () => useGameStore.getState().seatView?.jinnang?.targets?.selected;
  const rail = (seat: number) => q(el, TESTIDS.seatTarget(seat))!;
  for (let seat = 1; seat < seats.length; seat++) {
    const option = await openGroup();
    expect(option(0).hasAttribute("disabled")).toBe(true);
    click(option(seat));
    expect(target()).toEqual([seat]);
    // 选人和定位读取同一笔余额。逐帧滚动的数字不另占读屏位置。
    expect(rail(seat).getAttribute("aria-label")).toContain(`现金 ${snap().players[seat].cash} 两`);
    expect(q(el, TESTIDS.seatCash(seat))!.closest('[aria-hidden="true"]') !== null).toBe(true);
    expect(rail(seat).getAttribute("aria-pressed")).toBe("true");
    click(rail(seat));
    expect(target()).toEqual([]);
  }
  click(rail(7));
  const option = await openGroup();
  expect(option(7).getAttribute("aria-pressed")).toBe("true");
  expect(option(7).getAttribute("aria-label")).toContain("取消指定");
  click(option(7));
  expect(target()).toEqual([]);
  click(rail(7));
  const change = await openGroup();
  click(change(1));
  expect(target()).toEqual([1]);
  click(rail(0));
  expect(target()).toEqual([1]);
  expect(q(el, TESTIDS.actionbarTarget)!.textContent).toBe(`对${snap().players[1].guohao}用计`);
  expect(q(el, TESTIDS.actionbarTarget)?.hasAttribute("disabled")).toBe(false);
  expect(q(document, TESTIDS.warlordsOverview)).toBeNull();
  click(q(el, TESTIDS.actionbarCancel)!);
  expect(q(el, TESTIDS.seatTarget(1))).toBeNull();
  expect(snap().players[0].jinnangHand).toEqual(["军情密探"]);
});

it("会稽草选看清末击和接城人各自分银，重读局面更新达标提示，撤选不结算", async () => {
  const { engine, el, writeEngine } = startGame((game) => {
    armPhase(game, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
    grantProperty(game, 1, "prop-kuiji", 1);
    applyCityDamage(game, game.players[1], "prop-kuiji", 18, game.players[2]);
    applyCityDamage(game, game.players[1], "prop-kuiji", 12, game.players[0]);
    setDefense(game, 1, "prop-kuiji", 3);
    setCash(game, 2, game.targetNetWorth - 125);
    giveJinnang(game, 1, []);
    giveJinnang(game, 0, ["投石"]);
  });
  const recipient = engine.players[2];
  const tile = engine.tileIndexOfProperty("prop-kuiji");
  const pick = () => click(el.querySelector(TESTIDS.cityTarget(tile))!);
  const preview = () => el.querySelector('[aria-label="攻城预估"]');
  click(q(el, TESTIDS.jinnangToggle)!);
  click(q(el, TESTIDS.jinnangCard("投石"))!);
  click(q(el, TESTIDS.actionbarPlay)!);
  const before = engine.snapshot();
  pick();
  const status = q(el, TESTIDS.selectedJinnangText)!.getAttribute("aria-describedby")!;
  expect(document.getElementById(status)!.textContent).toContain(`预计${recipient.guohao}接城`);
  expect(document.getElementById(status)!.textContent).toContain(`${recipient.guohao}可能达标`);
  expect(preview()?.textContent).toContain(`${recipient.guohao}接城`);
  expect(preview()?.textContent).toContain("即时奖励 · 魏 +15 两");
  expect(preview()?.textContent).toContain("攻陷奖励 · 魏 +115 两");
  expect(preview()?.textContent).toContain("结算奖励 · 魏 +105 两");
  expect(preview()?.textContent).toContain(`结算奖励 · ${recipient.guohao} +125 两`);
  expect(preview()?.textContent).toContain(`${recipient.guohao}可能达标`);
  pick();
  expect(preview()).toBeNull();
  expect(engine.snapshot()).toEqual(before);
  pick();
  writeEngine((game) => setCash(game, 2, game.targetNetWorth - 126));
  expect(preview()).toBeNull(); // 新决策点，旧草选失效。
  pick();
  expect(preview()!.textContent).not.toContain("可能达标");
  const prior = engine.players[0].cash;
  click(q(el, TESTIDS.actionbarTarget)!);
  expect(preview()).toBeNull();
  expect(engine.findOwner("prop-kuiji")).toBe(recipient);
  expect(engine.players[0].cash - prior).toBe(235);
  expect(recipient.cash).toBe(engine.targetNetWorth - 1);
  await settle();
});

it("投石草选跳过破产席，预计反超接城不改当前同分榜，改选都城与恢复撤下旧预判", () => {
  const { engine, el, controller } = startGame((game) => {
    const [city] = unownedRoute(game, 1);
    grantProperty(game, 1, city.propertyId, 1);
    applyCityDamage(game, game.players[1], city.propertyId, 22, game.players[3]);
    applyCityDamage(game, game.players[1], city.propertyId, 8, game.players[2]);
    applyCityDamage(game, game.players[1], city.propertyId, 8, game.players[0]);
    armBankrupt(game, 3);
    setDefense(game, 1, game.board.at(game.players[1].capitalIndex).propertyId, 3);
    armPhase(game, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
    giveJinnang(game, 0, ["投石"]);
  });
  click(q(el, TESTIDS.jinnangToggle)!);
  click(q(el, TESTIDS.jinnangCard("投石"))!);
  click(q(el, TESTIDS.actionbarPlay)!);
  const reading = () => q(el, TESTIDS.selectedJinnangText)!.parentElement!.textContent;
  const city = engine.players[1].properties.at(-1)!;
  const target = el.querySelector(TESTIDS.cityTarget(engine.tileIndexOfProperty(city.propertyId)))!;
  click(target);
  expect(reading()).toContain(`${engine.players[2].guohao}同分先达到`);
  const current = q(el, TESTIDS.selectedJinnangText)!.parentElement!.querySelector("ol")!;
  expect(current.textContent).toMatch(/已破产.*22.*8.*8/);
  expect(current.textContent).not.toContain("10 点");
  expect(reading()).toContain("魏接城");
  expect(reading()).not.toContain("接城成功");
  const expected = `${engine.players[0].guohao} 10 点反超接城`;
  expect(reading()).toContain(`若生效，${expected}`);
  expect(target.getAttribute("aria-description")).toContain(expected);
  const capital = el.querySelector(TESTIDS.cityTarget(engine.players[1].capitalIndex))!;
  click(capital);
  expect(capital.getAttribute("aria-description")).toContain(
    `都城失守，${engine.players[1].guohao}保旗`,
  );
  expect(target.getAttribute("aria-description")).not.toContain(expected);
  expect(reading()).not.toContain("同分先达到");
  const intact = el.querySelector(TESTIDS.cityTarget(engine.players[2].capitalIndex))!;
  click(intact);
  expect(intact.getAttribute("aria-description")).not.toMatch(/接城|领先|保旗/);
  act(() => controller.resync(undefined, true));
  expect(intact.getAttribute("aria-description")).not.toContain("若本击生效");
});

it("冲车合计扣盾和扣防追平，预计与实际都由先达到者接城", async () => {
  let tile: TileDef;
  const { el, engine, snap } = startGame((e) => {
    [tile] = unownedRoute(e, 1);
    placePlayer(e, 0, tile.index);
    grantProperty(e, 1, tile.propertyId, 1);
    applyCityDamage(e, e.players[1], tile.propertyId, 9, e.players[2]);
    setDefense(e, 1, tile.propertyId, 3);
    armPhase(e, { activeIndex: 1, turnPhase: "AwaitingJinnang" });
    giveJinnang(e, 1, ["布防"]);
    const shield = { type: "useJinnang", cardId: "布防" } as const;
    e.submitCommand(shield);
    e.submitCommand({ ...shield, targets: [tile.index] });
    armPhase(e, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
    giveJinnang(e, 0, ["冲车"]);
  });
  click(q(el, TESTIDS.jinnangToggle)!);
  click(q(el, TESTIDS.jinnangCard("冲车"))!);
  click(q(el, TESTIDS.actionbarPlay)!);
  const before = engine.snapshot();
  const city = el.querySelector(TESTIDS.cityTarget(tile!.index))!;
  click(city);
  expect(city.getAttribute("aria-description")).toContain(
    `本席追平 9 点，先达到的${snap().players[2].guohao}接城`,
  );
  expect(engine.snapshot()).toEqual(before);
  click(q(el, TESTIDS.actionbarTarget)!);
  await settle();
  expect(snap().players[2].properties).toContainEqual(
    expect.objectContaining({ propertyId: tile!.propertyId, defense: 40, damageRanking: [] }),
  );
});

it("投石出牌前可查城，等待目标回执时快点不误开快查，回执后只改选合法城", () => {
  const { el, engine, completeCommand } = startGame((e) => {
    // 三座敌都再加十四座普通敌城。
    const free = e.board.tiles.filter((tile) => e.findOwner(tile.propertyId) === null);
    for (const tile of free.slice(0, 14)) grantProperty(e, 1, tile.propertyId, 1);
    giveJinnang(e, 0, ["投石"]);
    armPhase(e, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
  }, true);
  const tile = engine.players[1].capitalIndex;
  const city = () => el.querySelector(TESTIDS.city(tile))!;
  const cash = engine.players[0].cash;
  click(q(el, TESTIDS.jinnangToggle)!);
  click(q(el, TESTIDS.jinnangCard("投石"))!);
  click(city());
  expect(q(el, SCROLL_TESTIDS.tileDetailScroll)).not.toBeNull();
  click(q(el, SCROLL_TESTIDS.scrollClose)!);
  click(q(el, TESTIDS.seatLocate(2))!);
  click(q(el, TESTIDS.actionbarPlay)!);
  click(city());
  expect(q(el, SCROLL_TESTIDS.tileDetailScroll) === null).toBe(true);
  completeCommand();
  expect(el.querySelectorAll(TESTIDS.cityTargetAny)).toHaveLength(17);
  expect(el.querySelector(TESTIDS.cityTargetPickedAny) === null).toBe(true);
  click(city());
  expect(useGameStore.getState().seatView!.jinnang!.targets!.selected).toEqual([tile]);
  expect(q(el, TESTIDS.actionbarTarget)!.textContent).toBe(`攻${engine.board.at(tile).name}`);
  expect(el.querySelector('[aria-label="目标城池"]')!.textContent).toBe(
    engine.players[1].guohao + engine.board.at(tile).name,
  );
  click(q(el, TESTIDS.actionbarCancel)!);
  completeCommand();
  expect(q(el, TESTIDS.seatLocate(2))!.getAttribute("aria-pressed")).toBe("true");
  expect(engine.players[0].jinnangHand).toEqual(["投石"]);
  expect(engine.players[0].cash).toBe(cash);
});

it("连续快查两座城，一次返回原锦囊和右栏滚动位置", () => {
  const { el } = startGame((e) => {
    giveJinnang(e, 0, ["火烧连营", "军情密探"]);
    armPhase(e, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
  });
  click(q(el, TESTIDS.jinnangToggle)!);
  const card = q(el, TESTIDS.jinnangCard("火烧连营")) as HTMLButtonElement;
  card.focus();
  click(card);
  const right = el.querySelector<HTMLElement>("[data-peek-scroll]")!;
  const city = (index: number) => el.querySelector(TESTIDS.city(index))!;
  const detail = () => q(el, SCROLL_TESTIDS.tileDetailScroll);
  right.scrollTop = 82;
  click(city(1));
  expect(q(detail()!, SCROLL_TESTIDS.scrollTitle)?.textContent).toBe(MAP.board.at(1).name);
  expect(document.activeElement === q(detail()!, SCROLL_TESTIDS.scrollTitle)).toBe(true);
  right.scrollTop = 31;
  click(city(3));
  expect(q(detail()!, SCROLL_TESTIDS.scrollTitle)?.textContent).toBe(MAP.board.at(3).name);
  expect(right.scrollTop).toBe(0);
  click(q(el, SCROLL_TESTIDS.scrollClose)!);
  expect(detail()).toBeNull();
  expect(document.activeElement === card).toBe(true);
  expect(q(el, TESTIDS.jinnangCard("火烧连营"))?.getAttribute("aria-pressed")).toBe("true");
  expect(right.scrollTop).toBe(82);
});

it("从最小化抉择快查城池，一次返回保存的清算选择与滚动位置", async () => {
  const room = await openJinnangRoom([], (e) => {
    setCash(e, 0, 0);
    giveTreasure(e, 0, [e.treasureDeck.find(({ name }) => name === "小斛")!]);
    armDebt(e, 1000, null);
  });
  const el = await mountOnlineJinnang(room, (s) => s.interactive && s.seatView?.bankruptcy != null);
  const decision = () => q(el, SCROLL_TESTIDS.bankruptcyScroll)!;
  const tab = [...decision().querySelectorAll('[role="tab"]')].find(
    (button) => button.textContent === "珍宝",
  );
  if (tab === undefined) throw new Error("清算缺少珍宝分类");
  click(tab);
  const asset = q(decision(), SCROLL_TESTIDS.bankruptcyAsset("treasure", "hu"))!;
  const viewport = asset.closest<HTMLElement>('[data-slot="scroll-area-viewport"]')!;
  click(asset);
  viewport.scrollTop = 52;
  click(q(decision(), TESTIDS.modalMinimize)!);
  await settle();
  expect(decision().closest("[hidden]")).not.toBeNull();
  click(el.querySelector(TESTIDS.city(1))!);
  click(el.querySelector(TESTIDS.city(3))!);
  const right = el.querySelector("[data-peek-scroll]")!;
  const detail = q(right, SCROLL_TESTIDS.tileDetailScroll);
  expect(detail).not.toBeNull();
  click(q(el, SCROLL_TESTIDS.scrollClose)!);
  await settle();
  expect(decision().closest("[hidden]")).toBeNull();
  expect(asset.getAttribute("aria-pressed")).toBe("true");
  expect(viewport.scrollTop).toBe(52);
});

function seatPointer(button: Element, type: string, clientY = 0) {
  act(() => {
    button.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        pointerType: "touch",
        pointerId: 1,
        isPrimary: true,
        clientY,
        detail: type === "click" ? 1 : 0,
      }),
    );
  });
}

it("席位轻点切换定位，滑动不查人，长按半秒直达单席且跨席重开记住上次分类", async () => {
  using back = androidBack();
  clock = installControlledClock();
  const { el, snap, engine } = startGame((e) => armPhase(e, { activeIndex: 0, turnPhase: "Roll" }));
  const seat = (index: number) => q(el, TESTIDS.seatLocate(index))!;
  const overview = () => q(document, TESTIDS.warlordsOverview);
  const { guohao, capitalIndex } = snap().players[1];
  const capital = el.querySelector(TESTIDS.city(capitalIndex))!;
  const location = el.querySelector('#board-wrap [role="status"]')!;
  using hit = spyOn(document, "elementFromPoint").mockReturnValue(seat(1));
  const tapSeat = () => {
    seatPointer(seat(1), "pointerdown");
    seatPointer(seat(1), "pointerup");
    seatPointer(seat(1), "click");
    expect(overview()).toBeNull();
  };
  tapSeat();
  expect(seat(1).getAttribute("aria-pressed")).toBe("true");
  expect(location.textContent).toBe(
    `${guohao}在${engine.board.at(capitalIndex).name} · 城主为${guohao}`,
  );
  expect(capital.getAttribute("aria-description")).toContain("当前所选棋子所在城");
  expect(capital.getAttribute("aria-description")).toContain("当前所选席位名下城池");
  tapSeat();
  expect(seat(1).getAttribute("aria-pressed")).toBe("false");
  expect(location.textContent).toBe("");
  expect(capital.getAttribute("aria-description")).not.toContain("当前所选");
  seatPointer(seat(1), "pointerdown");
  seatPointer(seat(1), "pointermove", 30);
  await clock.advance(600);
  seatPointer(seat(1), "pointerup", 30);
  expect(overview()).toBeNull();
  expect(seat(1).getAttribute("aria-pressed")).toBe("false");

  seatPointer(seat(1), "pointerdown");
  await clock.advance(499);
  expect(overview()).toBeNull();
  await clock.advance(1);
  expect(q(document, TESTIDS.seatSkills)).not.toBeNull();
  seatPointer(seat(1), "pointerup");
  seatPointer(seat(1), "click");
  expect(seat(1).getAttribute("aria-pressed")).toBe("false");
  expect(overview()!.querySelector('[aria-pressed="true"]')?.getAttribute("aria-label")).toBe(
    `查看${snap().players[1].guohao}的详情`,
  );
  click(q(overview()!, TESTIDS.warlordTab("treasure"))!);
  back.press();
  await clock.advance(0);
  expect(overview()).toBeNull();
  hit.mockReturnValue(seat(0));
  seatPointer(seat(0), "pointerdown");
  await clock.advance(500);
  seatPointer(seat(0), "pointerup");
  expect(q(document, TESTIDS.seatGemModal)).not.toBeNull();
});

it("长按已定位席直达单席，返回保留定位和分类位置，选人时查阅不改目标", async () => {
  using back = androidBack();
  clock = installControlledClock();
  const { el, snap, engine } = startGame((e) => {
    giveJinnang(e, 0, ["军情密探"]);
    e.gainSkill(1, "zhijin");
    e.gainSkill(2, "yingzi");
    e.gainSkill(2, "huogong");
    armHeldSkill(e, 2, "zhijin", { lastFiredRound: null });
    placePlayer(e, 2, e.board.next(e.players[2].capitalIndex));
    armPhase(e, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
  });
  const overview = () => q(document, TESTIDS.warlordsOverview);
  const player = snap().players[2];
  const locate = q(el, TESTIDS.seatLocate(2))!;
  const location = el.querySelector('#board-wrap [role="status"]')!;
  expect(location.textContent).toBe("");
  click(locate);
  expect(locate.getAttribute("aria-pressed")).toBe("true");
  expect(location.textContent).toBe(`${player.guohao}在${engine.board.at(player.position).name}`);
  expect(overview()).toBeNull();
  expect(
    el
      .querySelector(`[data-token-player="${player.id}"][data-pawn-focused]`)
      ?.getAttribute("data-pawn-tile"),
  ).toBe(String(player.position));
  expect(
    el.querySelector(TESTIDS.city(player.position))?.hasAttribute("data-city-seat-location"),
  ).toBe(true);
  expect(
    el.querySelector(TESTIDS.city(player.capitalIndex))?.hasAttribute("data-city-seat-holding"),
  ).toBe(true);
  (locate as HTMLButtonElement).focus();
  using hit = spyOn(document, "elementFromPoint").mockReturnValue(locate);
  seatPointer(locate, "pointerdown");
  await clock.advance(500);
  seatPointer(locate, "pointerup");
  expect(q(document, TESTIDS.seatSkills)).not.toBeNull();
  click(q(document, TESTIDS.warlordTab("city"))!);
  expect(q(document, TESTIDS.cityLedgerRow(player.properties[0].propertyId))).not.toBeNull();
  back.press();
  await clock.advance(0);
  expect(overview()).toBeNull();
  expect(document.activeElement === locate).toBe(true);
  expect(locate.getAttribute("aria-pressed")).toBe("true");
  back.press();
  expect(locate.getAttribute("aria-pressed")).toBe("false");
  expect(location.textContent).toBe("");
  click(q(el, TESTIDS.topbarOverview)!);
  for (const [seat, player] of snap().players.entries()) {
    expect(q(overview()!, TESTIDS.warlordsHand(seat))?.textContent).toBe(
      String(player.jinnangHandCount),
    );
  }
  const parent = overview()!;
  const viewport = parent.querySelector<HTMLElement>('[data-slot="scroll-area-viewport"]')!;
  viewport.scrollTop = 72;
  const nation = (seat: number) =>
    parent.querySelector(`[aria-label="查看${snap().players[seat].guohao}的详情"]`)!;
  click(nation(2));
  expect(q(parent, TESTIDS.cityLedger)).not.toBeNull();
  viewport.scrollTop = 44;
  click(q(parent, TESTIDS.warlordTab("skill"))!);
  const seatSkills = q(parent, TESTIDS.seatSkills)!;
  const fire = q(seatSkills, TESTIDS.skillCard("huogong"))!;
  viewport.scrollTop = 36;
  click(fire);
  const reading = q(document, TESTIDS.skillReading)!;
  expect(reading.textContent).toContain(skillById("huogong").desc);
  expect(q(reading, TESTIDS.actionbarPlay)).toBeNull();
  expect(engine.pendingSkill).toBeNull();
  click(reading.querySelector('[aria-label="关闭"]')!);
  await clock.advance(0);
  expect(document.activeElement).toBe(fire);
  expect(viewport.scrollTop).toBe(36);
  click(nation(1));
  expect(viewport.scrollTop).toBe(0);
  expect(q(parent, TESTIDS.skillCard("zhijin"))!.getAttribute("aria-label")).not.toContain("标记");
  click(nation(2));
  expect(viewport.scrollTop).toBe(36);
  click(q(parent, TESTIDS.warlordTab("city"))!);
  expect(viewport.scrollTop).toBe(44);

  const city = snap().players[2].properties[0].propertyId;
  click(q(parent, TESTIDS.cityLedgerRow(city))!);
  expect(q(document, SCROLL_TESTIDS.tileDetailScroll)).not.toBeNull();
  click(q(document, SCROLL_TESTIDS.scrollClose)!);
  expect(q(document, SCROLL_TESTIDS.tileDetailScroll)).toBeNull();
  expect(viewport.scrollTop).toBe(44);
  click([...parent.querySelectorAll("button")].find((button) => button.textContent === "总览")!);
  expect(overview()).toBe(parent);
  expect(viewport.scrollTop).toBe(72);
  click(q(parent, TESTIDS.modalClose)!);
  await clock.advance(0);

  click(q(el, TESTIDS.jinnangToggle)!);
  click(q(el, TESTIDS.jinnangCard("军情密探"))!);
  click(q(el, TESTIDS.actionbarPlay)!);
  expect(q(el, TESTIDS.seatLocate(1))).toBeNull();
  const target = q(el, TESTIDS.seatTarget(1))!;
  click(target);
  expect(target.getAttribute("aria-pressed")).toBe("true");
  hit.mockReturnValue(target);
  seatPointer(target, "pointerdown");
  await clock.advance(500);
  seatPointer(target, "pointerup");
  seatPointer(target, "click");
  expect(q(document, TESTIDS.cityLedger)).not.toBeNull();
  back.press();
  await clock.advance(0);
  expect(q(el, TESTIDS.seatTarget(1))!.getAttribute("aria-pressed")).toBe("true");
  expect(overview()).toBeNull();
});

it("安卓系统返回从城池退到城池分类、玩家详情总览，最后退回对局", async () => {
  using back = androidBack();
  clock = installControlledClock();
  const { el, snap } = startGame((e) => armPhase(e, { activeIndex: 0, turnPhase: "Roll" }));
  click(q(el, TESTIDS.topbarOverview)!);
  const overview = () => q(document, TESTIDS.warlordsOverview);
  click(overview()!.querySelector(`[aria-label="查看${snap().players[0].guohao}的详情"]`)!);
  click(q(overview()!, TESTIDS.warlordTab("city"))!);
  const city = snap().players[0].properties[0].propertyId;
  click(q(overview()!, TESTIDS.cityLedgerRow(city))!);

  back.press();
  await clock.advance(0);
  expect(q(document, SCROLL_TESTIDS.tileDetailScroll)).toBeNull();
  expect(q(document, TESTIDS.cityLedger)).not.toBeNull();
  expect(overview()).not.toBeNull();

  back.press();
  await clock.advance(0);
  expect(q(document, TESTIDS.cityLedger)).toBeNull();
  expect(overview()).not.toBeNull();

  back.press();
  await clock.advance(0);
  expect(overview()).toBeNull();
});

async function waitForGameState(
  label: string,
  ready: (state: ReturnType<typeof useGameStore.getState>) => boolean,
): Promise<void> {
  await act(async () => {
    if (ready(useGameStore.getState())) return;
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    const unsubscribe = useGameStore.subscribe((state) => {
      if (ready(state)) resolve();
    });
    const deadline = setTimeout(() => reject(new Error(`等待${label}超时`)), 4000);
    try {
      await promise;
    } finally {
      clearTimeout(deadline);
      unsubscribe();
    }
  });
}

async function openJinnangRoom(hand: string[], prepare: (game: GameEngine) => void) {
  const room = await openHeadlessTestRoom(hand, prepare);
  online = { room, previousServer: getServerBase() };
  return room;
}

async function mountOnlineJinnang(
  room: TestRoom,
  ready: (state: ReturnType<typeof useGameStore.getState>) => boolean = (s) =>
    s.interactive && s.seatView?.jinnang?.stage === "hand",
  seat = 0,
) {
  setServerBase("http://android-room.test");
  const join = async (input: Parameters<typeof fetch>[0]) => {
    const path = new URL(String(input)).pathname;
    if (path === "/health") return Response.json({ ok: true, version: pkg.version });
    expect(path).toBe("/room/join");
    return Response.json(room.joinReply(seat));
  };
  using _join = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(join, { preconnect: fetch.preconnect }),
  );
  const controller = new OnlineController(MAP, "guanzhong", {
    socketFactory(url) {
      const { pathname, search } = new URL(url);
      return new NativeWebSocket(
        new URL(pathname + search, room.wsUrl(seat)),
      ) as unknown as WebSocketLike;
    },
  });
  setController(controller);
  await controller.joinRoom(room.id);
  await waitForGameState("入座后的可操作局面", ready);
  // 清算卷轴首次挂载时，滚动区在微任务中提交测量。
  return act(async () => screen.mount(<GameScreen />));
}

it.each([
  ["珍宝", TESTIDS.pileTreasures],
  ["技能", TESTIDS.pileSkills],
] as const)(
  "草选急行令切到%s时不能误结束，返回取消后可从该页结束出牌",
  async (_resource, resourceTab) => {
    const room = await openJinnangRoom([], (engine) => giveJinnang(engine, 0, ["急行令"]));
    const el = await mountOnlineJinnang(room);
    const card = () => q(el, TESTIDS.jinnangCard("急行令"))!;
    const switchResource = () => click(q(el, resourceTab)!);
    const pass = () => q(el, TESTIDS.actionbarPass) as HTMLButtonElement | null;

    click(q(el, TESTIDS.jinnangToggle)!);
    click(card());
    switchResource();
    expect(pass() === null).toBe(true);
    expect(q(el, TESTIDS.actionbarPlay)).toBeNull();
    click(q(el, TESTIDS.actionbarReturn)!);
    expect(card().getAttribute("aria-pressed")).toBe("true");
    expect(q(el, TESTIDS.actionbarPlay)?.hasAttribute("disabled")).toBe(false);
    click(q(el, TESTIDS.actionbarCancel)!);
    switchResource();
    expect(pass()?.disabled).toBe(false);
    click(pass()!);
    await waitForGameState("房间结束出牌", (s) => s.snapshot?.turnPhase === "Roll");
    expect(useGameStore.getState().snapshot!.players[0].jinnangHand).toEqual(["急行令"]);
  },
);

it("安卓从牌架打出随机应变，两侧均可先选、改选和撤回，确认后才替换或保留", async () => {
  using back = androidBack();
  const room = await openJinnangRoom([], (engine) => {
    armHeldSkill(engine, 0, "zhiheng", { lastFiredRound: engine.round });
    armHeldSkill(engine, 0, "zhijin", { lastFiredRound: null });
    engine.gainSkill(0, "delongwangshu");
    engine.gainSkill(0, "shengougolei");
    leaveSkillCandidates(engine, 0, "suifeng", ["huogong", "yingzi"]);
    giveJinnang(engine, 0, ["随机应变", "随机应变", "随机应变", "横征暴敛"]);
  });
  const el = await mountOnlineJinnang(room);
  click(q(el, TESTIDS.jinnangToggle)!);
  const state = () => useGameStore.getState();
  const openSwap = async (motion: "中途减动" | "已减动") => {
    click(q(el, TESTIDS.jinnangCard("随机应变"))!);
    click(q(el, TESTIDS.actionbarPlay)!);
    await waitForGameState("换技选项", (s) => s.seatView?.skillSwap != null && s.interactive);
    const fan = () => el.querySelector('[data-card-motion="skillSwap"]');
    if (motion === "中途减动") {
      expect(fan()).not.toBeNull();
      expect(modalQ(SCROLL_TESTIDS.scrollShell)).toBeNull();
      changeMotion("reduce");
      await settle();
    }
    expect(fan()).toBeNull();
    return q(document, SCROLL_TESTIDS.scrollShell)!;
  };
  const button = (scope: Element, text: string) =>
    [...scope.querySelectorAll("button")].find((entry) => entry.textContent === text)!;
  const card = (scope: Element, id: string) => q(scope, TESTIDS.skillCard(id))!;
  const reading = (scope: Element, name: string) =>
    scope.querySelector(`[aria-label="${name}牌文"]`)?.textContent;
  const heldSkills = () => state().snapshot!.players[0].heldSkills;
  const before = heldSkills();
  const compare = await openSwap("中途减动");
  const candidates = state().seatView!.skillSwap!.candidates;
  const fire = candidates.find(({ id }) => id === "huogong")!;
  const other = candidates.find(({ id }) => id === "yingzi")!;
  for (const { skillId } of before) expect(card(compare, skillId)).not.toBeNull();
  click(card(compare, "zhiheng"));
  expect(card(compare, "zhiheng").getAttribute("aria-pressed")).toBe("true");
  expect(state().seatView!.skillSwap).toMatchObject({ newSkillId: null, oldSkillId: null });
  expect(button(compare, "确认替换").disabled).toBe(true);
  click(card(compare, other.id));
  expect(state().seatView!.skillSwap).toMatchObject({
    newSkillId: other.id,
    oldSkillId: "zhiheng",
  });
  click(card(compare, fire.id));
  expect(state().seatView!.skillSwap).toMatchObject({ newSkillId: fire.id, oldSkillId: "zhiheng" });
  expect(button(compare, "确认替换").disabled).toBe(false);
  expect(reading(compare, fire.name)).toContain(fire.desc);
  expect(reading(compare, fire.name)).toContain("冷却周期 5 轮");
  expect(card(compare, "zhiheng").textContent).toContain("冷却剩 1 轮");
  click(card(compare, fire.id));
  expect(button(compare, "确认替换").disabled).toBe(true);
  expect(card(compare, "zhiheng").getAttribute("aria-pressed")).toBe("true");
  expect(card(compare, "zhiheng").getAttribute("aria-label")).toContain("冷却剩 1 轮");
  click(card(compare, other.id));
  back.press();
  expect(card(compare, other.id).getAttribute("aria-pressed")).toBe("false");
  expect(card(compare, "zhiheng").getAttribute("aria-pressed")).toBe("true");
  click(card(compare, fire.id));
  click(card(compare, "zhiheng"));
  expect(state().seatView!.skillSwap).toMatchObject({ newSkillId: fire.id, oldSkillId: null });
  expect(button(compare, "确认替换").disabled).toBe(true);
  click(button(compare, "不替换"));
  await waitForGameState("保留后继续出牌", (s) => s.seatView?.jinnang?.canPass === true);
  expect(heldSkills()).toEqual(before);

  const swap = await openSwap("已减动");
  click(card(swap, other.id));
  click(card(swap, "zhiheng"));
  const offered = state().seatView!.skillSwap!.candidates;
  back.press();
  expect(state().seatView!.skillSwap).toMatchObject({ newSkillId: other.id, oldSkillId: null });
  back.press();
  expect(state().seatView!.skillSwap).toMatchObject({
    newSkillId: null,
    oldSkillId: null,
    candidates: offered,
  });
  expect(card(swap, other.id).getAttribute("aria-pressed")).toBe("false");
  click(card(swap, fire.id));
  const confirm = button(swap, "确认替换");
  expect(confirm.disabled).toBe(true);
  click(card(swap, "zhiheng"));
  click(card(swap, "suifeng"));
  expect(swap.querySelector('[role="status"]')!.textContent).toBe("细水长流 → 火攻");
  expect(heldSkills()).toEqual(before);
  expect(confirm.disabled).toBe(false);
  click(confirm);
  await waitForGameState("换技后继续出牌", (s) => s.seatView?.jinnang?.canPass === true);
  const after = [...before.slice(0, -1), { skillId: fire.id, lastFiredRound: null }];
  expect(heldSkills()).toEqual(after);

  const single = await openSwap("已减动");
  expect(state().seatView!.skillSwap!.candidates.map(({ id }) => id)).toEqual([other.id]);
  click(card(single, other.id));
  click(button(single, "不替换"));
  await waitForGameState(
    "只剩一项候选时保留后继续出牌",
    (s) => s.seatView?.jinnang?.canPass === true,
  );
  expect(heldSkills()).toEqual(after);
  const { jinnangDiscard, log } = state().snapshot!;
  expect(jinnangDiscard).toEqual(["随机应变", "随机应变", "随机应变"]);
  expect(log.filter(({ brief }) => brief === "蜀 保留原有技能")).toHaveLength(2);
  expect(log.map(({ brief }) => brief)).toContain("蜀 以【火攻】换下【细水长流】");
});

it("安卓结束出牌后与同房无界面座位观察同一次行军落格、购城及原座恢复", async () => {
  let route!: TileDef[];
  let capitals!: number[];
  const room = await openJinnangRoom([], (engine) => {
    // 购城会进入下一轮。让各席已满额，本例聚焦城池结算及查阅。
    for (const [seat] of engine.players.entries())
      for (const skillId of ["yingzi", "shengougolei", "delongwangshu", "zhijin", "chubianbujing"])
        engine.gainSkill(seat, skillId);
    giveJinnang(engine, 0, ["横征暴敛", "识破诡计", "横征暴敛"]);
    capitals = engine.players.map(({ capitalIndex }) => capitalIndex);
    route = unownedRoute(
      engine,
      3,
      ([, , city]) => engine.catalog.get(city.propertyId)!.tier === "名",
    );
    placePlayer(engine, 0, route[0].index);
    pinDice(engine, "march", [2]);
    // 下一席得到反应牌，直接进入起摇，不打开需要校准的出牌窗。
    setJinnangPiles(engine, ["识破诡计", "识破诡计"], []);
  });
  const [start, via, target] = route;
  const observer = new HeadlessPlayer(room.id, 1);
  const connectObserver = () => act(() => room.connect(observer));
  try {
    const el = await mountOnlineJinnang(room);
    const wire = await connectObserver();
    const board = () => observer.queries.board;
    const cityTarget = () => el.querySelector(`#bv-tiles ${TESTIDS.city(target.index)}`)!;
    expect(board().seats.map(({ position }) => position)).toEqual([
      start.index,
      capitals[1],
      capitals[2],
    ]);
    expect(board().cities).toHaveLength(MAP.board.count);
    expect(cityTarget().getAttribute("aria-label")).toBe(target.name);
    expect(board().cities[target.index]).toMatchObject({
      tile: { name: target.name },
      property: { id: target.propertyId, purchasePrice: 2300 },
      owner: null,
      income: 115,
    });

    const state = () => useGameStore.getState();
    expect(q(el, TESTIDS.jinnangToggle)?.getAttribute("aria-selected")).toBe("true");
    const levy = el.querySelectorAll(`[data-testid="${TESTIDS.jinnangCard("横征暴敛")}"]`);
    const initialStep = state().seatView!.decisionPoint;
    click(levy[1]);
    expect(state().seatView?.jinnang?.selectedHandIndex).toBe(2);
    expect(state().seatView?.decisionPoint).toBe(initialStep);
    click(q(el, TESTIDS.actionbarPlay)!);
    await waitForGameState(
      "符合同一牌位置的结算与新授权",
      (s) => s.seatView?.jinnang?.canPass === true && s.seatView.decisionPoint !== initialStep,
    );
    expect(state().snapshot?.players[0].jinnangHand).toEqual(["横征暴敛", "识破诡计"]);

    click(q(el, TESTIDS.pileTreasures)!);
    expect(q(el, TESTIDS.pileTreasures)!.getAttribute("aria-selected")).toBe("true");
    expect(q(el, TESTIDS.jinnangRack)).toBeNull();
    click(q(el, TESTIDS.actionbarPass)!);
    await waitForGameState("结束出牌事件", (s) => s.snapshot?.turnPhase === "Roll");
    expect(state().seatView?.decisionPoint).toBeNull();
    expect(state().snapshot?.players[0].position).toBe(start.index);
    await act(async () => {
      await room.advance(AUTO_ROLL_DELAY_MS);
      await observer.readUntil(
        (m) => m.type === "events" && m.events.some((event) => event.kind === "marchArrived"),
        "公开行军到达",
      );
    });
    await waitForGameState(
      "房间自动行军到达",
      (s) => s.snapshot?.players[0].position === target.index,
    );
    expect(observer.marches).toMatchObject([
      {
        kind: "marchArrived",
        seat: 0,
        path: { from: start.index, traversed: [via.index, target.index], landIndex: target.index },
      },
    ]);
    expect(board().seats.map(({ position }) => position)).toEqual(
      state().seatView!.snapshot.players.map(({ position }) => position),
    );
    const cashBefore = board().seats[0].cash;
    const snapshotCount = wire.frames.filter(({ type }) => type === "snapshot").length;

    act(() => document.dispatchEvent(new Event("visibilitychange")));
    await waitForGameState(
      "行军后购城抉择",
      (s) => s.interactive && s.seatView?.decisionOptions?.kind === "landDecision",
    );
    click(q(document, TESTIDS.actionButton("buy"))!);
    await act(async () => {
      await observer.readUntil(
        (m) => m.type === "events" && m.events.some((event) => event.kind === "propertyBought"),
        "公开购城结果",
      );
    });
    await waitForGameState(
      "安卓收到购城",
      (s) =>
        s.snapshot?.players[0].properties.some(
          ({ propertyId }) => propertyId === target.propertyId,
        ) === true,
    );
    expect(wire.frames.filter(({ type }) => type === "snapshot")).toHaveLength(snapshotCount);
    const purchased = board();
    const city = purchased.cities[target.index];
    expect(q(el, TESTIDS.pileTreasures)!.getAttribute("aria-selected")).toBe("true");
    expect(city.owner).toMatchObject({
      seat: 0,
      guohao: "蜀",
      level: 1,
      defense: 40,
      fullDefense: 40,
      currentIncome: 115,
      trade: { multiplier: 3, addition: 0 },
    });
    // 同批进入下一轮，新购名城随即入账 115 两守城收益。
    expect(purchased.seats[0].cash).toBe(cashBefore - 2300 + 115);
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    expect(cityTarget().getAttribute("aria-description")).toContain(
      `防御 ${city.owner!.defense}／${city.owner!.fullDefense}`,
    );

    click(cityTarget());
    const detail = q(document, SCROLL_TESTIDS.tileDetailScroll)!;
    expect(detail.textContent).toContain(`${city.owner!.guohao}持有`);
    expect(q(detail, SCROLL_TESTIDS.tileDetailDefense)?.textContent).toBe(
      `${city.owner!.defense}/${city.owner!.fullDefense}`,
    );
    expect(detail.textContent).toMatch(new RegExp(`城价\\s*${city.property.purchasePrice} 两`));
    click(q(el, SCROLL_TESTIDS.scrollClose)!);
    click(q(el, TESTIDS.topbarOverview)!);
    click(q(document, TESTIDS.warlordsOverview)!.querySelector('[aria-label="查看蜀的详情"]')!);
    click(q(document, TESTIDS.warlordTab("city"))!);
    const ledger = q(document, TESTIDS.cityLedgerRow(city.property.id))!;
    expect(ledger.getAttribute("aria-label")).toContain(`${city.owner!.level} 级`);
    expect(ledger.textContent).toContain(`${city.owner!.currentIncome} 两`);

    await connectObserver();
    expect(board()).toEqual(purchased);
    expect(observer.marches).toEqual([]);
  } finally {
    observer.close();
  }
});

it("联机兵粮寸断改选跟随棋子，确认后只扣指定的一张并按新牌位重排", async () => {
  const hand = [
    "兵粮寸断",
    "火烧连营",
    "兵粮寸断",
    "军情密探",
    "识破诡计",
    "随机应变",
    "半路杀出",
    "布防",
    "横征暴敛",
  ];
  const room = await openJinnangRoom([], (engine) => giveJinnang(engine, 0, hand));
  const el = await mountOnlineJinnang(room);
  const confirm = () => q(el, TESTIDS.actionbarTarget)!;
  const seat = (index: number) => q(el, TESTIDS.seatTarget(index))!;
  const pawn = (index: number) => q(el, TESTIDS.pawnTarget(snap().players[index].id));
  const face = () => q(el, TESTIDS.jinnangTargetCard);
  const toggle = () => q(el, TESTIDS.jinnangToggle)!;
  const twins = () => [
    ...el.querySelectorAll(`[data-testid="${TESTIDS.jinnangCard("兵粮寸断")}"]`),
  ];
  const snap = () => useGameStore.getState().snapshot!;

  const displayedSlots = () =>
    Array.from(q(el, TESTIDS.jinnangHand)!.querySelectorAll("[data-hand-index]"), (card) =>
      card.getAttribute("data-hand-index"),
    );

  expect(toggle().getAttribute("aria-selected")).toBe("true");
  expect(displayedSlots()).toEqual(["3", "0", "2", "8", "1", "7", "5", "4", "6"]);
  expect(twins().map((card) => card.getAttribute("aria-label"))).toEqual([
    "兵粮寸断，第 2 张",
    "兵粮寸断，第 3 张",
  ]);
  click(twins()[0]);
  expect(twins().map((card) => card.getAttribute("aria-pressed"))).toEqual(["true", "false"]);
  click(twins()[1]);
  expect(twins().map((card) => card.getAttribute("aria-pressed"))).toEqual(["false", "true"]);
  expect(q(el, TESTIDS.actionbarPlay)!.textContent).toBe("选择目标");
  click(q(el, TESTIDS.actionbarPlay)!);
  await waitForGameState(
    "进入兵粮寸断目标段",
    (s) => s.interactive && s.seatView?.jinnang?.stage === "target",
  );
  expect(q(el, TESTIDS.jinnangRack)!.querySelector("button")).toBeNull();
  expect(face()?.getAttribute("data-hand-index")).toBe("2");
  expect(face()?.getAttribute("aria-label")).toBe("兵粮寸断");
  expect(confirm().textContent).toBe("确认出牌");
  expect(confirm().hasAttribute("disabled")).toBe(true);
  expect(toggle().getAttribute("aria-selected")).toBe("true");
  click(q(el, TESTIDS.pileSkills)!);
  expect(face()).toBeNull();
  expect(q(el, TESTIDS.actionbarTarget)).toBeNull();
  click(toggle());
  expect(q(el, TESTIDS.jinnangRack)!.querySelector("button")).toBeNull();
  expect(face()?.getAttribute("data-hand-index")).toBe("2");
  using _wuHit = spyOn(pawn(1)!, "getBoundingClientRect").mockReturnValue(
    new DOMRect(90, 90, 40, 40),
  );
  using _weiHit = spyOn(pawn(2)!, "getBoundingClientRect").mockReturnValue(
    new DOMRect(100, 90, 40, 40),
  );
  click(pawn(2)!);
  expect(seat(2).getAttribute("aria-pressed")).toBe("true");
  expect(confirm().textContent).toBe(`对${snap().players[2].guohao}用计`);
  expect(confirm().hasAttribute("disabled")).toBe(false);
  click(seat(2));
  expect(confirm().textContent).toBe("确认出牌");
  expect(pawn(2)!.getAttribute("aria-pressed")).toBe("false");
  click(pawn(2)!);
  act(() => {
    // 吴的棋子中心落在魏的触区内时，触点仍选择最近的吴。
    pawn(2)!.dispatchEvent(
      new MouseEvent("click", { bubbles: true, detail: 1, clientX: 110, clientY: 110 }),
    );
  });
  expect(seat(1).getAttribute("aria-pressed")).toBe("true");
  expect(seat(2).getAttribute("aria-pressed")).toBe("false");
  expect(confirm().hasAttribute("disabled")).toBe(false);
  expect(snap().players[0].jinnangHand).toEqual(hand);
  click(q(el, TESTIDS.pileTreasures)!);
  expect(face()).toBeNull();
  expect(toggle().getAttribute("aria-selected")).toBe("false");
  click(toggle());
  expect(q(el, TESTIDS.jinnangRack)!.querySelector("button")).toBeNull();
  expect(face()?.getAttribute("data-hand-index")).toBe("2");
  expect(seat(1).getAttribute("aria-pressed")).toBe("true");
  expect(seat(2).getAttribute("aria-pressed")).toBe("false");
  expect(confirm().textContent).toBe(`对${snap().players[1].guohao}用计`);
  using sends = spyOn(NativeWebSocket.prototype, "send");
  click(confirm());
  expect(sends).toHaveBeenCalledTimes(1);
  expect(q(el, TESTIDS.actionbarTarget)).toBeNull();
  expect(q(el, TESTIDS.decisionProgress)!.textContent).toContain("正在提交");
  expect(snap().players[0].jinnangHand).toEqual(hand);
  await waitForGameState(
    "兵粮寸断结算后恢复牌架",
    (s) =>
      s.interactive &&
      s.seatView?.jinnang?.stage === "hand" &&
      s.snapshot?.jinnangDiscard.includes("兵粮寸断") === true,
  );
  expect(q(el, TESTIDS.actionbarPass)!.hasAttribute("disabled")).toBe(false);
  expect(snap().players[0].jinnangHand).toEqual([
    "兵粮寸断",
    "火烧连营",
    "军情密探",
    "识破诡计",
    "随机应变",
    "半路杀出",
    "布防",
    "横征暴敛",
  ]);
  expect(displayedSlots()).toEqual(["2", "0", "7", "1", "6", "4", "3", "5"]);
  expect(
    useNetStore.getState().lastEvents?.filter((event) => event.kind === "jinnangInflicted"),
  ).toHaveLength(1);
  expect(q(el, TESTIDS.seatLocate(1))!.getAttribute("aria-label")).toContain("跳过下次摸牌");
  expect(q(el, TESTIDS.seatLocate(2))!.getAttribute("aria-label")).not.toContain("跳过下次摸牌");
});

it("联机响应窗只消耗混排手牌中选中的那张识破", async () => {
  const hand = ["识破诡计", "火烧连营", "识破诡计", "半路杀出", "兵粮寸断"];
  const room = await openJinnangRoom(hand, (engine) => giveJinnang(engine, 0, ["横征暴敛"]));
  const caster = new HeadlessPlayer(room.id, 0);
  await room.connect(caster);
  expect(caster.act({ type: "selectCard", handIndex: 0 }).status).toBe("draft");
  expect(caster.act({ type: "confirm" }).status).toBe("submitted");
  await caster.readUntil(
    (frame) =>
      frame.type === "events" && frame.events.some(({ kind }) => kind === "reactionOpened"),
    "横征暴敛开窗",
  );
  const el = await mountOnlineJinnang(room, (s) => s.seatView?.reaction?.canRespond === true, 1);
  const rack = q(el, TESTIDS.reactionHand)!;
  const cards = Array.from(rack.querySelectorAll("[data-hand-index]"));
  const handIndex = (card: Element) => card.getAttribute("data-hand-index");
  expect(cards.map(handIndex)).toEqual(["4", "1", "0", "2", "3"]);
  expect(cards.filter((card) => card.hasAttribute("aria-pressed")).map(handIndex)).toEqual([
    "0",
    "2",
  ]);
  const counters = rack.querySelectorAll(`[data-testid="${TESTIDS.jinnangCard("识破诡计")}"]`);
  expect(Array.from(counters, (card) => card.getAttribute("aria-label"))).toEqual([
    "识破诡计，第 3 张",
    "识破诡计，第 4 张",
  ]);
  expect(useGameStore.getState().seatView?.reaction?.selectedCard).toMatchObject({
    handIndex: 0,
  });
  click(counters[1]);
  expect(useGameStore.getState().seatView?.reaction?.selectedCard).toMatchObject({
    handIndex: 2,
  });

  click(q(el, TESTIDS.reactionConfirm)!);
  await waitForGameState("识破用牌结算", (s) => s.snapshot?.pendingReaction === null);
  expect(useGameStore.getState().snapshot?.players[1].jinnangHand).toEqual([
    "识破诡计",
    "火烧连营",
    "半路杀出",
    "兵粮寸断",
  ]);
  expect(useNetStore.getState().lastEvents).toContainEqual(
    expect.objectContaining({ kind: "reactionAnswered", handIndex: 2 }),
  );
});

it("安卓联机火烧连营改选后更新逐城扣防和分银，系统返回取消并还焦原牌位", async () => {
  using back = androidBack();
  const hand = ["火烧连营", "兵粮寸断", "火烧连营"];
  const room = await openJinnangRoom([], (engine) => {
    placePlayer(engine, 0, 12);
    giveJinnang(engine, 0, hand);
    grantProperty(engine, 1, "prop-xiangyang", 2);
    setDefense(engine, 1, "prop-xiangyang", 2);
    setDefense(engine, 1, "prop-wolong", 1);
    setCash(engine, 1, 9907);
  });
  using sends = spyOn(NativeWebSocket.prototype, "send");
  const el = await mountOnlineJinnang(room);
  const state = () => useGameStore.getState();
  const lastFrame = () => JSON.parse(String(sends.mock.calls.at(-1)![0]));
  const card = { type: "useJinnang", cardId: "火烧连营", handIndex: 2 };
  const fireWallCards = () =>
    el.querySelectorAll(`[data-testid="${TESTIDS.jinnangCard(card.cardId)}"]`);
  const handPoint = state().seatView!.decisionPoint;
  click(q(el, TESTIDS.jinnangToggle)!);
  click(fireWallCards()[1]);
  back.press();
  expect(state().seatView!.jinnang!.selectedOption).toBeNull();
  expect(state().seatView!.decisionPoint).toBe(handPoint);
  click(fireWallCards()[1]);
  click(q(el, TESTIDS.actionbarPlay)!);
  expect(lastFrame()).toMatchObject({
    type: "submit",
    submission: { decisionPoint: handPoint, cmd: card },
  });
  await waitForGameState(
    "房间火源选项",
    (s) => s.interactive && s.seatView?.jinnang?.stage === "target",
  );
  const targetPoint = state().seatView!.decisionPoint;
  expect(targetPoint).not.toBe(handPoint);
  click(el.querySelector(TESTIDS.cityTarget(12))!);
  const estimate = () => el.querySelector('[aria-label="攻城预估"]')!.textContent;
  expect(estimate()).toMatch(
    /襄阳.*降至 1 级.*余防 39 点.*卧龙岗.*吴保有都城.*失去银子 · 吴 −4953 两/,
  );
  expect(estimate()).toContain("蜀合计 +4973 两");
  click(el.querySelector(TESTIDS.cityTarget(13))!);
  expect(estimate()).not.toContain("襄阳");
  expect(estimate()).toContain("蜀合计 +4958 两");
  expect(state().seatView?.jinnang?.targets?.selected).toEqual([13]);
  expect(q(el, TESTIDS.actionbarTarget)?.hasAttribute("disabled")).toBe(false);
  back.press();
  expect(lastFrame()).toMatchObject({
    type: "submit",
    submission: { decisionPoint: targetPoint, cmd: { ...card, cancel: true } },
  });
  await waitForGameState(
    "房间取消火源选择",
    (s) => s.interactive && s.seatView?.jinnang?.stage === "hand",
  );
  expect(state().seatView!.decisionPoint).not.toBe(targetPoint);
  expect(state().snapshot?.players[0].jinnangHand).toEqual(hand);
  expect(el.querySelector('[aria-label="攻城预估"]')).toBeNull();
  expect(document.activeElement === fireWallCards()[1]).toBe(true);
});

it("汉中选卧龙岗作火源可波及吴郡，直接点吴郡提示越界，确认仍从卧龙岗起火", async () => {
  clock = installControlledClock();
  const { el, engine, snap } = startGame((e) => {
    armPhase(e, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
    placePlayer(e, 0, 11); // 汉中
    grantProperty(e, 1, "prop-wujun", 1);
    giveJinnang(e, 0, ["火烧连营"]);
    giveJinnang(e, 1, []);
  });
  click(q(el, TESTIDS.jinnangToggle)!);
  click(q(el, TESTIDS.jinnangCard("火烧连营"))!);
  click(q(el, TESTIDS.actionbarPlay)!);
  const status = q(el, TESTIDS.selectedJinnangText)!.getAttribute("aria-describedby")!;
  click(el.querySelector(TESTIDS.cityTarget(13))!);
  expect(attackPreviews(el)).toEqual([15]);
  click(el.querySelector(TESTIDS.city(15))!);
  await clock.advance(700);
  expect(document.getElementById(status)!.textContent).toMatch(/吴郡距你 4 格，超出射程.*合肥/);
  act(() => document.dispatchEvent(new Event("visibilitychange")));
  expect(document.getElementById(status)!.textContent).not.toMatch(/超出射程|不在本次影响范围/);
  click(el.querySelector(TESTIDS.city(15))!);
  expect(el.querySelector(TESTIDS.cityTargetPicked(13))).not.toBeNull();
  expect(snap().players[0].jinnangHand).toEqual(["火烧连营"]);
  expect(
    engine.findOwner("prop-wujun")!.properties.find((p) => p.propertyId === "prop-wujun"),
  ).toMatchObject({ defense: 40, burning: null });
  click(q(el, TESTIDS.actionbarTarget)!);
  expect(engine.gameEvents.find((event) => event.kind === "jinnangAnnounced")).toMatchObject({
    fireWall: { sourceTileIndex: 13 },
    targetTiles: [15],
  });
  await clock.settle();
});

it("火烧连营只给实际受击城显数，免伤目标仍能确认，无受击时也保留指定城", async () => {
  let route: TileDef[];
  const { el, engine } = startGame((e) => {
    route = unownedRoute(
      e,
      5,
      ([first]) => first.index === e.board.next(e.players[1].capitalIndex),
    );
    placePlayer(e, 0, route[2].index);
    grantProperty(e, 0, route[3].propertyId, 1);
    grantProperty(e, 1, route[4].propertyId, 1);
    setDefense(e, 1, e.board.at(e.players[1].capitalIndex).propertyId, 0);
    armHeldSkill(e, 1, "chubianbujing");
    setCash(e, 1, e.targetNetWorth - 1);
    giveJinnang(e, 0, ["火烧连营"]);
    armPhase(e, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
  });
  const [empty, , source, own, enemy] = route!;
  const pick = (index: number) => click(el.querySelector(TESTIDS.cityTarget(index))!);
  const preview = () => {
    const id = q(el, TESTIDS.selectedJinnangText)!.getAttribute("aria-describedby")!;
    return document.getElementById(id)!;
  };
  click(q(el, TESTIDS.jinnangToggle)!);
  click(q(el, TESTIDS.jinnangCard("火烧连营"))!);
  expect(attackPreviews(el)).toEqual([]);
  const handSummary = preview().textContent;
  click(q(el, TESTIDS.actionbarPlay)!);
  expect(attackPreviews(el)).toEqual([]);
  const sources = el.querySelectorAll(TESTIDS.cityTargetAny);
  expect(sources).toHaveLength(7);
  expect(handSummary).toContain(`可选 ${sources.length} 城`);
  pick(source.index);
  expect(attackPreviews(el)).toEqual([own.index, enemy.index].sort((a, b) => a - b));
  expect(preview().textContent).toContain(`${source.name}起 · 2 城受击，含己城${own.name}`);
  expect(el.querySelector(TESTIDS.city(own.index))!.getAttribute("data-city-fire")).toBe("own");
  const immune = engine.players[1].capitalIndex;
  pick(immune);
  expect(attackPreviews(el)).not.toContain(immune);
  // 都城免伤，指向该城仍触发公开的处变不惊。
  expect(preview().textContent).toContain(`${engine.players[1].guohao}可能达标`);
  expect(el.querySelector(TESTIDS.cityTargetPicked(immune))).not.toBeNull();
  expect(q(el, TESTIDS.actionbarTarget)!.hasAttribute("disabled")).toBe(false);
  pick(empty.index);
  expect(attackPreviews(el)).toEqual([]);
  expect(preview().textContent).toBe(`${empty.name}起 · 无城受击`);
  click(q(el, TESTIDS.actionbarTarget)!);
  expect(engine.gameEvents.find((event) => event.kind === "jinnangAnnounced")).toMatchObject({
    fireWall: { sourceTileIndex: empty.index, ownerSeats: [] },
    targetTiles: [],
  });
  expect(engine.players[0].jinnangHand).toEqual([]);
  await settle();
});

it.each([
  { reply: "识破", counter: true, defense: 40, burning: null, discard: ["布防", "识破诡计"] },
  { reply: "放行", counter: false, defense: 37, burning: { sourceSeat: 0 }, discard: ["布防"] },
])(
  "布防当火烧连营，空城计只能保住首城，误伤己城无赏，城主应答（$reply）后按整张结算",
  async ({ counter, defense, burning, discard }) => {
    let route: TileDef[];
    const { el, engine, snap, writeEngine } = startGame((e) => {
      armPhase(e, { round: 13, activeIndex: 0, turnPhase: "AwaitingJinnang" });
      armStratagem(e, "火烧连营");
      route = unownedRoute(e, 3);
      placePlayer(e, 0, e.board.at(route[0].index - 3).index);
      grantProperty(e, 0, route[1].propertyId, 1);
      for (const tile of [route[0], route[2]]) {
        grantProperty(e, 1, tile.propertyId, 2);
        setDefense(e, 1, tile.propertyId, 3);
      }
      armHeldSkill(e, 1, "kongchengji");
      setBot(e, 1, false);
      giveJinnang(e, 0, ["布防"]);
      giveJinnang(e, 1, ["识破诡计"]);
    });
    const [source, own, enemy] = route!;
    const read = (tile: TileDef) =>
      el.querySelector(TESTIDS.city(tile.index))!.getAttribute("aria-description");
    const cash = snap().players[0].cash;
    click(q(el, TESTIDS.jinnangToggle)!);
    click(q(el, TESTIDS.jinnangCard("布防"))!);
    click(q(el, TESTIDS.stratagemToggle)!);
    click(q(el, TESTIDS.actionbarPlay)!);
    expect(el.querySelector(TESTIDS.cityTarget(own.index))).toBeNull();
    const before = engine.snapshot();
    click(el.querySelector(TESTIDS.cityTarget(source.index))!);
    expect(engine.snapshot()).toEqual(before);
    expect(read(source)).toContain(
      "若本击生效，扣防 2 点，余防 1 点，本席即时奖励 10 两，空城计保城",
    );
    expect(read(own)).toContain("若本击生效，扣防 3 点，余防 37 点，本席即时奖励 0 两");
    expect(read(enemy)).toContain("若本击生效，扣防 3 点，余防 40 点，本席即时奖励 15 两");
    expect(read(enemy)).toContain(`降至 1 级，仍归${engine.players[1].guohao}`);
    const summary = q(el, TESTIDS.selectedJinnangText)!.getAttribute("aria-describedby")!;
    expect(document.getElementById(summary)!.textContent).toContain(
      `${source.name}起 · 3 城受击，含己城${own.name}`,
    );
    expect(attackPreviews(el)).toEqual(route!.map(({ index }) => index).sort((a, b) => a - b));
    expect(snap().players[0].jinnangHand).toEqual(["布防"]);
    click(q(el, TESTIDS.actionbarTarget)!);
    for (const tile of route!) expect(read(tile)).not.toContain("若本击生效");
    expect(snap().players[0].cash).toBe(cash);
    expect(snap().pendingReaction?.view).toMatchObject({
      cardId: "火烧连营",
      targets: {
        ids: [source.index, own.index, enemy.index],
        fireWall: { sourceTileIndex: source.index, ownTiles: [own.index] },
      },
    });
    writeEngine((e) => e.respondReaction(1, counter, counter ? "识破诡计" : undefined));
    await settle();
    const held = (seat: number, tile: TileDef) =>
      snap().players[seat].properties.find((h) => h.propertyId === tile.propertyId);
    expect(held(0, own)).toMatchObject({ defense, burning });
    expect(held(1, source)).toMatchObject({ defense: counter ? 3 : 1, burning });
    expect(held(1, enemy)).toMatchObject({
      level: counter ? 2 : 1,
      defense: counter ? 3 : 40,
      burning: null,
    });
    expect(snap().players[0].cash).toBe(cash + (counter ? 0 : 25));
    for (const tile of route!) expect(read(tile)).not.toContain("若本击生效");
    expect(engine.attackJinnangPlayed).toBe(1);
    expect(snap().jinnangDiscard).toEqual([...discard]);
    expect(snap().trend?.stratagem?.usedSeats).toEqual([0]);
  },
);

it("连营误伤不计入伤害榜，空榜己城回到无主，有人领先则转交，空榜敌城由本席接手", async () => {
  let route: TileDef[];
  const { el, engine } = startGame((e) => {
    route = unownedRoute(e, 3);
    placePlayer(e, 0, route[0].index);
    for (const [index, tile] of route.entries()) {
      const seat = index === 2 ? 1 : 0;
      grantProperty(e, seat, tile.propertyId, 1);
      setDefense(e, seat, tile.propertyId, 3);
    }
    applyCityDamage(e, e.players[0], route[1].propertyId, 1, e.players[2]);
    armPhase(e, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
    giveJinnang(e, 0, ["火烧连营"]);
    giveJinnang(e, 1, []);
  });
  const [empty, rival, enemy] = route!;
  const read = (tile: TileDef) =>
    el.querySelector(TESTIDS.city(tile.index))!.getAttribute("aria-description");
  click(q(el, TESTIDS.jinnangToggle)!);
  click(q(el, TESTIDS.jinnangCard("火烧连营"))!);
  click(q(el, TESTIDS.actionbarPlay)!);
  click(el.querySelector(TESTIDS.cityTarget(empty.index))!);
  expect(read(empty)).toContain("误伤不计榜，回到无主");
  expect(read(rival)).toContain(`误伤不计榜，${engine.players[2].guohao} 1 点接城`);
  expect(read(enemy)).toContain(`${engine.players[0].guohao} 3 点接城`);
  expect(el.querySelector('[aria-label="攻城预估"]')!.textContent).toContain(
    `${enemy.name} · 暂无伤害`,
  );
  click(q(el, TESTIDS.actionbarTarget)!);
  await settle();
  expect(engine.findOwner(empty.propertyId)).toBeNull();
  expect(engine.findOwner(rival.propertyId)).toBe(engine.players[2]);
  expect(engine.findOwner(enemy.propertyId)).toBe(engine.players[0]);
});

it("本席尚未接手出牌时，文和乱武补牌在城况揭晓前不进入手牌架", async () => {
  clock = installControlledClock({ monotonic: true });
  const { el, controller, engine } = startGame((g) => {
    armPhase(g, { activeIndex: 0, turnNumber: 29, round: 8, turnPhase: "AwaitingJinnang" });
    armFirstTrend(g, "文和乱武");
    giveJinnang(g, 0, ["投石", "急行令"]);
    giveJinnang(g, 1, []);
    setJinnangPiles(g, ["增援", "布防"], []);
  });
  const stone = { type: "useJinnang", cardId: "投石" } as const;
  await act(async () =>
    controller.play(stone, { ...stone, targets: [engine.players[1].capitalIndex] }),
  );
  const status = () => q(el, TESTIDS.worldTrend)!.getAttribute("aria-label")!;
  expect(status()).toContain("无人被追击");
  expect(q(el, TESTIDS.jinnangToggle)!.textContent).toBe("锦囊1");
  expect(q(el, TESTIDS.jinnangCard("布防"))).toBeNull();
  await act(async () => changeMotion("reduce"));
  expect(status()).toContain("首攻得 2 张");
  expect(q(el, TESTIDS.jinnangToggle)!.textContent).toBe("锦囊3");
  expect(q(el, TESTIDS.jinnangCard("布防"))).not.toBeNull();
});

function expansionCities(g: GameEngine) {
  const route = unownedRoute(g, 3);
  armPhase(g, { activeIndex: 0, turnNumber: 29, round: 8, turnPhase: "AwaitingJinnang" });
  for (const city of route.slice(1)) {
    grantProperty(g, 1, city.propertyId, 1);
    setDefense(g, 1, city.propertyId, 1);
  }
  armFirstTrend(g, "开疆拓土");
  return route;
}

it("连营两城同归一席，整组归账前第二城不提前报出本场已领", async () => {
  clock = installControlledClock({ monotonic: true });
  let route: TileDef[];
  const { el, controller } = startGame((g) => {
    route = expansionCities(g);
    placePlayer(g, 0, g.board.at(route[0].index + 3).index);
    giveJinnang(g, 0, ["火烧连营", "急行令"]);
    giveJinnang(g, 1, []);
  });
  const [source, first, second] = route!;
  const play = { type: "useJinnang", cardId: "火烧连营" } as const;
  await act(async () => controller.play(play, { ...play, targets: [source.index] }));
  const status = () => q(el, TESTIDS.worldTrend)!.getAttribute("aria-label")!;
  await clock.advance(CITY_STRIKE.source(false));
  await clock.advance(CITY_STRIKE.card(false));
  await clock.advance(CITY_STRIKE.line(false));
  for (const city of [first, second]) {
    await clock.advance(CITY_STRIKE.breachMs / 2);
    await clock.advance(CITY_STRIKE.vacateMs);
    expect(status()).not.toContain(`取得${city.name}`);
    expect(status()).not.toContain("已领");
    await clock.advance(CITY_STRIKE.takeoverMs);
  }
  expect(status()).toContain(`魏取得${first.name}，本席已领`);
  expect(status()).toContain(`魏取得${second.name}，本场已领`);
});

it("开疆拓土再接新城和夺回开场城，归座按这次接城人说明未领奖原因", () => {
  const stone = { type: "useJinnang", cardId: "投石" } as const;
  const take = (game: GameEngine, tile: TileDef) => {
    expect(game.submitCommand(stone)).toBeUndefined();
    expect(game.submitCommand({ ...stone, targets: [tile.index] })).toBeUndefined();
  };
  let cities: TileDef[];
  const { el, engine, writeEngine, controller } = startGame((g) => {
    cities = expansionCities(g).slice(1);
    giveJinnang(g, 0, ["投石", "投石", "布防"]);
    giveJinnang(g, 1, ["投石", "布防"]);
    take(g, cities[0]);
  });
  const [first, second] = cities!;
  const status = () => q(el, TESTIDS.worldTrend)!.getAttribute("aria-label")!;
  expect(status()).toContain(`魏取得${first.name}，本席已领`);
  writeEngine((g) => take(g, second));
  expect(status()).toContain(`魏取得${second.name}，本场已领`);
  writeEngine((g) => {
    armPhase(g, { activeIndex: 1, turnNumber: 30, turnPhase: "AwaitingJinnang" });
    setDefense(g, 0, first.propertyId, 1);
    take(g, first);
  });
  act(() => controller.resync(undefined, true));
  expect(status()).toContain(`${engine.players[1].guohao}取得${first.name}，开场已持有`);
  expect(q(el, TESTIDS.worldTrend)!.textContent).not.toContain("+500");
});

it("把火烧连营当作布防时只能选己城，城下预览与结算都给盾", async () => {
  const { el, engine, snap } = startGame((e) => {
    armPhase(e, { round: 13, activeIndex: 0, turnPhase: "AwaitingJinnang" });
    armStratagem(e, "布防");
    giveJinnang(e, 0, ["火烧连营"]);
  });
  const own = engine.players[0].capitalIndex;
  click(q(el, TESTIDS.jinnangToggle)!);
  click(q(el, TESTIDS.jinnangCard("火烧连营"))!);
  click(q(el, TESTIDS.stratagemToggle)!);
  click(q(el, TESTIDS.actionbarPlay)!);
  expect(el.querySelector(TESTIDS.cityTarget(engine.players[1].capitalIndex))).toBeNull();
  click(el.querySelector(TESTIDS.cityTarget(own))!);
  expect(el.querySelector(TESTIDS.city(own))!.getAttribute("aria-description")).toContain("0→6");
  click(q(el, TESTIDS.actionbarTarget)!);
  await settle();
  expect(snap().players[0].properties).toContainEqual(
    expect.objectContaining({
      propertyId: engine.board.at(own).propertyId,
      shield: [{ points: 6, expiresRound: 16 }],
    }),
  );
  expect(snap().jinnangDiscard).toEqual(["火烧连营"]);
  expect(snap().trend?.stratagem?.usedSeats).toEqual([0]);
});

it("安卓把右侧净化当冲车，确认前可核对原牌和城池，系统返回保留牌与机会", async () => {
  using back = androidBack();
  const hand = ["净化", "急行令", "净化"];
  const { el, engine, snap } = startGame((e) => {
    armPhase(e, { round: 13, activeIndex: 0, turnPhase: "AwaitingJinnang" });
    armStratagem(e, "冲车");
    giveJinnang(e, 0, hand);
    giveJinnang(e, 1, []);
    placePlayer(e, 0, e.players[1].capitalIndex);
  });
  const tile = engine.players[1].capitalIndex;
  const choose = () => {
    const [left, right] = el.querySelectorAll(`[data-testid="${TESTIDS.jinnangCard("净化")}"]`);
    click(right);
    expect(q(el, TESTIDS.actionbarPlay)?.hasAttribute("disabled")).toBe(true);
    const toggle = q(el, TESTIDS.stratagemToggle);
    expect(toggle).not.toBeNull();
    click(toggle!);
    expect(right.getAttribute("aria-description")).toContain("已当作冲车");
    expect(left.getAttribute("aria-description")).toContain("可当作冲车");
    expect(attackPreviews(el)).toContain(tile);
    expect(q(el, TESTIDS.selectedJinnangText)?.getAttribute("aria-label")).toBe("冲车牌文");
    click(q(el, TESTIDS.actionbarPlay)!);
    click(el.querySelector(TESTIDS.cityTarget(tile))!);
    expect(q(el, TESTIDS.jinnangTargetCard)?.getAttribute("data-hand-index")).toBe("2");
    expect(q(el, TESTIDS.jinnangTargetCard)?.getAttribute("aria-label")).toBe("净化当作冲车");
    expect(q(el, TESTIDS.worldTrend)?.getAttribute("aria-label")).toContain("净化当作冲车");
    expect(el.querySelector('[aria-label="目标城池"]')?.textContent).toContain(
      engine.board.at(tile).name,
    );
  };
  click(q(el, TESTIDS.jinnangToggle)!);
  click(q(el, TESTIDS.jinnangCard("急行令"))!);
  click(q(el, TESTIDS.stratagemToggle)!);
  expect(q(el, TESTIDS.actionbarPlay)?.textContent).toBe("选择目标");
  click(q(el, TESTIDS.stratagemToggle)!);
  expect(q(el, TESTIDS.actionbarPlay)?.textContent).toBe("出牌");
  choose();
  back.press();
  await settle();
  expect(snap().players[0].jinnangHand).toEqual(hand);
  expect(snap().trend?.stratagem?.usedSeats).toEqual([]);
  choose();
  click(q(el, TESTIDS.actionbarTarget)!);
  await settle();
  expect(snap().players[0].jinnangHand).toEqual(["净化", "急行令"]);
  expect(snap().jinnangDiscard).toEqual(["净化"]);
  expect(snap().trend?.stratagem?.usedSeats).toEqual([0]);
  expect(q(el, TESTIDS.worldTrend)?.getAttribute("aria-label")).toContain("已用");
});

it("选好投石目标后查猛攻排名，安卓返回保留目标，确认出牌只计一次实扣", async () => {
  using back = androidBack();
  const { el, engine, snap } = startGame((e) => {
    const last = (e.roundAnchor + e.players.length - 1) % e.players.length;
    armPhase(e, { round: 6, activeIndex: last, turnPhase: "AwaitingDecision" });
    armFirstTrend(e, "猛攻时刻");
    setJinnangPiles(e, Array(32).fill("投石"), []);
    e.submitCommand({ type: "endDecision" });
    answerRoundSkillDraft(e);
    for (let seat = 0; seat < e.players.length; seat++) {
      armPhase(e, { turnPhase: "AwaitingDecision" });
      e.submitCommand({ type: "endDecision" });
    }
    armPhase(e, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
    for (let seat = 0; seat < e.players.length; seat++)
      giveJinnang(e, seat, seat === 0 ? ["投石"] : []);
  });
  const tile = engine.players[1].capitalIndex;
  click(q(el, TESTIDS.jinnangToggle)!);
  click(q(el, TESTIDS.jinnangCard("投石"))!);
  click(q(el, TESTIDS.actionbarPlay)!);
  click(el.querySelector(TESTIDS.cityTarget(tile))!);
  click(q(el, TESTIDS.worldTrend)!);
  await settle();
  expect(modalQ(TESTIDS.trendStandings)).not.toBeNull();
  back.press();
  await settle();
  expect(modalQ(TESTIDS.trendStandings)).toBeNull();
  expect(el.querySelector(TESTIDS.cityTargetPicked(tile))).not.toBeNull();
  expect(snap().players[0].jinnangHand).toEqual(["投石"]);
  click(q(el, TESTIDS.actionbarTarget)!);
  await settle();
  expect(snap().players[0].jinnangHand).toEqual([]);
  expect(snap().trendContest?.scores).toEqual([3, 0, 0, 0]);
});

it("东风中磨枪后火烧连营跨页，安卓返回先还原目标再回牌架，火攻另算本次伤害", () => {
  using back = androidBack();
  const city = tileIndexOfProperty(MAP.board, "prop-xianyang");
  const { el, engine, snap } = startGame((e) => {
    for (let seat = 0; seat < e.players.length; seat++) {
      giveJinnang(e, seat, seat === 0 ? ["临阵磨枪", "临阵磨枪", "火烧连营"] : []);
    }
    armPhase(e, { round: 8, activeIndex: 0, turnPhase: "AwaitingJinnang" });
    armFirstTrend(e, "东风已至");
    e.gainSkill(0, "huogong");
    placePlayer(e, 0, city);
    grantProperty(e, 1, "prop-xianyang", 2);
    for (let i = 0; i < 2; i++)
      expect(
        e.submitCommand({ type: "useJinnang", cardId: "临阵磨枪", handIndex: 0 }),
      ).toBeUndefined();
  });
  const confirm = () => q(el, TESTIDS.actionbarTarget)!;
  const viewport = el.querySelector<HTMLElement>("[data-peek-scroll]")!;
  click(q(el, TESTIDS.jinnangToggle)!);
  click(q(el, TESTIDS.jinnangCard("火烧连营"))!);
  const cardText = q(el, TESTIDS.selectedJinnangText)!;
  const rack = q(el, TESTIDS.jinnangRack)!;
  viewport.scrollTop = 72;
  click(q(el, TESTIDS.actionbarPlay)!);
  expect(q(el, TESTIDS.jinnangRack) === rack).toBe(true);
  expect(rack.querySelector("button")).toBeNull();
  expect(q(el, TESTIDS.selectedJinnangText) === cardText).toBe(true);
  const unowned = engine.board.tiles.find(
    (tile) => tile.propertyId != null && engine.findOwner(tile.propertyId) == null,
  )!;
  click(el.querySelector(TESTIDS.cityTarget(unowned.index))!);
  expect(q(el, TESTIDS.selectedJinnangText) === cardText).toBe(true);
  const described = cardText.getAttribute("aria-describedby")!;
  expect(document.getElementById(described)!.textContent).toContain(unowned.name);
  const ownedSource = snap().players[0].capitalIndex;
  const source = el.querySelector(TESTIDS.cityTarget(ownedSource))!;
  const defenseBefore = snap().players[0].properties.map(({ defense }) => defense);
  click(source);
  const wind = () => q(el, TESTIDS.worldTrend)?.getAttribute("aria-label");
  expect(wind()).toContain("东风已至");
  expect(wind()).toContain("己城");
  expect(
    document.getElementById(described)!.querySelector('[role="math"]')!.getAttribute("aria-label"),
  ).toContain("每城伤害上限，基础 3，临阵磨枪加 2，东风已至加 1，合计 6 点");
  expect(source.getAttribute("data-city-fire")).toBe("own");
  expect(source.getAttribute("aria-description")).toMatch(
    /扣防 6 点.*实际加伤 2 点.*东风已至加伤 1 点/,
  );
  expect(source.hasAttribute("data-city-fire-source")).toBe(true);
  expect(
    el.querySelector(TESTIDS.city(MAP.board.next(ownedSource)))?.hasAttribute("data-city-fire"),
  ).toBe(true);
  expect(snap().players[0].properties.map(({ defense }) => defense)).toEqual(defenseBefore);
  click(source);
  expect(source.hasAttribute("data-city-fire")).toBe(false);
  expect(document.getElementById(described)!.textContent).not.toContain("含己城");
  expect(confirm().hasAttribute("disabled")).toBe(true);
  click(el.querySelector(TESTIDS.cityTarget(city))!);
  expect(viewport.scrollTop).toBe(72);
  const read = () => el.querySelector(TESTIDS.city(city))!.getAttribute("aria-description");
  expect(read()).toContain("扣防 6 点，余防 24 点，本席即时奖励 30 两");
  expect(q(el, TESTIDS.selectedJinnangText) === cardText).toBe(true);
  expect(el.querySelector(TESTIDS.cityTargetPicked(city))).not.toBeNull();
  expect(confirm().hasAttribute("disabled")).toBe(false);
  viewport.scrollTop = 31;
  click(q(el, TESTIDS.pileSkills)!);
  expect(el.querySelector(TESTIDS.cityTargetPicked(city))).toBeNull();
  expect(read()).not.toContain("若本击生效");
  click(q(el, TESTIDS.pileTreasures)!);
  expect(q(el, TESTIDS.actionbarPass)).toBeNull();
  expect(q(el, TESTIDS.actionbarTarget)).toBeNull();
  back.press();
  expect(q(el, TESTIDS.jinnangToggle)?.getAttribute("aria-selected")).toBe("true");
  expect(q(el, TESTIDS.jinnangRack)!.querySelector("button")).toBeNull();
  expect(viewport.scrollTop).toBe(31);
  expect(el.querySelector(TESTIDS.cityTargetPicked(city))).not.toBeNull();
  expect(read()).toContain("扣防 6 点，余防 24 点，本席即时奖励 30 两");
  expect(confirm().hasAttribute("disabled")).toBe(false);
  back.press();
  expect(q(el, TESTIDS.jinnangRack)).not.toBeNull();
  expect(viewport.scrollTop).toBe(72);
  expect(snap().players[0].jinnangHand).toEqual(["火烧连营"]);
  click(q(el, TESTIDS.pileSkills)!);
  const skill = () => q(el, TESTIDS.skillCard("huogong"))!;
  expect(skill()).not.toBeNull();
  expect(q(el, TESTIDS.jinnangRack)).toBeNull();
  viewport.scrollTop = 29;
  click(skill());
  // 只有当前格的咸阳在射程内，相距五格的辽东不可选。
  const candidates = [city];
  expect(attackPreviews(el)).toEqual(candidates);
  expect(engine.pendingSkill).toBeNull();
  expect(el.querySelector('[aria-label="可攻击城池"]')!.textContent).toContain(
    engine.players[1].guohao + engine.board.at(city).name,
  );
  click(q(el, TESTIDS.pileTreasures)!);
  expect(attackPreviews(el)).toEqual([]);
  click(q(el, TESTIDS.actionbarReturn)!);
  const reading = q(viewport, TESTIDS.skillReading)!;
  expect(reading.textContent).toContain(skillById("huogong").desc);
  expect(reading.textContent).toContain("10＋2＋1＝13");
  expect(q(el, TESTIDS.actionbarPlay)!.textContent).toBe("选择目标");
  click(q(el, TESTIDS.actionbarPlay)!);
  expect(q(viewport, TESTIDS.skillReading)).toBe(reading);
  expect(attackPreviews(el)).toEqual(candidates);
  expect(el.querySelector(TESTIDS.cityTarget(ownedSource))).toBeNull();
  click(el.querySelector(TESTIDS.cityTarget(city))!);
  expect(el.querySelector('[aria-label="目标城池"]')!.textContent).toBe(
    engine.players[1].guohao + engine.board.at(city).name,
  );
  expect(confirm().textContent).toBe("发动");
  expect(reading.querySelector('[aria-label="攻城预估"]')?.textContent).toMatch(
    /未破防.*扣防 13 点.*即时奖励 · 魏 \+65 两/,
  );
  expect(wind()).toContain("生效中");
  click(el.querySelector(TESTIDS.city(engine.players[2].capitalIndex))!); // 咸阳向后绕过首格，距柴桑八格
  expect(reading.textContent).toContain("柴桑距你 8 格，超出射程 5 格。仍可攻咸阳");
  expect(reading.textContent).toContain("10＋2＋1＝13");
  expect(read()).toContain("扣防 13 点，余防 17 点，本席即时奖励 65 两");
  expect(read()).toMatch(/临阵磨枪.*实际加伤 2 点.*东风已至加伤 1 点/);
  click(q(el, TESTIDS.actionbarCancel)!);
  expect(attackPreviews(el)).toEqual([]);
  expect(viewport.scrollTop).toBe(29);
  expect(document.activeElement).toBe(skill());
  expect(engine.players[0].heldSkills[0].lastFiredRound).toBeNull();
  click(skill());
  click(q(el, TESTIDS.actionbarPlay)!);
  click(el.querySelector(TESTIDS.cityTarget(city))!);
  click(confirm());
  expect(engine.gameEvents).toContainEqual(
    expect.objectContaining({
      kind: "skillActivated",
      skillId: "huogong",
      targetTileIndex: city,
    }),
  );
  expect(skill().getAttribute("aria-label")).toContain("冷却剩 5 轮");
  expect(snap().players[1].properties.find((p) => p.propertyId === "prop-xianyang")?.defense).toBe(
    17,
  );
  expect(snap().players[0].jinnangHand).toEqual(["火烧连营"]);
});

it("技能卡画心绘制失败时保留牌内提示并报告资源路径", async () => {
  const context = HTMLCanvasElement.prototype.getContext;
  const art = skillCardArt("huogong");
  using _error = spyOn(console, "error").mockImplementation(() => {});
  using _canvas = spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (
    this: HTMLCanvasElement,
    type: string,
  ) {
    if (this.getAttribute("aria-label") === art.alt) return null;
    return context.call(this, type);
  } as typeof context);
  const { el } = startGame((e) => {
    e.gainSkill(0, "huogong");
    armPhase(e, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
  });
  click(q(el, TESTIDS.pileSkills)!);
  const card = q(el, TESTIDS.skillCard("huogong"))!;
  await settle();
  expect(q(el, TESTIDS.hint)?.textContent).toBe(
    "技能「火攻」画心加载失败（/assets/skills/huogong.webp）",
  );
  act(() => useGameStore.getState().pushHint(null));
  expect(card.querySelector('[role="alert"]')?.textContent).toBe("画心加载失败");
});

/** 异步更新:弹层壳底件挂载拍有 RO 测量态更新,回调在 act 外落会刷
 *  act 警告噪声——让一拍宏任务并包进 act(断言面不依赖该拍,纯噪声治理)。 */
async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}

it("长按另一张候选技能牌保留草选，关闭后恢复滚动和焦点", async () => {
  const [{ SkillCandidateCards }, { ScrollArea }] = await Promise.all([
    import("@app/screens/game/scroll/SkillCandidateCards"),
    import("@app/components/ui/scroll-area"),
  ]);
  const selected = skillById("suifeng");
  const marked = skillById("zhijin");
  const selections: string[] = [];
  function Draft() {
    const [selectedSkillId, select] = useState(selected.id);
    return (
      <ScrollArea>
        <SkillCandidateCards
          cards={[{ skill: selected }, { skill: marked }]}
          selectedSkillId={selectedSkillId}
          interactive
          onSelect={(skillId) => {
            selections.push(skillId);
            select(skillId);
          }}
        />
      </ScrollArea>
    );
  }

  clock = installControlledClock();
  const el = screen.mount(<Draft />);
  const viewport = el.querySelector<HTMLElement>('[data-slot="scroll-area-viewport"]')!;
  const card = q(el, TESTIDS.skillCard(marked.id))!;
  viewport.scrollTop = 32;
  const pointer: PointerEventInit = {
    bubbles: true,
    pointerType: "touch",
    pointerId: 1,
    isPrimary: true,
  };
  act(() => card.dispatchEvent(new PointerEvent("pointerdown", pointer)));
  await clock.advance(500);
  const reading = modalQ(TESTIDS.skillReading)!;
  expect(reading.getAttribute("aria-label")).toBe(marked.name);
  expect(reading.textContent).toContain(marked.desc);
  act(() => {
    card.dispatchEvent(new PointerEvent("pointerup", pointer));
    card.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
  });
  expect(selections).toEqual([]);
  expect(q(el, TESTIDS.skillCard(selected.id))?.getAttribute("aria-pressed")).toBe("true");

  viewport.scrollTop = 0;
  click(reading.querySelector('[aria-label="关闭"]')!);
  await clock.settle();
  expect(modalQ(TESTIDS.skillReading)).toBeNull();
  expect(viewport.scrollTop).toBe(32);
  expect(document.activeElement).toBe(card);
});

/** 本座收到的转移批 → 表现事件 → 真编排器 → 真 sink → fxStore。
 *  军情密探的牌面随事件批交付，座位摘要会裁去牌面。 */
async function presentCommandFx(engine: GameEngine): Promise<void> {
  const { viewSeat } = useGameStore.getState();
  const presentation = extractBatchEvents(
    engine,
    redactEvents(engine.gameEvents, viewSeat),
    undefined,
    viewSeat,
  );
  await act(async () => {
    await present(presentation, createEngineSink());
  });
}

beforeAll(async () => {
  ensureGameDom();
  // 根相对资源需要有效基址。happy-dom 仍关闭图片下载。
  (window as unknown as HappyDomWindow).happyDOM.setURL("https://dafung.test");
  // 安装 document 后再加载 Base UI 消费链、controller 图
  // 与 fx 表现链。
  const screenMod = await import("@app/screens/game/GameScreen");
  const ctrlMod = await import("@app/controllers/controller");
  const extractMod = await import("@app/fx/event-extract");
  const orchMod = await import("@app/fx/orchestrator");
  const sinksMod = await import("@app/fx/sinks");
  GameScreen = screenMod.GameScreen;
  ({ OnlineController } = await import("@app/controllers/online"));
  extractBatchEvents = extractMod.extractBatchEvents;
  present = orchMod.present;
  createEngineSink = sinksMod.createEngineSink;
  // 接线测试通过进程内引擎执行命令，再同步本席视图。
  const Base = ctrlMod.GameController;
  class WiringControllerImpl extends Base {
    private readonly socket = new BoundarySocket();
    private decisionNumber = 0;
    constructor(
      private readonly e: GameEngine,
      private readonly deferCommands: boolean,
    ) {
      super(e);
    }
    private viewer = 0;
    protected override get mySeat(): number {
      return this.viewer;
    }
    viewFrom(seat: number): void {
      this.viewer = seat;
      this.resync();
    }

    protected override submitCommand(cmd: PlayerCommand, point: string): void {
      if (this.deferCommands) this.sendSeatCommand(cmd, point, "TEST", this.socket);
      else this.applyCommand(cmd);
    }
    private applyCommand(cmd: PlayerCommand): void {
      if (cmd.type === "pickCapital" || cmd.type === "setAutoPilot")
        throw new Error(`接线场景不接受 ${cmd.type}`);
      this.e.submitCommand(cmd); // 引擎统一命令口:校验全在,违例当场抛(零兜底)
      this.resync(); // 权威应答开启新窗时，截止时刻随当前窗同步。
    }
    completeCommand(rejection?: string): void {
      const { submission, requestId } = this.socket.sent.shift()!;
      const receipt = {
        type: "submissionResult",
        submissionId: submission.submissionId,
        requestId,
      } as const;
      this.acceptSubmissionResult(
        rejection === undefined
          ? { ...receipt, outcome: "accepted" }
          : { ...receipt, outcome: "rejected", reason: rejection, reasonCode: "invalidCandidate" },
        performance.now(),
      );
      if (rejection === undefined) this.applyCommand(submission.cmd);
    }
    play(...commands: GameCommand[]): void {
      const events = commands.flatMap((command) => {
        expect(this.e.submitCommand(command)).toBeUndefined();
        return [...this.e.gameEvents];
      });
      this.receiveSeatEvents(
        { ...seatEventBatch(this.e, this.mySeat, events), ...reactionFrame(this.e, this.mySeat) },
        performance.now(),
      );
    }
    // 测试侧重灌口(protected sync 的公开面;直写引擎后调)。
    resync(remainingMs?: number, reconnect = false): void {
      if (reconnect) this.fx.resetEventFace("reconnect");
      const ownsDecision = this.e.phase === "Playing" && this.e.decisionOwner === this.mySeat;
      const ownsJinnang = ownsDecision && this.e.turnPhase === "AwaitingJinnang";
      const summary = seatSummary(
        this.e,
        this.mySeat,
        ownsJinnang
          ? {
              decisionPoint: String(++this.decisionNumber),
              decisionOptions: { kind: "playJinnang" },
            }
          : reactionFrame(this.e, this.mySeat, remainingMs),
      );
      this.acceptSeatSummary(summary, performance.now(), reconnect);
      this.sync({ reconnect });
    }
  }
  newWiringController = (e, deferCommands) => new WiringControllerImpl(e, deferCommands);
});

beforeEach(screen.resetStores);

afterEach(async () => {
  localStorage.removeItem("dafung.warlordCategory");
  screen.cleanup();
  changeMotion("no-preference");
  clock?.restore();
  clock = null;
  if (online) {
    setServerBase(online.previousServer);
    await online.room.close();
    online = null;
  }
});

afterAll(async () => {
  // 排干 React 调度器余拍:release 后再触发会在无 window 环境抛
  // 「window is not defined」——window 还在时让完这一拍再拆 happy-dom。
  await new Promise((r) => setTimeout(r, 0));
  await releaseHappyDom();
});

describe("手牌架内容与临时显隐", () => {
  it("手牌架内发动寻宝，按原骰应答，改判后可立即打出下一张牌", async () => {
    clock = installControlledClock();
    const { el, engine } = startGame((e) => {
      armPhase(e, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
      giveJinnang(e, 0, ["寻宝", "略胜一筹", "急行令"]);
      filterTreasureDeckByLevel(e, 7);
      e.dice.setRngState(46);
    });
    const notice = () => q(el, TESTIDS.noticeBanner)!.textContent;
    const flying = () => modalQ(TESTIDS.treasureFlight(0)) !== null;
    const play = () => click(q(el, TESTIDS.actionbarPlay)!);
    click(q(el, TESTIDS.jinnangToggle)!);
    click(q(el, TESTIDS.jinnangCard("寻宝"))!);
    play();
    expect(notice()).toContain("传国玉玺");
    expect(notice()).toContain("原骰 6");
    expect(notice()).not.toContain("获得");
    expect(flying()).toBe(false);
    click(q(el, TESTIDS.reactionConfirm)!);
    await presentCommandFx(engine);
    await clock.advance(700);
    expect(notice()).toContain("原骰 6 点");
    expect(notice()).toContain("略胜一筹 +2 → 8 点");
    expect(notice()).toContain("获得");
    expect(flying()).toBe(true);
    expect(q(el, TESTIDS.jinnangToggle)?.getAttribute("aria-selected")).toBe("true");
    click(q(el, TESTIDS.jinnangCard("急行令"))!);
    expect(flying()).toBe(false);
    expect(notice()).toContain("原骰 6 点");
    expect(notice()).toContain("略胜一筹 +2 → 8 点");
    play();
    expect(engine.players[0].jinnangHand).toEqual([]);
    expect(notice()).not.toContain("传国玉玺");
    await clock.advance(FX.treasureExplorationMs);
    expect(flying()).toBe(false);
    expect(notice()).not.toContain("传国玉玺");
  });

  it("不可发动的技能可读牌，长按只查阅，切换资源页后仍可继续已选主动技", async () => {
    clock = installControlledClock();
    const { el, engine } = startGame((e) => {
      for (let seat = 0; seat < e.players.length; seat++) {
        giveJinnang(e, seat, seat === 0 ? ["横征暴敛"] : []);
      }
      e.gainSkill(0, "yingzi");
      e.gainSkill(0, "huogong");
      const tile = e.board.tiles.find(({ propertyId }) => propertyId && !e.findOwner(propertyId))!;
      grantProperty(e, 1, tile.propertyId!, 1);
      placePlayer(e, 0, tile.index);
      setCash(e, 0, 0);
      armPhase(e, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
    });
    const skillTab = q(el, TESTIDS.pileSkills)!;
    const reading = () => q(el, TESTIDS.skillReading);
    const selected = () => useGameStore.getState().seatView?.jinnang?.selectedOption;
    click(q(el, TESTIDS.jinnangToggle)!);
    click(q(el, TESTIDS.jinnangCard("横征暴敛"))!);
    click(skillTab);
    const viewport = el.querySelector<HTMLElement>(".match-panel-content")!;
    viewport.scrollTop = 32;
    const fire = q(el, TESTIDS.skillCard("huogong"))!;
    act(() =>
      fire.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          pointerType: "touch",
          pointerId: 1,
          isPrimary: true,
        }),
      ),
    );
    await clock.advance(500);
    const inspection = q(document, TESTIDS.skillReading);
    expect(inspection?.getAttribute("aria-label")).toBe("火攻");
    expect(inspection?.textContent).toContain(skillById("huogong").desc);
    act(() => fire.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 })));
    expect(selected()?.id).toBe("横征暴敛");
    expect(engine.pendingSkill).toBeNull();
    click(inspection!.querySelector('[aria-label="关闭"]')!);
    await clock.advance(0);
    expect(q(document, TESTIDS.skillReading)).toBeNull();
    expect(document.activeElement).toBe(fire);
    expect(viewport.scrollTop).toBe(32);

    const passive = q(el, TESTIDS.skillCard("yingzi"))!;
    expect(passive.getAttribute("aria-label")).toContain("八面威风");
    click(passive);
    expect(reading()!.getAttribute("aria-label")).toContain("八面威风");
    expect(reading()!.textContent).toContain(skillById("yingzi").desc);
    expect(passive.closest("[hidden]")).not.toBeNull();
    expect(q(el, TESTIDS.actionbarPlay)).toBeNull();
    expect(engine.pendingSkill).toBeNull();
    click(q(el, TESTIDS.skillReadingBack)!);
    expect(viewport.scrollTop).toBe(32);
    expect(document.activeElement).toBe(q(el, TESTIDS.skillCard("yingzi")));

    click(q(el, TESTIDS.skillCard("huogong"))!);
    expect(reading()!.getAttribute("aria-label")).toContain("火攻");
    click(q(el, TESTIDS.jinnangToggle)!);
    expect(q(el, TESTIDS.actionbarPlay)).toBeNull();
    click(skillTab);
    expect(reading()!.getAttribute("aria-label")).toContain("火攻");
    expect(q(el, TESTIDS.actionbarPlay)!.getAttribute("disabled")).toBeNull();
    expect(engine.pendingSkill).toBeNull();
  });

  it("播报页可结束出牌，已有草选时先回到对应锦囊继续", async () => {
    const { el, engine } = startWithBroadcast((e) => {
      for (let seat = 0; seat < e.players.length; seat++) giveJinnang(e, seat, []);
      giveJinnang(e, 0, ["横征暴敛"]);
      armPhase(e, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
    });
    const toggle = () => click(q(el, TESTIDS.jinnangToggle)!);
    const card = () => q(el, TESTIDS.jinnangCard("横征暴敛"))!;
    const expectCollapsed = () => {
      expect(q(el, TESTIDS.jinnangRack)).toBeNull();
      expect(q(el, TESTIDS.actionbarPlay)).toBeNull();
    };
    click(q(el, TESTIDS.pileBroadcast)!);
    expectCollapsed();
    expect(q(el, TESTIDS.actionbarPass)?.hasAttribute("disabled")).toBe(false);
    toggle();
    expect(q(el, TESTIDS.actionbarPass)).not.toBeNull();
    click(card());
    expect(card().getAttribute("aria-pressed")).toBe("true");
    click(q(el, TESTIDS.pileBroadcast)!);
    expectCollapsed();
    expect(q(el, TESTIDS.actionbarPass) === null).toBe(true);
    click(q(el, TESTIDS.actionbarReturn)!);
    expect(card().getAttribute("aria-pressed")).toBe("true");
    click(q(el, TESTIDS.actionbarPlay)!);
    expect(engine.players[0].jinnangHand).toEqual([]);
    await settle();
  });

  it("摸牌与回合交接保留技能页，应答结束后回到原页", async () => {
    const { el, engine, writeEngine } = startGame((e) => {
      e.gainSkill(0, "zhijin");
      for (let seat = 0; seat < e.players.length; seat++) giveJinnang(e, seat, []);
      armPhase(e, { activeIndex: 0, turnPhase: "Roll" });
    });
    const rack = () => q(el, TESTIDS.jinnangRack);
    expect(rack()?.textContent).toContain("暂无锦囊");
    writeEngine((e) => {
      expect(e.drawJinnang(0, 1)).toBe(1);
    });
    expect(rack()?.querySelector('[aria-label$="第 1 张"]')).not.toBeNull();
    writeEngine((e) => {
      giveJinnang(e, 0, ["横征暴敛"]);
      armBankrupt(e, 3);
      armPhase(e, { turnPhase: "AwaitingJinnang" });
    });
    click(q(el, TESTIDS.jinnangCard("横征暴敛"))!);
    expect(el.querySelector('aside[aria-label="对局操作"]')!.textContent).toContain(
      "对其余 2 位玩家各征至多 20 两",
    );
    click(q(document, TESTIDS.actionbarPlay)!);
    expect(engine.players[0].jinnangHand).toEqual([]);
    expect(rack()?.textContent).toContain("暂无锦囊");
    click(q(el, TESTIDS.pileSkills)!);
    writeEngine((e) => giveJinnang(e, 0, ["识破诡计"]));
    expect(rack() === null).toBe(true);
    writeEngine((e) => {
      e.endTurn();
      answerRoundSkillDraft(e);
    });
    writeEngine((e) => armPhase(e, { activeIndex: 0, turnPhase: "Roll" }));
    expect(rack()).toBeNull();
    writeEngine((e) => {
      giveJinnang(e, 0, ["识破诡计"]);
      giveJinnang(e, 1, ["横征暴敛"]);
      armPhase(e, { activeIndex: 1, turnPhase: "AwaitingJinnang" });
      e.submitCommand({ type: "useJinnang", cardId: "横征暴敛" });
    });
    expect(q(document, TESTIDS.reactionBanner) !== null).toBe(true);
    click(q(document, TESTIDS.reactionDecline)!);
    expect(engine.pendingReaction).toBeNull();
    expect(rack()).toBeNull();
    expect(q(el, TESTIDS.pileSkills)!.getAttribute("aria-selected")).toBe("true");
    expect(el.querySelector('[aria-label="事件播报"], [aria-label="最近回合播报"]')).toBeNull();
    await settle();
  });
});

it.each([
  ["唯一识破已出", ["识破诡计"], null, false],
  ["第二张同名牌补位", ["识破诡计", "识破诡计"], null, false],
  ["打出第二张同名牌", ["识破诡计", "识破诡计"], 1, true],
  ["另一张牌仍在原位", ["急行令", "识破诡计"], null, true],
] as const)("从手牌详情应答后只接续仍在原位的牌（%s）", async (_mode, cards, switchTo, keep) => {
  const { el, engine, writeEngine } = startGame((e) => {
    giveJinnang(e, 0, [...cards]);
    giveJinnang(e, 1, ["横征暴敛"]);
    giveJinnang(e, 2, []);
    giveJinnang(e, 3, []);
    armPhase(e, { activeIndex: 1, turnPhase: "AwaitingJinnang" });
  });
  click(q(el, TESTIDS.jinnangToggle)!);
  click(q(el, TESTIDS.jinnangCard(cards[0]))!);
  await settle();
  const detail = modalQ(TESTIDS.jinnangDetail)!;
  writeEngine((e) => e.submitCommand({ type: "useJinnang", cardId: "横征暴敛" }));
  click(q(detail, TESTIDS.reactionEntry)!);
  if (switchTo !== null)
    click(q(el, TESTIDS.reactionHand)!.querySelector(`[data-hand-index="${switchTo}"]`)!);
  click(q(el, TESTIDS.reactionConfirm)!);
  await settle();
  expect(engine.players[0].jinnangHand).toHaveLength(cards.length - 1);
  if (!keep) expect(modalQ(TESTIDS.jinnangDetail) === null).toBe(true);
  else expect(modalQ(TESTIDS.jinnangDetail) === detail).toBe(true);
});

it.each([0, 1])(
  "制衡洗回同名牌，公开张数先减后增，换入只公开实得张数（出牌席 %i）",
  async (seat) => {
    clock = installControlledClock({ monotonic: true });
    const { el, controller } = startGame((e) => {
      armPhase(e, { activeIndex: seat, turnPhase: "AwaitingJinnang" });
      e.gainSkill(seat, "zhiheng");
      giveJinnang(e, seat, ["冲车", "识破诡计", "冲车", "急行令"]);
      setJinnangPiles(e, ["布防"], []);
    });
    click(q(el, TESTIDS.pileTreasures)!);
    const exchange = { type: "useSkill", skillId: "zhiheng" } as const;
    await act(async () =>
      controller.play(exchange, {
        ...exchange,
        cards: [
          { handIndex: 1, cardId: "识破诡计" },
          { handIndex: 2, cardId: "冲车" },
          { handIndex: 0, cardId: "冲车" },
        ],
      }),
    );
    const board = q(el, TESTIDS.noticeBanner)!;
    expect(board.textContent).toMatch(/冲车−2.*识破诡计−1/);
    const count = () => q(el, TESTIDS.seatAttr(seat, "hand"))!.textContent;
    const reading = () => q(el, TESTIDS.seatLocate(seat))!.getAttribute("aria-label");
    expect(count()).toBe("1");
    expect(reading()).toContain("锦囊 1 张");
    if (seat === 0) expect(q(el, TESTIDS.jinnangToggle)!.textContent).toBe("锦囊1");
    expect(board.textContent).not.toContain("+3");
    expect(board.querySelector('[role="status"]')!.getAttribute("aria-label")).not.toContain(
      "换入",
    );
    click(q(el, TESTIDS.pileSkills)!);
    await clock.advance(PUBLIC_CARDS.enterMs);
    expect(count()).toBe("4");
    expect(reading()).toContain("锦囊 4 张");
    expect(board.textContent).toContain("+3");
    expect(board.textContent).not.toMatch(/布防|急行令/);
    expect(board.querySelector('[role="status"]')!.getAttribute("aria-label")).toMatch(
      /制衡.*弃置冲车 ×2、识破诡计 ×1，换入 3 张/,
    );
    expect(q(el, TESTIDS.pileSkills)!.getAttribute("aria-selected")).toBe("true");
  },
);

it("旁观席停在珍宝页，连续拆桥按次揭晓实际弃牌和对应席位张数", async () => {
  clock = installControlledClock({ monotonic: true });
  const { el, controller, engine } = startGame((e) => {
    armPhase(e, { activeIndex: 1, turnPhase: "AwaitingJinnang" });
    giveJinnang(e, 1, ["过河拆桥", "过河拆桥", "急行令"]);
    giveJinnang(e, 2, ["冲车"]);
    giveJinnang(e, 3, ["火烧连营"]);
  });
  click(q(el, TESTIDS.pileTreasures)!);
  const play = { type: "useJinnang", cardId: "过河拆桥", handIndex: 0 } as const;
  await act(async () =>
    controller.play(play, { ...play, targets: [2] }, play, { ...play, targets: [3] }),
  );
  const board = q(el, TESTIDS.noticeBanner)!;
  const result = () => board.querySelector('[role="status"]');
  const hand = (seat: number) => q(el, TESTIDS.seatAttr(seat, "hand"))!.textContent;
  expect(result()?.getAttribute("aria-label")).toContain(engine.players[2].guohao + "弃置冲车");
  expect(board.textContent).toContain("冲车");
  expect(board.textContent).not.toContain("火烧连营");
  expect([hand(2), hand(3)]).toEqual(["0", "1"]);
  await clock.advance(PUBLIC_CARDS.enterMs + PUBLIC_CARDS.readMs);
  expect(result()?.getAttribute("aria-label")).toContain(engine.players[3].guohao + "弃置火烧连营");
  expect(board.textContent).toContain("火烧连营");
  expect([hand(2), hand(3)]).toEqual(["0", "0"]);
  const oldResult = () => q(el, TESTIDS.seatLocate(2))!.getAttribute("aria-description");
  expect(oldResult()).toContain("弃置冲车");
  await clock.advance(CITY_STRIKE.readoutMs - PUBLIC_CARDS.enterMs - PUBLIC_CARDS.readMs);
  expect(oldResult()).not.toContain("弃置冲车");
  const drops = controller.publicActions
    .getState()[0]
    .actions.flatMap(({ receipts }) =>
      receipts.flatMap((row) =>
        row.kind === "notice" && row.outcome?.kind === "dismantle"
          ? [[row.seat, row.outcome.cardId]]
          : [],
      ),
    );
  expect(drops).toEqual([
    [3, "火烧连营"],
    [2, "冲车"],
  ]);
  expect(q(el, TESTIDS.pileTreasures)!.getAttribute("aria-selected")).toBe("true");
});

it.each([true, false])("拆桥在识破链结束才区分无牌可弃和被识破，反识破 %s", async (restore) => {
  clock = installControlledClock({ monotonic: true });
  const { el, controller, engine } = startGame((e) => {
    armPhase(e, { activeIndex: 1, turnPhase: "AwaitingJinnang" });
    setBot(e, 1, false);
    setBot(e, 2, false);
    giveJinnang(e, 1, ["过河拆桥", "识破诡计", "急行令"]);
    giveJinnang(e, 2, ["识破诡计"]);
  });
  click(q(el, TESTIDS.pileSkills)!);
  const play = { type: "useJinnang", cardId: "过河拆桥" } as const;
  await act(async () => controller.play(play, { ...play, targets: [2] }));
  const board = q(el, TESTIDS.noticeBanner)!;
  const hand = () => q(el, TESTIDS.seatAttr(2, "hand"))!.textContent;
  expect(hand()).toBe("1");
  expect(board.querySelector('[role="status"]')).toBeNull();
  const counter = { type: "respondReaction", use: true, cardId: "识破诡计", handIndex: 0 } as const;
  await act(async () => controller.play({ ...counter, seat: 2 }));
  changeMotion("reduce");
  await act(async () =>
    controller.play(
      restore ? { ...counter, seat: 1 } : { type: "respondReaction", seat: 1, use: false },
    ),
  );
  const label = board.querySelector('[role="status"]')!.getAttribute("aria-label");
  expect(label).toContain(restore ? engine.players[2].guohao + "无牌可弃" : "落空");
  expect(label).not.toContain("弃置");
  expect(hand()).toBe("0");
  expect(board.textContent).not.toContain("−1");
  const [action] = controller.publicActions.getState()[0].actions;
  expect(action.source).toEqual({ kind: "jinnang", cardId: "过河拆桥", seat: 1 });
  const drop = action.receipts.find(
    (row) => row.kind === "notice" && row.outcome?.kind === "dismantle",
  );
  if (restore) expect(drop).toMatchObject({ seat: 2, outcome: { cardId: null } });
  else expect(drop).toBeUndefined();
});

it.each(["被识破", "反识破后无牌", "实际弃牌"] as const)(
  "拆桥%s，立即应答横征时旧结果留在原席，归座不补播",
  async (result) => {
    clock = installControlledClock({ monotonic: true });
    const failed = result === "被识破";
    const restored = result === "反识破后无牌";
    if (failed) changeMotion("reduce");
    const { el, controller, snap } = startGame((e) => {
      armPhase(e, { activeIndex: 1, turnPhase: "AwaitingJinnang" });
      for (const seat of [1, 2, 3]) setBot(e, seat, false);
      giveJinnang(e, 1, ["过河拆桥", "横征暴敛", restored ? "识破诡计" : "急行令"]);
      giveJinnang(e, 2, [result === "实际弃牌" ? "冲车" : "识破诡计"]);
      for (const seat of [0, 3]) giveJinnang(e, seat, ["识破诡计"]);
    });
    click(q(el, TESTIDS.pileSkills)!);
    const play = { type: "useJinnang", cardId: "过河拆桥" } as const;
    await act(async () => controller.play(play, { ...play, targets: [2] }));
    const marks = () => q(el, TESTIDS.seatRail)!.querySelectorAll('[aria-description*="过河拆桥"]');
    const counter = {
      type: "respondReaction",
      seat: 2,
      use: true,
      cardId: "识破诡计",
      handIndex: 0,
    } as const;
    if (restored) await act(async () => controller.play(counter));
    const seat = failed ? 1 : 2;
    expect(marks()).toHaveLength(0);
    const next = { type: "useJinnang", cardId: "横征暴敛" } as const;
    await act(async () => {
      if (failed) controller.play(counter, next);
      else if (restored) controller.play({ ...counter, seat: 1, handIndex: 1 }, next);
      else controller.play(next);
    });
    const seq = snap().pendingReaction!.seq;
    const board = q(el, TESTIDS.noticeBanner)!;
    expect(board.textContent).toContain("横征暴敛");
    expect(board.textContent).not.toContain("过河拆桥");
    expect(marks()).toHaveLength(1);
    expect(q(el, TESTIDS.seatLocate(seat))!.getAttribute("aria-description")).toContain(
      failed ? "过河拆桥落空" : restored ? "无牌可弃" : "弃置冲车",
    );
    expect(q(el, TESTIDS.seatAttr(2, "hand"))!.textContent).toBe("0");
    const spent = failed ? ["识破诡计"] : restored ? ["识破诡计", "识破诡计"] : ["冲车"];
    expect(snap().jinnangDiscard).toEqual(["过河拆桥", ...spent, "横征暴敛"]);
    click(q(el, TESTIDS.reactionDecline)!);
    expect(snap().pendingReaction).toMatchObject({ seq, answers: [{ seat: 0, use: false }] });
    act(() => controller.resync(undefined, true));
    expect(q(el, TESTIDS.seatLocate(0))!.getAttribute("aria-label")).toContain("已答");
    expect(marks()).toHaveLength(0);
    click(q(el, TESTIDS.settingsButton)!);
    click(modalQ(TESTIDS.settingsWarReport)!);
    const report = modalQ(TESTIDS.logDrawer)!.textContent;
    expect(report).toMatch(
      failed
        ? /横征暴敛.*此计落空/
        : restored
          ? /横征暴敛.*无牌可弃.*恢复生效/
          : /横征暴敛.*弃置【冲车】/,
    );
  },
);

it("吸附到兵粮寸断时只留受计席的跳摸状态，不重斩粮袋", async () => {
  const { el, engine, controller } = startGame((e) => {
    armPhase(e, { activeIndex: 1, turnPhase: "AwaitingJinnang" });
    giveJinnang(e, 1, ["兵粮寸断", "急行令"]);
    giveJinnang(e, 2, ["冲车"]);
  });
  const play = { type: "useJinnang", cardId: "兵粮寸断" } as const;
  setSnapPin(true);
  try {
    await act(async () => controller.play(play, { ...play, targets: [2] }));
  } finally {
    setSnapPin(false);
  }
  const table = q(el, TESTIDS.noticeBanner)!.querySelector('[role="status"]')!;
  expect(table.getAttribute("aria-label")).toContain(engine.players[2].guohao + "跳过下次摸牌");
  expect(q(el, TESTIDS.seatLocate(2))!.getAttribute("aria-label")).toContain("锦囊 1 张，兵粮寸断");
  expect(el.querySelector('[data-card-motion="skipDraw"]')).toBeNull();
});

it("八席归座能接回六回合前的兵粮寸断，跳摸后可出原牌，额外回合照摸，再次中计换来源", () => {
  const extra = "挟天子以令诸侯";
  const play = { type: "useJinnang", cardId: "兵粮寸断" } as const;
  const { el, engine, controller } = startGame(
    (game) => {
      const last = (game.roundAnchor + 7) % 8;
      giveJinnang(game, game.roundAnchor, [play.cardId]);
      giveJinnang(game, last, [extra]);
      expect(game.submitCommand(play)).toBeUndefined();
      expect(game.submitCommand({ ...play, targets: [last] })).toBeUndefined();
      for (let i = 0; i < 6; i++) finishTurnAndDraft(game);
    },
    false,
    undefined,
    Array.from({ length: 8 }, (_, i) => ({ name: `座 ${i + 1}`, isBot: false })),
  );
  const target = (engine.roundAnchor + 7) % 8;
  const first = engine.players[engine.roundAnchor].guohao;
  const label = () => q(el, TESTIDS.seatLocate(target))!.getAttribute("aria-label");
  const reconnect = () => act(() => controller.resync(undefined, true));
  act(() => controller.viewFrom(target));
  expect(label()).toContain(`${first}施计，跳过下次摸牌`);
  finishTurnAndDraft(engine);
  reconnect();
  expect(label()).toContain(`${first}施计，已跳过摸牌`);
  click(q(el, TESTIDS.jinnangCard(extra))!);
  click(q(el, TESTIDS.actionbarPlay)!);
  expect(engine.turnPhase).toBe("Roll");
  expect(label()).not.toContain("兵粮寸断");
  setJinnangPiles(engine, ["急行令", "急行令"], []);
  finishTurnAndDraft(engine);
  reconnect();
  expect(label()).toContain("额外回合");
  expect(label()).toContain("摸牌 2 张");
  finishTurnAndDraft(engine);
  finishTurnAndDraft(engine);
  const second = engine.activePlayer.guohao;
  giveJinnang(engine, engine.activeIndex, [play.cardId, play.cardId]);
  giveJinnang(engine, target, ["识破诡计"]);
  armPhase(engine, { turnPhase: "AwaitingJinnang" });
  expect(engine.submitCommand({ ...play, handIndex: 0 })).toBeUndefined();
  expect(engine.submitCommand({ ...play, handIndex: 0, targets: [target] })).toBeUndefined();
  reconnect();
  expect(label()).not.toContain("跳过下次摸牌");
  expect(
    engine.submitCommand({ type: "respondReaction", seat: target, use: true, cardId: "识破诡计" }),
  ).toBeUndefined();
  reconnect();
  expect(label()).not.toContain("跳过下次摸牌");
  expect(engine.submitCommand(play)).toBeUndefined();
  expect(engine.submitCommand({ ...play, targets: [target] })).toBeUndefined();
  reconnect();
  expect(label()).toContain(`${second}施计，跳过下次摸牌`);
  expect(label()).not.toContain(`${first}施计`);
});

it.each([{ hand: [] }, { hand: ["半路杀出"] }])(
  "兵粮寸断后直接掷骰，旁观和本席只读跳过摸牌，手牌 $hand",
  ({ hand }) => {
    changeMotion("reduce");
    const { el, engine, controller } = startGame((game) => {
      const actor = game.roundAnchor;
      const target = (actor + 1) % game.players.length;
      armPhase(game, { activeIndex: actor, turnPhase: "AwaitingJinnang" });
      giveJinnang(game, actor, ["兵粮寸断"]);
      giveJinnang(game, target, [...hand]);
      const play = { type: "useJinnang", cardId: "兵粮寸断" } as const;
      expect(game.submitCommand(play)).toBeUndefined();
      expect(game.submitCommand({ ...play, targets: [target] })).toBeUndefined();
      finishTurnAndDraft(game);
    });
    expect(engine.turnPhase).toBe("Roll");
    const target = engine.activeIndex;
    for (const viewer of [(target + 1) % engine.players.length, target]) {
      act(() => controller.viewFrom(viewer));
      expect(el.textContent).toContain("自动掷骰");
      const label = q(el, TESTIDS.seatLocate(target))!.getAttribute("aria-label");
      expect(label).toContain("已跳过摸牌阶段");
      expect(label).not.toMatch(/照常出牌|半路杀出/);
      expect(el.querySelector(".seat-draw")!.textContent).toContain("跳过摸牌");
    }
  },
);

it("连续三席最终各有一张锦囊，资源页仍能区分跳摸、空堆和摸到最后一张", async () => {
  changeMotion("reduce");
  const { el, engine, controller, writeEngine } = startGame((e) => {
    const first = e.roundAnchor;
    armPhase(e, { activeIndex: first, turnPhase: "AwaitingJinnang" });
    for (const seat of e.players.keys()) giveJinnang(e, seat, ["冲车"]);
    giveJinnang(e, first, ["兵粮寸断"]);
    giveJinnang(e, (first + 3) % 4, []);
    const card = { type: "useJinnang", cardId: "兵粮寸断" } as const;
    e.submitCommand(card);
    e.submitCommand({ ...card, targets: [(first + 1) % 4] });
    setJinnangPiles(e, [], []);
  });
  click(q(el, TESTIDS.pileSkills)!);
  for (const reason of ["已跳过摸牌", "锦囊已空", "摸牌 1 张"]) {
    writeEngine((e) => {
      landActiveAt(e, unownedRoute(e, 1)[0].index);
      if (reason === "摸牌 1 张") setJinnangPiles(e, ["投石"], []);
    });
    await act(async () => controller.play({ type: "endDecision" }));
    const seat = q(el, TESTIDS.seatLocate(engine.activeIndex))!;
    expect(seat.getAttribute("aria-label")).toContain("锦囊 1 张");
    expect(seat.getAttribute("aria-label")).toContain(reason);
  }
});

describe("军情密探即时窥探弹层", () => {
  it("限时应答打断窥探详情，收窗后不再出现暗牌", async () => {
    changeMotion("reduce");
    const { el, controller, writeEngine } = startGame((e) => {
      armPhase(e, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
      giveJinnang(e, 0, ["军情密探", "识破诡计"]);
      giveJinnang(e, 1, ["横征暴敛"]);
      giveJinnang(e, 2, ["火烧连营"]);
      giveJinnang(e, 3, []);
    });
    const play = { type: "useJinnang", cardId: "军情密探" } as const;
    await act(async () => controller.play(play, { ...play, targets: [2] }));
    click(modalQ(TESTIDS.peekCard("火烧连营"))!);
    expect(modalQ(TESTIDS.jinnangDetail)).not.toBeNull();
    writeEngine((e) => {
      armPhase(e, { activeIndex: 1, turnPhase: "AwaitingJinnang" });
      e.submitCommand({ type: "useJinnang", cardId: "横征暴敛" });
    });
    expect(modalQ(TESTIDS.peekModal)).toBeNull();
    expect(q(el, TESTIDS.reactionHand)).not.toBeNull();
    click(q(el, TESTIDS.reactionConfirm)!);
    await settle();
    expect(q(el, TESTIDS.reactionHand)).toBeNull();
    expect(modalQ(TESTIDS.peekModal)).toBeNull();
  });

  it("旁观席只见窥探目标，换席不补弹，真正窥到空手时切回原席也不重开", async () => {
    clock = installControlledClock({ monotonic: true });
    changeMotion("reduce");
    const { el, controller, snap } = startGame((e) => {
      armPhase(e, { activeIndex: 1, turnPhase: "AwaitingJinnang" });
      setBot(e, 1, false);
      giveJinnang(e, 1, ["军情密探", "军情密探", "急行令"]);
      giveJinnang(e, 2, ["火烧连营"]);
      giveJinnang(e, 3, []);
      setJinnangPiles(e, ["寻宝"], []);
    });
    const play = { type: "useJinnang", cardId: "军情密探", handIndex: 0 } as const;
    const peek = (target: number) =>
      act(async () => controller.play(play, { ...play, targets: [target] }));
    const changeSeat = (seat: number) => act(async () => controller.viewFrom(seat));
    await peek(2);
    const table = q(el, TESTIDS.noticeBanner)!.querySelector('[role="status"]')!;
    expect(table.getAttribute("aria-label")).toContain("窥探" + snap().players[2].guohao);
    expect(table.textContent).not.toContain("火烧连营");
    expect(table.textContent).not.toContain("寻宝");
    expect(snap().players[1].jinnangHand).toEqual([]);
    expect(snap().players[1].jinnangHandCount).toBe(3);
    expect(modalQ(TESTIDS.peekModal)).toBeNull();
    await changeSeat(1);
    expect(snap().players[1].jinnangHand).toEqual(["军情密探", "急行令", "寻宝"]);
    expect(modalQ(TESTIDS.peekModal)).toBeNull();
    await peek(3);
    expect(modalQ(TESTIDS.peekEmpty)).not.toBeNull();
    await changeSeat(0);
    expect(modalQ(TESTIDS.peekModal)).toBeNull();
    await changeSeat(1);
    expect(modalQ(TESTIDS.peekModal)).toBeNull();
  });

  it("军情密探只向窥方打开本次牌列和单张锦囊，返回保留牌列", async () => {
    clock = installControlledClock({ monotonic: true });
    using media = recordMediaPlayback();
    const { el, engine, writeEngine, snap } = startGame(
      (e) => {
        giveJinnang(e, 0, ["军情密探"]);
        giveJinnang(e, 1, ["军情密探", "火烧连营", "急行令"]);
        giveJinnang(e, 2, []);
        giveJinnang(e, 3, []);
        setJinnangPiles(e, ["寻宝"], []);
        armPhase(e, { activeIndex: 1, turnPhase: "AwaitingJinnang" });
      },
      false,
      <AudioProvider>
        <GameScreen />
      </AudioProvider>,
    );
    writeEngine((e) => {
      e.submitCommand({ type: "useJinnang", cardId: "军情密探" });
      e.submitCommand({ type: "useJinnang", cardId: "军情密探", targets: [2] });
    });
    media.sounds.length = 0;
    await presentCommandFx(engine);
    await clock.settle();
    expect(modalQ(TESTIDS.peekModal)).toBeNull();
    expect(media.sounds).toEqual([]);

    writeEngine((e) => armPhase(e, { activeIndex: 0, turnPhase: "AwaitingJinnang" }));
    click(q(el, TESTIDS.jinnangToggle)!);
    click(q(el, TESTIDS.jinnangCard("军情密探"))!);
    click(q(document, TESTIDS.actionbarPlay)!);
    expect(q(el, TESTIDS.seatTarget(1))).not.toBeNull(); // 目标段就位(席位点击层)
    click(q(el, TESTIDS.seatTarget(1))!);
    click(q(document, TESTIDS.actionbarTarget)!);
    media.sounds.length = 0;
    await presentCommandFx(engine);
    expect(el.querySelector('[data-card-motion="peek"]')).not.toBeNull();
    await clock.advanceWithPaint(cardMotionMs() - 1, 0);
    expect(q(el, TESTIDS.jinnangToggle)!.closest("[inert]")).not.toBeNull();
    expect(modalQ(TESTIDS.peekModal)).toBeNull();
    await clock.advance(1);
    // 弹层出现:目标牌名可见(PileShell 壳 Portal 在 body,竖笺牌面横排)
    const modal = modalQ(TESTIDS.peekModal);
    if (modal == null) throw new Error("接线测试:窥探弹层未挂载(peekApplied 表现链断)");
    expect(q(modal, TESTIDS.peekCard("火烧连营"))).not.toBeNull();
    expect(q(modal, TESTIDS.peekCard("急行令"))).not.toBeNull();
    expect(q(modal, TESTIDS.peekCard("寻宝"))).toBeNull();
    expect(snap().players[0].jinnangHand).toEqual(["寻宝"]);
    expect(media.sounds.map(soundEventOf)).toEqual(["jinnangDraw"]);
    media.sounds.length = 0;
    // 引擎侧:窥探零账本(持续窗口字段随 #575 删除,快照无此键——负向回归锁,
    // 死代码台账立案面;类型面已无此键,按 Record 探针读)
    const rawSnap = useGameStore.getState().snapshot as unknown as Record<string, unknown>;
    expect(rawSnap.jinnangPeeks).toBeUndefined();
    const list = modal.querySelector<HTMLElement>('[data-slot="scroll-area-viewport"]')!;
    list.scrollTop = 44;
    click(q(modal, TESTIDS.peekCard("火烧连营"))!);
    await clock.settle();
    const reading = modalQ(TESTIDS.jinnangDetail);
    expect(reading?.textContent).toContain(jinnangCardOf("火烧连营").text);
    expect(modal.contains(reading)).toBe(true);
    expect(q(modal, TESTIDS.peekCard("火烧连营"))).toBeNull();
    click(q(modal, TESTIDS.peekReadingBack)!);
    await clock.settle();
    expect(modalQ(TESTIDS.jinnangDetail)).toBeNull();
    expect(modalQ(TESTIDS.peekModal)).toBe(modal);
    expect(list.scrollTop).toBe(44);
    expect(document.activeElement).toBe(q(modal, TESTIDS.peekCard("火烧连营")));
    click(q(modal, TESTIDS.modalClose)!);
    await clock.settle();
    // 无残留:关闭即清,零复现(窥探无任何客户端状态,引擎零账本)
    expect(modalQ(TESTIDS.peekModal)).toBeNull();
    expect(modalQ(TESTIDS.peekCard("火烧连营"))).toBeNull();
    expect(q(el, TESTIDS.jinnangToggle)!.closest("[inert]")).toBeNull();
    expect(media.sounds).toEqual([]);
  });
});

describe("锦囊可见性", () => {
  // 按引擎实际发牌数检查屏幕上是否泄露了其他席位的手牌。
  it("起手与首回合摸牌后，架中只见自己牌面，其他席位显示张数", () => {
    const { el, engine, snap } = startGame((e) => {
      armPhase(e, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
    });
    const ownCount = engine.players[0].jinnangHand.length;
    const otherCount = engine.players[1].jinnangHand.length;
    click(q(el, TESTIDS.jinnangToggle)!);
    expect(q(el, TESTIDS.handZone)).not.toBeNull();
    expect(
      el.querySelectorAll(`[data-testid="${TESTIDS.jinnangHand}"] [data-testid^="jinnang-card-"]`),
    ).toHaveLength(ownCount);
    // 他人计数章可见(席位卡手牌徽章 aria 即计数,#253 jinnang-count 随玩家行退役)
    expect(q(el, TESTIDS.seatAttr(1, "hand"))!.getAttribute("aria-label")).toBe(
      `锦囊手牌 ${otherCount}`,
    );
    expect(el.querySelectorAll("[data-testid^='jinnang-card-']")).toHaveLength(ownCount);
    expect(snap().players[0].jinnangHand).toHaveLength(ownCount);
  });
});

it("安卓查阅战报时优先查看预告并确认轮首候选，随后可恢复战报并等待其他席", async () => {
  using back = androidBack();
  const reader = 2;
  const room = await openJinnangRoom(["急行令"], (game) => {
    leaveSkillCandidates(game, reader, "suifeng", ["huogong", "zhiheng"]);
    // 座位 0 是固定座次的末席，结束城防抉择后直接结算轮末。
    armPhase(game, { phase: "Playing", round: 6, activeIndex: 0, turnPhase: "AwaitingDecision" });
    armFirstTrend(game, "东风已至");
    const city = ["prop-jinyang", "prop-youzhou", "prop-liaodong", "prop-wujun"].find(
      (id) => game.findOwner(id) === null,
    )!;
    grantProperty(game, 0, city, 1);
    placePlayer(game, 0, tileIndexOfProperty(game.board, city));
    armLanding(game, { kind: "OwnProperty", propertyId: city });
  });
  const next = new HeadlessPlayer(room.id, 1);
  const mover = new HeadlessPlayer(room.id, 0);
  try {
    const el = await mountOnlineJinnang(
      room,
      (s) => s.snapshot?.turnPhase === "AwaitingDecision",
      reader,
    );
    expect(q(el, TESTIDS.worldTrend)).toBeNull();
    await act(async () => {
      for (const peer of [mover, next]) await room.connect(peer);
    });
    click(q(el, TESTIDS.pileSkills)!);
    click(q(el, TESTIDS.settingsButton)!);
    await settle();
    click(modalQ(TESTIDS.settingsWarReport)!);
    await settle();
    const report = modalQ(TESTIDS.logDrawer)!;
    click(q(report, TESTIDS.modalMinimize)!);
    await settle();
    expect(report.closest("[hidden]")).not.toBeNull();
    expect(mover.act({ type: "chooseLand", command: "endDecision" })).toEqual({
      status: "submitted",
    });
    expect(
      await mover.readUntil((m) => m.type === "submissionResult", "结束末席回合"),
    ).toMatchObject({ outcome: "accepted" });
    await waitForGameState(
      "本席收到自己的轮首选技",
      (s) => s.interactive && s.seatView?.roundSkillDraft != null,
    );
    const state = () => useGameStore.getState();
    const chosen = state().seatView!.roundSkillDraft!.candidates.find(
      ({ id }) => id === "zhiheng",
    )!;
    const readerSeat = state().snapshot!.players[reader];
    const actingPawn = () =>
      el.querySelector("[data-pawn-active]")?.getAttribute("data-token-player");
    expect(q(el, TESTIDS.topbarOverview)!.textContent).toContain(readerSeat.guohao);
    expect(q(el, TESTIDS.seatLocate(reader))!.getAttribute("aria-current")).toBe("true");
    expect(actingPawn()).toBe(readerSeat.id);
    click(q(el, TESTIDS.seatLocate(0))!);
    expect(q(el, TESTIDS.seatLocateCancel)!.textContent).toContain(
      state().snapshot!.players[0].guohao,
    );
    expect(el.querySelector('aside[aria-label="对局操作"] header')!.textContent).toContain(
      readerSeat.guohao,
    );
    click(q(el, TESTIDS.seatLocateCancel)!);
    const shell = q(el, TESTIDS.roundSkillDraft)!;
    const forecast = q(el, TESTIDS.worldTrend)!;
    expect(forecast.textContent).toContain("东风已至");
    expect(forecast.getAttribute("role")).toBe("status");
    expect(forecast.getAttribute("aria-label")).toContain("预告");
    const confirm = q(shell, TESTIDS.roundSkillConfirm) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    const candidate = q(shell, TESTIDS.skillCard(chosen.id))!;
    click(candidate);
    const pointer = { bubbles: true, pointerType: "touch", pointerId: 1, isPrimary: true };
    act(() => {
      candidate.dispatchEvent(new PointerEvent("pointerdown", pointer));
      candidate.dispatchEvent(new PointerEvent("pointerup", { ...pointer, clientY: 30 }));
      candidate.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    });
    expect(state().seatView!.roundSkillDraft!.selectedSkillId).toBe(chosen.id);
    back.press();
    expect(state().seatView!.roundSkillDraft!.selectedSkillId).toBeNull();
    expect(confirm.disabled).toBe(true);
    click(q(shell, TESTIDS.skillCard(chosen.id))!);
    expect(confirm.disabled).toBe(false);
    expect(shell.querySelector(`[aria-label="${chosen.name}牌文"]`)?.textContent).toContain(
      chosen.desc,
    );
    expect(state().seatView!.roundSkillDraft!.selectedSkillId).toBe(chosen.id);
    const viewport = shell.querySelector<HTMLElement>('[data-slot="scroll-area-viewport"]')!;
    viewport.scrollTop = 32;
    const heldEntry = q(shell, TESTIDS.roundSkillHeld)!;
    expect(heldEntry.textContent).toContain("1/5");
    click(heldEntry);
    await settle();
    const held = document.querySelector('[role="dialog"][aria-label="已有技能"]')!;
    click(q(held, TESTIDS.skillCard("suifeng"))!);
    await settle();
    const heldReading = modalQ(TESTIDS.skillReading)!;
    expect(heldReading.textContent).toContain(skillById("suifeng").desc);
    click(heldReading.querySelector('[aria-label="关闭"]')!);
    await settle();
    click(q(held, TESTIDS.modalClose)!);
    await settle();
    expect(viewport.scrollTop).toBe(32);
    expect(document.activeElement).toBe(heldEntry);
    click(q(el, TESTIDS.modalMinimize)!);
    await settle();
    viewport.scrollTop = 0;
    click(q(el, TESTIDS.modalRestore)!);
    await settle();
    expect(viewport.scrollTop).toBe(32);
    expect(candidate.getAttribute("aria-pressed")).toBe("true");
    expect(report.closest("[hidden]")).not.toBeNull();
    click(confirm);
    await waitForGameState(
      "本席确认后等待",
      (s) => s.seatView?.roundSkillDraft?.confirmedSkillId === chosen.id,
    );
    click(modalQ(TESTIDS.modalRestore)!);
    await settle();
    expect(modalQ(TESTIDS.logDrawer)).toBe(report);
    expect(report.closest("[hidden]")).toBeNull();
    click(q(report, TESTIDS.modalClose)!);
    await settle();
    click(modalQ(TESTIDS.settingsDialog)!.querySelector('button[aria-label="关闭"]')!);
    await settle();
    expect(q(el, TESTIDS.pileSkills)!.getAttribute("aria-selected")).toBe("true");
    const wait = q(el, TESTIDS.decisionProgress)!;
    expect(wait.textContent).toContain(`已选${chosen.name}`);
    expect(q(el, TESTIDS.seatLocate(reader))!.getAttribute("aria-label")).toContain(
      "已确认技能选择",
    );
    expect(q(el, TESTIDS.seatRail)!.querySelector('[aria-label*="当前回合"]')).toBeNull();
    click(q(el, TESTIDS.pileTreasures)!);
    expect(q(el, TESTIDS.decisionProgress) === wait).toBe(true);
    expect(q(el, TESTIDS.seatRail)!.querySelector("[aria-current]")).toBeNull();
    expect(actingPawn()).toBeUndefined();
    expect(state().snapshot!.players[reader].heldSkills.map(({ skillId }) => skillId)).toEqual([
      "suifeng",
    ]);
    for (const peer of [next, mover]) {
      const skillId = peer.view.roundSkillDraft!.candidates[0].id;
      expect(peer.act({ type: "selectRoundSkill", skillId })).toEqual({ status: "draft" });
      expect(peer.act({ type: "confirm" })).toEqual({ status: "submitted" });
      expect(
        await act(() => peer.readUntil((m) => m.type === "submissionResult", "各席确认选技")),
      ).toMatchObject({ outcome: "accepted" });
    }
    await waitForGameState(
      "进入下一行动席的出牌阶段",
      (s) => s.snapshot?.activeIndex === 1 && s.snapshot.turnPhase === "AwaitingJinnang",
    );
    expect(state().seatView!.roundSkillDraft).toBeNull();
    expect(q(el, TESTIDS.seatLocate(reader))!.getAttribute("aria-label")).not.toContain(
      "已确认技能选择",
    );
    expect(q(el, TESTIDS.seatLocate(1))!.getAttribute("aria-current")).toBe("true");
    expect(actingPawn()).toBe(state().snapshot!.players[1].id);
    expect(state().snapshot!.players[reader].heldSkills).toContainEqual(
      expect.objectContaining({ skillId: chosen.id }),
    );
  } finally {
    next.close();
    mover.close();
  }
});
