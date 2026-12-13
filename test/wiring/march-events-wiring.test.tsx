// 行军、拦检和行动交接都经生产单机房间、JSON 帧与座位控制器。
import { afterAll, afterEach, beforeAll, expect, it, spyOn } from "bun:test";
import { setAudio } from "@app/fx/audio";
import { setSnapPin } from "@app/fx/catchup";
import { useFxStore } from "@app/fx/fxStore";
import { resetFxOrchestration } from "@app/fx/orchestrator";
import { CITY_STRIKE, E2E_DEBUG_BRIDGE_KEY, FX, MARCH, nextFrame } from "@app/fx/timings";
import { waitForGameArchive } from "@app/gameLogArchive";
import type { WorkerClock } from "@app/net/worker-clock";
import { SCROLL_TESTIDS } from "@app/screens/game/scroll/testids";
import { TESTIDS } from "@app/screens/game/testids";
import { useGameStore } from "@app/store/gameStore";
import { useNetStore } from "@app/store/netStore";
import { loadMap } from "@dafung/core/engine/board-loader";
import { skillOptionId } from "@dafung/core/engine/choices";
import type { PlantOp } from "@dafung/core/engine/planter";
import { AUTO_ROLL_DELAY_MS } from "@dafung/core/engine/timings";
import { IDBFactory } from "fake-indexeddb";
import type { Window as HappyDomWindow } from "happy-dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import pkg from "../../package.json";
import rawMap from "../../packages/core/maps/guanzhong.json";
import { installControlledClock } from "./controlled-clock";
import { changeMotion, ensureHappyDom, releaseHappyDom } from "./happy-dom-register";
import { recordAudio } from "./record-audio";

const map = loadMap(rawMap);
const roomClock: WorkerClock = {
  now: () => performance.now(),
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  dispose() {},
  pause() {},
  resume() {},
  onFatal() {},
  paused: false,
};

let GameScreen: typeof import("@app/screens/game/GameScreen").GameScreen;
let setController: typeof import("@app/controllers/registry").setController;
let LocalController: typeof import("@app/controllers/local").LocalController;
let originalIndexedDb: PropertyDescriptor | undefined;
let clock: ReturnType<typeof installControlledClock> | undefined;
let root: Root | undefined;
let host: HTMLDivElement;

beforeAll(async () => {
  ensureHappyDom();
  originalIndexedDb = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
  Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: new IDBFactory() });
  Object.defineProperty(SVGSVGElement.prototype, "clientWidth", {
    configurable: true,
    get: () => 844,
  });
  Object.defineProperty(SVGSVGElement.prototype, "clientHeight", {
    configurable: true,
    get: () => 390,
  });
  (globalThis as Record<string, unknown>).__APP_VERSION__ = pkg.version;
  ({ GameScreen } = await import("@app/screens/game/GameScreen"));
  ({ setController } = await import("@app/controllers/registry"));
  ({ LocalController } = await import("@app/controllers/local"));
});

afterEach(async () => {
  const mounted = root;
  if (mounted !== undefined) {
    act(() => mounted.unmount());
    root = undefined;
    host.remove();
  }
  const gameId = useGameStore.getState().snapshot?.gameId;
  setController(null);
  setAudio(null);
  useGameStore.getState().reset();
  useNetStore.getState().reset();
  resetFxOrchestration();
  setSnapPin(false);
  (window as unknown as HappyDomWindow).happyDOM.settings.device.prefersReducedMotion =
    "no-preference";
  localStorage.removeItem(E2E_DEBUG_BRIDGE_KEY);
  clock?.restore();
  clock = undefined;
  if (gameId !== undefined) await waitForGameArchive(gameId);
  await Bun.sleep(0);
});

afterAll(async () => {
  if (originalIndexedDb !== undefined)
    Object.defineProperty(globalThis, "indexedDB", originalIndexedDb);
  else Reflect.deleteProperty(globalThis, "indexedDB");
  await releaseHappyDom();
});

function button(testId: string): HTMLButtonElement {
  const element = host.querySelector<HTMLButtonElement>(`button[data-testid="${testId}"]`);
  if (element === null) throw new Error(`缺少操作按钮 ${testId}`);
  return element;
}

function click(testId: string) {
  act(() => button(testId).click());
}

function liveBroadcast(scope: ParentNode): Element | null {
  return scope.querySelector('[aria-label="事件播报"][role="status"]');
}

function measureBroadcast(viewport: HTMLElement, rail?: HTMLElement) {
  const rows = () =>
    Array.from(viewport.querySelectorAll<HTMLElement>("li[data-broadcast-action]"));
  const railTop = 82;
  const bottom = railTop + 88;
  const getRect = HTMLElement.prototype.getBoundingClientRect;
  const measure = spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      const statusHeight = rail !== undefined && liveBroadcast(rail)?.childElementCount ? 24 : 0;
      const viewportTop = railTop + statusHeight;
      if (this === viewport) return new DOMRect(0, viewportTop, 250, bottom - viewportTop);
      if (viewport.contains(this) && this.matches("li[data-broadcast-action]")) {
        let top = viewportTop - viewport.scrollTop;
        for (const row of rows()) {
          const height = row.querySelector('[aria-expanded="true"]') === null ? 40 : 120;
          if (row === this) return new DOMRect(0, top, 250, height);
          top += height;
        }
      }
      return getRect.call(this);
    },
  );
  return {
    rows,
    offset: (row: HTMLElement) => row.getBoundingClientRect().top - railTop,
    scroll: (top: number) =>
      act(() => {
        viewport.scrollTop = top;
        viewport.dispatchEvent(new Event("scroll"));
      }),
    [Symbol.dispose]: () => measure.mockRestore(),
  };
}

function observeBroadcastResize(viewport: HTMLElement) {
  const NativeObserver = globalThis.ResizeObserver;
  const callbacks = new Map<ResizeObserver, ResizeObserverCallback>();
  globalThis.ResizeObserver = class extends NativeObserver {
    constructor(private readonly resized: ResizeObserverCallback) {
      super(resized);
    }
    override observe(target: Element) {
      if (target === viewport) callbacks.set(this, this.resized);
    }
    override disconnect() {
      callbacks.delete(this);
    }
  };
  return {
    notify: () =>
      act(() => {
        for (const [observer, callback] of callbacks) callback([], observer);
      }),
    [Symbol.dispose]: () => {
      globalThis.ResizeObserver = NativeObserver;
    },
  };
}

async function startTurn(
  ops: readonly PlantOp[],
  { seed, capitalIndex, seats }: { seed: number; capitalIndex: number; seats: number },
) {
  const time = installControlledClock({ monotonic: true });
  clock = time;
  setSnapPin(true);
  localStorage.setItem(E2E_DEBUG_BRIDGE_KEY, "1");
  const controller = new LocalController(
    map,
    {
      seats: [
        { name: "甲", guohao: "魏", isBot: false },
        ...Array.from({ length: seats - 1 }, (_, i) => ({ name: `座 ${i + 2}`, isBot: true })),
      ],
      seed,
      mapId: "guanzhong",
      botStepMs: 0,
    },
    roomClock,
  );
  setController(controller);
  host = document.createElement("div");
  document.body.append(host);
  const mounted = createRoot(host);
  root = mounted;
  act(() => mounted.render(<GameScreen />));
  const rail = host.querySelector<HTMLElement>('aside[aria-label="对局操作"]');
  const viewport = rail?.querySelector<HTMLElement>("[data-peek-scroll]");
  const capital = host.querySelector(TESTIDS.city(capitalIndex));
  if (!rail || !viewport || !capital) throw new Error("缺少右栏或选都场景");

  act(() => capital.dispatchEvent(new MouseEvent("click", { bubbles: true })));
  click(TESTIDS.confirmCapitalOk);
  await time.settle();
  act(() => {
    for (const op of ops) controller.plantForDebug(op);
  });
  return { controller, rail, viewport, time };
}

async function startAtLand(ops: readonly PlantOp[], playback: "snap" | "normal" = "snap") {
  const { controller, rail, viewport, time } = await startTurn(ops, {
    seed: 2,
    capitalIndex: 3,
    seats: 2,
  });
  setSnapPin(playback === "snap");
  if (controller.seatView.snapshot.turnPhase === "AwaitingJinnang") click(TESTIDS.actionbarPass);
  await time.settle();
  expect(controller.seatView.snapshot.turnPhase).toBe("Roll");
  await time.advance(AUTO_ROLL_DELAY_MS + 1);
  expect(controller.seatView.snapshot.turnPhase).toBe("AwaitingDecision");
  return { controller, rail, viewport, time };
}

async function confirmRoundSkill(
  controller: InstanceType<typeof LocalController>,
  time: ReturnType<typeof installControlledClock>,
) {
  const { candidates } = controller.seatView.roundSkillDraft!;
  act(() => {
    controller.dispatchIntent({ type: "selectRoundSkill", skillId: candidates[0].id });
    controller.dispatchIntent({ type: "confirm" });
  });
  await time.settle();
}

/** 辽东出手攻陷临淄。掷 1 购襄平，掷 2 回到刚接手的临淄升级。 */
async function rollAfterConquest(attack: "冲车" | "火攻", steps: number) {
  const cards: PlantOp[] =
    attack === "火攻"
      ? [
          { kind: "giveJinnang", seat: 0, cards: [] },
          { kind: "armHeldSkill", seat: 0, skillId: "huogong" },
        ]
      : [{ kind: "giveJinnang", seat: 0, cards: [attack] }];
  const { controller, rail, time } = await startTurn(
    [
      { kind: "grantProperty", seat: 1, propertyId: "prop-linzi", level: 1 },
      { kind: "setDefense", seat: 1, propertyId: "prop-linzi", defense: 1 },
      { kind: "placePlayer", seat: 0, position: 3 },
      { kind: "setCash", seat: 0, cash: 1750 },
      ...cards,
      { kind: "giveJinnang", seat: 1, cards: [] },
      { kind: "pinDice", channel: "march", values: [steps] },
    ],
    { seed: 67, capitalIndex: 7, seats: 4 },
  );
  setSnapPin(false);
  const sounds = recordAudio();
  act(() => {
    controller.dispatchIntent(
      attack === "火攻"
        ? { type: "selectSkill", optionId: skillOptionId("huogong") }
        : { type: "selectCard", handIndex: 0 },
    );
    controller.dispatchIntent({ type: "confirm" });
  });
  await time.settle();
  act(() => {
    controller.dispatchIntent({ type: "toggleTarget", id: 5 });
    controller.dispatchIntent({ type: "confirm" });
  });
  await time.settle();
  expect(controller.seatView.snapshot.turnPhase).toBe("Roll");
  const cash = () => host.querySelector(`[data-testid="${TESTIDS.seatCash(0)}"]`)!.textContent;
  const received = controller.seatView.snapshot.players[0].cash;
  const start = performance.now();
  for (const duration of [
    CITY_STRIKE.source(false),
    CITY_STRIKE.card(false),
    CITY_STRIKE.line(false),
    CITY_STRIKE.breachMs,
  ])
    await time.advance(duration);
  const vacated = performance.now();
  expect(useFxStore.getState().strike.frame?.stage).toBe("vacated");
  await time.advance(start + AUTO_ROLL_DELAY_MS + 1 - vacated);
  expect(liveBroadcast(rail)?.textContent).toContain(`0/${steps}`);
  expect(sounds).toContain("diceLand");
  expect(cash()).toBe("1750");
  return { controller, rail, time, sounds, received, cash, vacated };
}

it("冲车攻陷后自动掷骰，异城购地按实收报价，易主和飞钱继续", async () => {
  const { controller, rail, time, sounds, received, cash, vacated } = await rollAfterConquest(
    "冲车",
    1,
  );
  const turn = controller.seatView.snapshot.turnNumber;
  expect(button(TESTIDS.actionButton("buy")).disabled).toBe(false);
  expect(rail.textContent).toContain(`${received} → ${received - 1800} 两`);
  await time.advance(vacated + CITY_STRIKE.vacateMs - performance.now());
  expect(host.querySelector(TESTIDS.city(5))!.getAttribute("aria-description")).toContain("魏持有");
  await act(async () => nextFrame());
  await time.advance(CITY_STRIKE.takeoverMs);
  expect(rail.textContent).toContain("到达襄平");
  expect(cash()).toBe("1750");
  const coin = document.querySelector(`[data-testid="${TESTIDS.cashFly(0)}"]`)!;
  act(() => {
    coin.dispatchEvent(new Event("animationend", { bubbles: true }));
  });
  await time.settle();
  expect(button(TESTIDS.seatLocate(0)).getAttribute("aria-label")).toContain(`现金 ${received} 两`);
  expect(host.querySelector(`[data-testid="${TESTIDS.seatSelf}"]`)!.textContent).toContain(
    "+275 两",
  );
  expect(sounds.filter((sound) => sound === "coin")).toHaveLength(1);
  click(TESTIDS.actionButton("buy"));
  await time.settle();
  // 本席是末席，购地还会触发轮末守城收益。逐笔核对本回合两座城的收支。
  const actions = controller.broadcasts
    .getState()
    .find((g) => g.kind === "turn" && g.turn === turn)!.actions;
  const cities = actions.flatMap((action) => action.receipts.filter((row) => row.kind === "city"));
  expect(cities.map((row) => [row.tileIndex, row.cash.map((c) => c.amount)])).toEqual([
    [4, [-1800]],
    [5, [5, 90, 180]],
  ]);
});

it("火攻攻陷后自动掷骰到同城，首次升级交还棋子和归属，不补播攻陷", async () => {
  const { controller, time, sounds, received, cash } = await rollAfterConquest("火攻", 2);
  const player = () => controller.seatView.snapshot.players[0];
  const pawn = host.querySelector(`[data-token-player="${player().id}"]`)!;
  const accepted: string[] = [];
  controller.subscribeDiagnostics((event) => {
    if (event.kind === "command" && event.stage === "result" && event.outcome === "accepted")
      accepted.push(event.command);
  });
  click(TESTIDS.actionButton("upgrade"));
  expect(pawn.getAttribute("data-pawn-tile")).toBe("5");
  expect(host.querySelector(TESTIDS.city(5))!.getAttribute("aria-description")).toContain("魏持有");
  expect(cash()).toBe(String(received));
  await time.settle();
  await time.advance(CITY_STRIKE.vacateMs + CITY_STRIKE.takeoverMs);
  expect(accepted).toEqual(["upgradeProperty"]);
  expect(player().properties).toContainEqual(
    expect.objectContaining({ propertyId: "prop-linzi", level: 2 }),
  );
  expect(sounds).not.toContain("cityConquest");
  expect(useFxStore.getState().cashFlies).toHaveLength(0);
});

it("沙盘定位跟随已走城格，行军中切席或取消定位都不跳步", async () => {
  const { controller, rail, time } = await startTurn(
    [
      { kind: "grantProperty", seat: 0, propertyId: "prop-xiapi", level: 1 },
      { kind: "pinDice", channel: "march", values: [6] },
    ],
    { seed: 2, capitalIndex: 3, seats: 2 },
  );
  setSnapPin(false);
  if (controller.seatView.snapshot.turnPhase === "AwaitingJinnang") click(TESTIDS.actionbarPass);
  await time.settle();
  click(TESTIDS.seatLocate(0));
  const sounds = recordAudio();
  await time.advance(AUTO_ROLL_DELAY_MS + 1);
  const location = host.querySelector('#board-wrap [role="status"]')!;
  expect(liveBroadcast(rail)?.textContent).toContain("0/6");
  expect(location.textContent).toBe("魏 · 辽东");
  expect(sounds).toContain("diceLand");
  await act(async () => nextFrame());
  for (const step of [1, 2, 3, 4, 5, 6]) {
    await time.advance(MARCH.maxSegMs);
    expect(rail.textContent).toContain(`${step}/6`);
    if (step === 1) {
      expect(location.textContent).toBe("魏 · 襄平");
      expect(host.querySelector(TESTIDS.city(4))?.hasAttribute("data-city-seat-location")).toBe(
        true,
      );
      click(TESTIDS.seatLocate(1));
    }
    if (step === 2) {
      expect(sounds).not.toContain("jinnangDraw");
      click(TESTIDS.seatLocate(1));
      expect(location.textContent).toBe("");
    }
    if (step === 3) {
      click(TESTIDS.seatLocate(0));
      expect(location.textContent).toBe("魏 · 下邳");
      expect(sounds).toContain("jinnangDraw");
    }
  }
  expect(location.textContent).toBe("魏 · 泸水");
});

it("六步途中开启减动即交还队列，关掉后不补走，首次点按购地只付一次", async () => {
  const { controller, rail, time } = await startAtLand(
    [{ kind: "pinDice", channel: "march", values: [6] }],
    "normal",
  );
  const mover = () => controller.seatView.snapshot.players[0];
  const pawn = host.querySelector(`[data-token-player="${mover().id}"]`)!;
  await act(async () => nextFrame());
  await time.advance(MARCH.maxSegMs);
  expect(liveBroadcast(rail)?.textContent).toContain("1/6");
  changeMotion("reduce");
  await time.settle();
  expect(pawn.getAttribute("data-pawn-tile")).toBe("9");
  expect(rail.textContent).toContain("6/6");
  expect(controller.fxBusy).toBe(false);
  changeMotion("no-preference");
  const accepted: string[] = [];
  controller.subscribeDiagnostics((event) => {
    if (event.kind === "command" && event.stage === "result" && event.outcome === "accepted")
      accepted.push(event.command);
  });
  click(TESTIDS.actionButton("buy"));
  await time.settle();
  await time.advance(MARCH.maxSegMs);
  expect(accepted).toEqual(["buyProperty"]);
  expect(mover().properties.filter(({ propertyId }) => propertyId === "prop-lushui")).toHaveLength(
    1,
  );
  expect(pawn.getAttribute("data-pawn-tile")).toBe("9");
});

it.each(["升级", "查阅"] as const)("行军途中首次点按%s立即落位，升级仅执行一次", async (action) => {
  const { controller, rail, time } = await startAtLand(
    [
      { kind: "grantProperty", seat: 0, propertyId: "prop-lushui", level: 1 },
      { kind: "pinDice", channel: "march", values: [6, 1] },
    ],
    "normal",
  );
  const id = controller.seatView.snapshot.players[0].id;
  const pawn = host.querySelector(`[data-token-player="${id}"]`)!;
  await act(async () => nextFrame());
  await time.advance(MARCH.maxSegMs);
  expect(liveBroadcast(rail)?.textContent).toContain("1/6");
  expect(pawn.getAttribute("data-pawn-tile")).toBeNull();
  const upgrade = TESTIDS.actionButton("upgrade");
  expect(button(upgrade).disabled).toBe(false);
  if (action === "查阅") {
    const values = Array.from(rail.querySelectorAll("button")).find(
      (b) => b.textContent === "各级数据",
    );
    if (values === undefined) throw new Error("城防升级缺少各级数据入口");
    act(() => values.click());
    expect(pawn.getAttribute("data-pawn-tile")).toBe("9");
    expect(rail.textContent).toContain("到达泸水");
  }
  click(upgrade);
  expect(pawn.getAttribute("data-pawn-tile")).toBe("9");
  await time.settle();
  await time.advance(MARCH.maxSegMs);
  expect(controller.seatView.snapshot.players[0].properties).toContainEqual(
    expect.objectContaining({ propertyId: "prop-lushui", level: 2 }),
  );
  expect(pawn.getAttribute("data-pawn-tile")).toBe("9");
});

for (const motion of ["no-preference", "reduce"]) {
  it.each(["寻宝", "结束出牌"])(`额外回合收到决定即能首次点按%s（${motion}）`, async (action) => {
    (window as unknown as HappyDomWindow).happyDOM.settings.device.prefersReducedMotion = motion;
    const { controller, time } = await startTurn(
      [
        { kind: "placePlayer", seat: 0, position: 13 },
        { kind: "grantProperty", seat: 1, propertyId: "prop-xianyang", level: 1 },
        { kind: "giveTreasure", seat: 1, treasures: [] },
        { kind: "grantProperty", seat: 0, propertyId: "prop-jieting", level: 1 },
        { kind: "giveJinnang", seat: 0, cards: ["挟天子以令诸侯", "急行令"] },
        { kind: "setJinnangPiles", deck: ["横征暴敛", "寻宝"], discard: [] },
        { kind: "pinDice", channel: "march", values: [2] },
      ],
      { seed: 67, capitalIndex: 7, seats: 4 },
    );
    setSnapPin(false);
    click(TESTIDS.jinnangCard("挟天子以令诸侯"));
    click(TESTIDS.actionbarPlay);
    await time.settle();
    expect(controller.seatView.snapshot.turnPhase).toBe("Roll");
    await time.advance(AUTO_ROLL_DELAY_MS + 1);
    const { snapshot, decisionOptions, decisionPoint } = controller.seatView;
    expect(snapshot).toMatchObject({
      activeIndex: 0,
      decisionOwner: 0,
      turnPhase: "AwaitingJinnang",
      lastMove: { from: 13, traversed: [14, 15], landIndex: 15 },
    });
    expect(decisionPoint).not.toBeNull();
    expect(decisionOptions?.kind).toBe("playJinnang");
    const pawnTile = () =>
      host
        .querySelector(`[data-token-player="${snapshot.players[0].id}"]`)
        ?.getAttribute("data-pawn-tile");
    expect(pawnTile()).toBe(motion === "reduce" ? "15" : null);
    // 途经街亭摸到寻宝，额外回合再摸横征暴敛。手牌架和席位条立即开放完整手牌。
    expect(button(TESTIDS.jinnangCard("横征暴敛")).getAttribute("data-hand-index")).toBe("2");
    expect(button(TESTIDS.seatLocate(0)).getAttribute("aria-label")).toContain("锦囊 3 张");
    const accepted: string[] = [];
    controller.subscribeDiagnostics((event) => {
      if (event.kind === "command" && event.stage === "result" && event.outcome === "accepted")
        accepted.push(event.command);
    });
    if (action === "寻宝") {
      const card = TESTIDS.jinnangCard("寻宝");
      click(card);
      expect(button(card).getAttribute("aria-pressed")).toBe("true");
      expect(pawnTile()).toBe("15");
      click(TESTIDS.actionbarPlay);
      await time.settle();
      expect(useNetStore.getState().lastEvents).toContainEqual(
        expect.objectContaining({ kind: "jinnangAnnounced", cardId: "寻宝", handIndex: 1 }),
      );
      click(TESTIDS.jinnangCard("急行令"));
      await time.advance(FX.marchArrivalMs + 1);
      expect(controller.seatView.jinnang?.selectedHandIndex).toBe(0);
    } else {
      click(TESTIDS.actionbarPass);
      await time.settle();
      expect(controller.seatView.snapshot.turnPhase).toBe("Roll");
    }
    expect(accepted).toEqual(["useJinnang"]);
    expect(pawnTile()).toBe("15");
  });
}

it("拦检优先应答，收起回播报，放行并完成珍宝交易后恢复珍宝页", async () => {
  const { controller, rail, viewport, time } = await startAtLand([
    { kind: "placePlayer", seat: 1, position: 13 },
    { kind: "grantProperty", seat: 1, propertyId: "prop-jieting", level: 1 },
    { kind: "grantProperty", seat: 0, propertyId: "prop-xianyang", level: 1 },
    { kind: "grantProperty", seat: 0, propertyId: "prop-liangzhou", level: 1 },
    { kind: "giveJinnang", seat: 0, cards: ["半路杀出", "横征暴敛"] },
    { kind: "giveJinnang", seat: 1, cards: [] },
    { kind: "setJinnangPiles", deck: ["识破诡计", "随机应变", "识破诡计"], discard: [] },
    { kind: "pinDice", channel: "march", values: [6, 3] },
  ]);
  const mover = controller.seatView.snapshot.players[1];
  const die = () => rail.querySelector('[aria-label="掷骰 3 点"]');
  setSnapPin(false);
  click(TESTIDS.actionButton("skip"));
  await time.settle();
  expect(controller.seatView.snapshot.turnPhase).toBe("AwaitingReaction");
  expect(button(TESTIDS.reactionDecline).disabled).toBe(false);
  expect(useFxStore.getState().marching.has(mover.id)).toBe(false);
  expect(useFxStore.getState().marchReadout).toMatchObject({
    stage: "inspection",
    walked: 2,
    totalSteps: 3,
    tileIndex: 15,
  });
  expect(die() === null).toBe(true);

  click(TESTIDS.reactionMinimize);
  const inspection = liveBroadcast(rail);
  expect(inspection?.textContent).toContain(mover.guohao);
  expect(inspection?.textContent).toContain("暂停于咸阳");
  expect(inspection?.textContent).toContain("待拦检 · 街亭 · 锦囊 +1");
  expect(rail.textContent).not.toContain("随机应变");
  expect(die()?.closest("[data-peek-scroll]")).toBeNull();
  using feed = measureBroadcast(viewport);
  const stopped = feed.rows().find((row) => row.textContent.includes("掷骰"));
  const stoppedTrigger = stopped?.querySelector("button");
  if (stopped === undefined || stoppedTrigger == null) throw new Error("拦检缺少原行军明细");
  const marchId = stopped.getAttribute("data-broadcast-action");
  const marchOffset = feed.offset(stopped);
  act(() => stoppedTrigger.click());
  expect(stoppedTrigger.getAttribute("aria-expanded")).toBe("true");

  click(TESTIDS.pileTreasures);
  viewport.scrollTop = 123;
  expect(liveBroadcast(rail)?.textContent).toContain("2/3");
  expect(die()?.closest("[data-peek-scroll]")).toBeNull();

  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
  expect(useFxStore.getState().marchReadout).toMatchObject({
    stage: "inspection",
    origin: map.board.positionOf(13),
    tileIndex: 15,
    passedDraws: [{ tileIndex: 14, count: 1 }],
  });
  click(TESTIDS.reactionEntry);
  expect(viewport.scrollTop).toBe(0);
  click(TESTIDS.reactionDecline);
  await time.settle();
  expect(controller.seatView.snapshot.players[1].position).toBe(16);
  expect(useFxStore.getState().marching.has(mover.id)).toBe(false);
  expect(rail.textContent).toContain(`${mover.guohao} 到达凉州`);
  expect(rail.textContent).toContain("街亭 · 锦囊 +1");
  expect(button(TESTIDS.treasureTradeSkip).disabled).toBe(false);
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
  expect(useFxStore.getState().marchArrival).toMatchObject({
    seat: 1,
    tileIndex: 16,
    origin: map.board.positionOf(13),
    lastRoad: [map.board.positionOf(15), map.board.positionOf(16)],
    walked: 3,
    totalSteps: 3,
    aligned: true,
  });

  const [treasure] = controller.seatView.snapshot.players[0].treasures;
  setSnapPin(true);
  click(TESTIDS.treasureTradeItem(treasure.id));
  click(TESTIDS.treasureTradeMode("fair"));
  click(TESTIDS.treasureTradeConfirm);
  await time.settle();
  await confirmRoundSkill(controller, time);
  expect(button(TESTIDS.pileTreasures).getAttribute("aria-pressed")).toBe("true");
  expect(viewport.scrollTop).toBe(123);
  expect(rail.textContent).not.toContain(`${mover.guohao} 到达凉州`);
  expect(viewport.querySelector(`[data-testid="${TESTIDS.citySettlement}"]`)).toBeNull();
  click(TESTIDS.pileTreasures);
  const broadcast = viewport.querySelector('[aria-label="最近回合播报"]');
  const trade = Array.from(broadcast?.querySelectorAll("button") ?? []).find((row) =>
    row.textContent.includes("珍宝成交"),
  );
  expect(trade?.textContent).toContain("凉州");
  expect(broadcast?.textContent).toContain("第 1 轮结算");
  const resumed = feed.rows().find((row) => row.getAttribute("data-broadcast-action") === marchId);
  if (resumed === undefined) throw new Error("续行缺少原行军回执");
  expect(resumed.textContent).toContain("到达凉州");
  expect(resumed.querySelector("button")?.getAttribute("aria-expanded")).toBe("true");
  expect(feed.offset(resumed)).toBe(marchOffset);
  expect(button(TESTIDS.actionbarPass).disabled).toBe(false);
  click(TESTIDS.actionbarPass);
  await time.settle();
  expect(controller.seatView.snapshot.turnPhase).toBe("Roll");
});

it("切到锦囊收到新行动后，回播报保留上一席行军的位置并可回到最新", async () => {
  const { controller, rail, viewport, time } = await startAtLand([
    { kind: "placePlayer", seat: 1, position: 16 },
    { kind: "grantProperty", seat: 0, propertyId: "prop-hangu", level: 1 },
    { kind: "giveTreasure", seat: 0, treasures: [] },
    { kind: "giveJinnang", seat: 0, cards: Array.from({ length: 36 }, () => "横征暴敛") },
    { kind: "giveJinnang", seat: 1, cards: [] },
    { kind: "setJinnangPiles", deck: ["识破诡计", "识破诡计"], discard: [] },
    { kind: "pinDice", channel: "march", values: [6, 1] },
  ]);
  const mover = controller.seatView.snapshot.players[1];
  setSnapPin(false);
  click(TESTIDS.actionButton("skip"));
  await time.settle();
  await confirmRoundSkill(controller, time);
  expect(controller.seatView.snapshot).toMatchObject({
    activeIndex: 0,
    turnPhase: "AwaitingJinnang",
  });
  expect(liveBroadcast(rail)?.textContent).toContain(mover.guohao);
  expect(liveBroadcast(rail)?.textContent).toContain("正在行军");
  expect(button(TESTIDS.jinnangToggle).getAttribute("aria-pressed")).toBe("true");
  expect(viewport.querySelector('[aria-label$="第 36 张"]')).not.toBeNull();
  expect(viewport.contains(button(TESTIDS.actionbarPass))).toBe(false);
  expect(button(TESTIDS.actionbarPass).disabled).toBe(false);
  click(TESTIDS.jinnangToggle);

  await act(async () => nextFrame());
  await time.advance(MARCH.maxSegMs);
  expect(viewport.querySelector('[aria-label="最近回合播报"]')?.textContent).toContain(
    "到达函谷关",
  );
  using feed = measureBroadcast(viewport);
  const arrival = feed.rows().find((row) => row.textContent.includes("到达函谷关"));
  if (arrival === undefined) throw new Error("播报缺少已收到的行军抵达");
  const id = arrival.getAttribute("data-broadcast-action");
  feed.scroll(feed.offset(arrival) + 7);
  expect(feed.offset(arrival)).toBe(-7);

  click(TESTIDS.jinnangToggle);
  click(TESTIDS.jinnangCard("横征暴敛"));
  click(TESTIDS.actionbarPlay);
  await time.settle();
  click(TESTIDS.jinnangToggle);
  const restored = () => {
    const row = feed.rows().find((entry) => entry.getAttribute("data-broadcast-action") === id);
    if (row === undefined) throw new Error("原行军仍在最近回合窗口内");
    return row;
  };
  expect(feed.rows()[0].textContent).toContain("横征暴敛");
  expect(feed.offset(restored())).toBe(-7);

  const city = host.querySelector(TESTIDS.city(3));
  if (city === null) throw new Error("快查缺少辽东城格");
  act(() => city.dispatchEvent(new MouseEvent("click", { bubbles: true })));
  expect(
    viewport.querySelector(`[data-testid="${SCROLL_TESTIDS.tileDetailScroll}"]`),
  ).not.toBeNull();
  feed.scroll(31);
  click(SCROLL_TESTIDS.scrollClose);
  act(() => viewport.dispatchEvent(new Event("scroll")));
  expect(feed.offset(restored())).toBe(-7);

  click(TESTIDS.broadcastLatest);
  expect(viewport.scrollTop).toBe(0);
  expect(rail.querySelector(`[data-testid="${TESTIDS.broadcastLatest}"]`)).toBeNull();
  expect(button(TESTIDS.actionbarPass).disabled).toBe(false);
  click(TESTIDS.jinnangToggle);
  click(TESTIDS.actionbarPass);
  await time.settle();
  expect(controller.seatView.snapshot.turnPhase).toBe("Roll");
  expect(button(TESTIDS.jinnangToggle).getAttribute("aria-pressed")).toBe("true");
});

it("上席行军期间寻宝并草选下一张牌，行军结束后不补飞或补印", async () => {
  const { controller, rail, time } = await startAtLand([
    { kind: "placePlayer", seat: 1, position: 16 },
    { kind: "grantProperty", seat: 0, propertyId: "prop-hangu", level: 1 },
    { kind: "giveTreasure", seat: 0, treasures: [] },
    { kind: "giveJinnang", seat: 0, cards: ["寻宝", "急行令"] },
    { kind: "giveJinnang", seat: 1, cards: [] },
    { kind: "setJinnangPiles", deck: ["识破诡计", "识破诡计"], discard: [] },
    { kind: "pinDice", channel: "march", values: [6, 1] },
  ]);
  setSnapPin(false);
  click(TESTIDS.actionButton("skip"));
  await time.settle();
  await confirmRoundSkill(controller, time);
  expect(liveBroadcast(rail)?.textContent).toContain("正在行军");
  click(TESTIDS.jinnangCard("寻宝"));
  click(TESTIDS.actionbarPlay);
  await time.settle();
  const notice = () =>
    host.querySelector(`[data-testid="${TESTIDS.treasureExploration}"]`)?.textContent;
  expect(notice()).toContain("获得珍宝");
  click(TESTIDS.jinnangCard("急行令"));
  await act(async () => nextFrame());
  await time.advance(MARCH.maxSegMs);
  expect(controller.fxBusy).toBe(false);
  expect(notice()).toContain("获得珍宝");
  expect(document.querySelector(`[data-testid="${TESTIDS.treasureFlight(0)}"]`) !== null).toBe(
    false,
  );
  expect(document.querySelector(`[data-testid="${TESTIDS.fxSeal("得")}"]`) !== null).toBe(false);
});

it("定位本席时，前一席途经摸牌和驻跸仍按行军进度揭晓，退场后可查阅回执", async () => {
  const { controller, rail, viewport, time } = await startAtLand([
    { kind: "placePlayer", seat: 1, position: 27 },
    { kind: "grantProperty", seat: 1, propertyId: "prop-changan", level: 1 },
    { kind: "giveJinnang", seat: 0, cards: ["横征暴敛"] },
    { kind: "giveJinnang", seat: 1, cards: [] },
    { kind: "setJinnangPiles", deck: ["识破诡计", "随机应变", "识破诡计"], discard: [] },
    { kind: "pinDice", channel: "march", values: [6, 3, 2] },
  ]);
  const mover = controller.seatView.snapshot.players[1];
  click(TESTIDS.seatLocate(0));
  const sounds = recordAudio();
  setSnapPin(false);
  click(TESTIDS.actionButton("skip"));
  await time.settle();
  await confirmRoundSkill(controller, time);
  expect(controller.seatView.snapshot).toMatchObject({
    activeIndex: 0,
    turnPhase: "AwaitingJinnang",
  });
  const pass = button(TESTIDS.actionbarPass);
  expect(pass.disabled).toBe(false);
  const seatLabel = () => button(TESTIDS.seatLocate(1)).getAttribute("aria-label");
  expect(seatLabel()).toContain(`现金 ${mover.cash} 两`);
  expect(seatLabel()).toContain("锦囊 1 张");
  expect(sounds).toContain("diceLand");

  await act(async () => nextFrame());
  await time.advance(MARCH.maxSegMs);
  expect(liveBroadcast(rail)?.textContent).toContain("长安 · 锦囊 +1");
  expect(useFxStore.getState().marchReadout).toMatchObject({ departureDraw: { count: 1 } });
  expect(sounds).not.toContain("jinnangDraw");
  expect(seatLabel()).toContain("锦囊 2 张");

  click(TESTIDS.jinnangToggle);
  using feed = measureBroadcast(viewport, rail);
  using resize = observeBroadcastResize(viewport);
  const history = viewport.querySelector('[aria-label="最近回合播报"]');
  expect(history?.textContent).not.toContain("驻跸晋阳");
  await time.advance(MARCH.maxSegMs);
  const arrival = Array.from(history?.querySelectorAll("button") ?? []).find((row) =>
    row.textContent.includes("驻跸晋阳"),
  );
  if (arrival === undefined) throw new Error("播报缺少可展开的驻跸回执");
  expect(arrival.textContent).toContain(mover.guohao);
  expect(arrival.textContent).toContain("2/3");
  expect(seatLabel()).toContain("锦囊 3 张");
  expect(seatLabel()).toContain(`现金 ${mover.cash} 两`);
  const supply = document.querySelector(`[data-testid="${TESTIDS.cashFly(1)}"]`);
  if (supply === null) throw new Error("回都缺少补给铜钱");
  await act(async () => {
    supply.dispatchEvent(new Event("animationend", { bubbles: true }));
  });
  const received = controller.seatView.snapshot.players[1].cash;
  expect(received).toBe(5244);
  expect(host.querySelector(`[data-testid="${TESTIDS.seatCash(1)}"]`)?.textContent).toBe("5100");
  await time.advance(FX.cashBumpMs);
  expect(host.querySelector(`[data-testid="${TESTIDS.seatCash(1)}"]`)?.textContent).toBe(
    String(received),
  );
  const row = arrival.closest("li[data-broadcast-action]");
  if (!(row instanceof HTMLElement)) throw new Error("缺少驻跸播报行");
  feed.scroll(feed.offset(row) - 48);
  act(() => arrival.click());
  expect(feed.offset(row)).toBe(48);

  await time.advance(MARCH.maxSegMs);
  expect(liveBroadcast(rail)?.textContent).toBe("");
  resize.notify();
  expect(feed.offset(row)).toBe(48);
  expect(pass.disabled).toBe(false);
  const receipt = document.getElementById(arrival.getAttribute("aria-controls")!);
  expect(receipt?.textContent).toContain("主骰 · 3 点");
  expect(receipt?.textContent).toContain("长安 · 途经己城 · 锦囊 +1");
  expect(receipt?.textContent).toContain("都城补给");

  await time.advance(FX.marchArrivalMs + 1);
  expect(liveBroadcast(rail)?.textContent).toBe("");
  expect(receipt?.isConnected).toBe(true);

  click(TESTIDS.actionbarPass);
  await time.settle();
  expect(liveBroadcast(rail)?.textContent).toContain("自动掷骰行军");
  resize.notify();
  expect(feed.offset(row)).toBe(48);
  expect(arrival.getAttribute("aria-expanded")).toBe("true");
  await time.advance(AUTO_ROLL_DELAY_MS + 1);
  expect(rail.textContent).toContain("正在行军");
});

it("已展开的播报随回合到期后，停在最近的留存动作", async () => {
  const { controller, viewport, time } = await startAtLand([
    { kind: "placePlayer", seat: 1, position: 27 },
    { kind: "grantProperty", seat: 1, propertyId: "prop-changan", level: 1 },
    { kind: "setCash", seat: 0, cash: 6000 },
    { kind: "giveJinnang", seat: 0, cards: ["横征暴敛"] },
    { kind: "giveJinnang", seat: 1, cards: [] },
    { kind: "setJinnangPiles", deck: ["识破诡计", "随机应变", "识破诡计"], discard: [] },
    { kind: "pinDice", channel: "march", values: [6, 3, 1] },
  ]);
  click(TESTIDS.actionButton("skip"));
  await time.settle();
  await confirmRoundSkill(controller, time);
  expect(controller.seatView.snapshot.turnNumber).toBe(3);
  click(TESTIDS.jinnangToggle);
  using feed = measureBroadcast(viewport);
  const expiring = feed.rows().find((row) => row.textContent.includes("到达泸水"));
  const nearest = viewport.querySelector('ol[aria-label="第 2 回合"] > li:last-child');
  const expand = expiring?.querySelector("button");
  if (expiring === undefined || nearest === null || expand == null)
    throw new Error("播报缺少跨回合的可读行军");
  expect(nearest.textContent).toContain("摸锦囊");
  const nearestId = nearest.getAttribute("data-broadcast-action");
  feed.scroll(feed.offset(expiring) - 58);
  act(() => expand.click());
  expect(expand.getAttribute("aria-expanded")).toBe("true");
  expect(feed.offset(expiring)).toBe(58);
  act(() => viewport.dispatchEvent(new Event("scroll")));

  click(TESTIDS.actionbarPass);
  await time.settle();
  await time.advance(AUTO_ROLL_DELAY_MS + 1);
  expect(controller.seatView.snapshot.turnPhase).toBe("AwaitingDecision");
  click(TESTIDS.actionButton("skip"));
  await time.settle();
  expect(controller.seatView.snapshot.turnNumber).toBe(4);
  expect(controller.seatView.snapshot.turnPhase).toBe("AwaitingRoundSkillDraft");
  click(TESTIDS.modalMinimize);
  await time.settle();
  expect(feed.rows().some((row) => row.textContent.includes("到达泸水"))).toBe(false);
  const retained = feed
    .rows()
    .find((row) => row.getAttribute("data-broadcast-action") === nearestId);
  if (retained === undefined) throw new Error("第 2 回合的摸锦囊仍在最近回合窗口内");
  expect(feed.offset(retained)).toBe(58);
});
