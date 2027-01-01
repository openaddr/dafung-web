// 行军、拦检和行动交接都经生产单机房间、JSON 帧与座位控制器。
import { afterAll, afterEach, aroundEach, beforeAll, expect, it } from "bun:test";
import { setAudio } from "@app/fx/audio";
import { setSnapPin } from "@app/fx/catchup";
import { useFxStore } from "@app/fx/fxStore";
import { resetFxOrchestration } from "@app/fx/orchestrator";
import {
  cardImpactMs,
  PUBLIC_CARDS,
  CITY_STRIKE,
  E2E_DEBUG_BRIDGE_KEY,
  FX,
  MARCH,
  nextFrame,
} from "@app/fx/timings";
import type { WorkerClock } from "@app/net/worker-clock";
import { SCROLL_TESTIDS } from "@app/screens/game/scroll/testids";
import { TESTIDS } from "@app/screens/game/testids";
import { useGameStore } from "@app/store/gameStore";
import { useNetStore } from "@app/store/netStore";
import { loadMap } from "@dafung/core/engine/board-loader";
import { skillOptionId } from "@dafung/core/engine/choices";
import { formatMoney } from "@dafung/core/engine/money";
import type { PlantOp } from "@dafung/core/engine/planter";
import { AUTO_ROLL_DELAY_MS, BOT_STEP_MS } from "@dafung/core/engine/timings";
import type { Window as HappyDomWindow } from "happy-dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import rawMap from "../../packages/core/maps/guanzhong.json";
import { measureBroadcast } from "./broadcast-viewport";
import { installControlledClock } from "./controlled-clock";
import { changeMotion, ensureHappyDom, releaseHappyDom } from "./happy-dom-register";
import { recordAudio } from "./record-audio";
import { withIndexedDb } from "../infra/indexed-db";

aroundEach(withIndexedDb);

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
let clock: ReturnType<typeof installControlledClock> | undefined;
let root: Root | undefined;
let host: HTMLDivElement;

beforeAll(async () => {
  ensureHappyDom();
  Object.defineProperty(SVGSVGElement.prototype, "clientWidth", {
    configurable: true,
    get: () => 844,
  });
  Object.defineProperty(SVGSVGElement.prototype, "clientHeight", {
    configurable: true,
    get: () => 390,
  });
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
  await Bun.sleep(0);
});

afterAll(releaseHappyDom);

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

function marchSupply() {
  return host.querySelector("#bv-tokens [data-supply]")?.getAttribute("data-supply");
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
  seed: number,
  seats: number,
  {
    capitalId,
    botStepMs = 0,
    withBroadcast = false,
  }: { capitalId?: string; botStepMs?: number; withBroadcast?: boolean } = {},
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
      botStepMs,
    },
    roomClock,
  );
  setController(controller);
  host = document.createElement("div");
  document.body.append(host);
  const mounted = createRoot(host);
  root = mounted;
  act(() => mounted.render(<GameScreen withBroadcast={withBroadcast} />));
  const rail = host.querySelector<HTMLElement>('aside[aria-label="对局操作"]');
  const viewport = rail?.querySelector<HTMLElement>("[data-peek-scroll]");
  const { tileIndex: capitalIndex } = controller.seatView.capital!.options.find(
    ({ available, propertyId }) =>
      available &&
      (capitalId ? propertyId === capitalId : map.catalog.get(propertyId)!.tier === "县"),
  )!;
  const capital = host.querySelector(TESTIDS.city(capitalIndex));
  if (!rail || !viewport || !capital) throw new Error("缺少右栏或选都场景");

  act(() => capital.dispatchEvent(new MouseEvent("click", { bubbles: true })));
  click(TESTIDS.confirmCapitalOk);
  await time.settle();
  if (botStepMs > 0) {
    for (let i = 1; i < seats; i++) await time.advance(botStepMs);
  }
  const plant = (ops: readonly PlantOp[]) =>
    act(() => {
      for (const op of ops) controller.plantForDebug(op);
    });
  return { controller, rail, viewport, time, plant, capital: map.board.at(capitalIndex) };
}

/** 前三席行动后，挑一段仍无主的路线，第一、二步都是县城。 */
async function startLastSeat() {
  const turn = await startTurn(136, 4);
  // 首席冲车指向本席都城，先打出识破。前三席避开本席都城，留出临淄、辽东。
  turn.plant([{ kind: "pinDice", channel: "march", values: [1, 1, 3] }]);
  click(TESTIDS.reactionConfirm);
  await turn.time.settle();
  expect(turn.controller.seatView.snapshot).toMatchObject({
    activeIndex: 0,
    turnNumber: 4,
    turnPhase: "AwaitingJinnang",
  });
  const owned = new Set(
    turn.controller.seatView.snapshot.players.flatMap((p) => p.properties.map((h) => h.propertyId)),
  );
  const start = map.board.tiles.find(({ index }) =>
    [1, 2].every((step) => {
      const { propertyId } = map.board.at(index + step);
      return !owned.has(propertyId) && map.catalog.get(propertyId)!.tier === "县";
    }),
  );
  if (!start) throw new Error("缺少可连续到达的两座无主县城");
  return {
    ...turn,
    start,
    first: map.board.at(start.index + 1),
    second: map.board.at(start.index + 2),
  };
}

async function startSixStepTurn({ withBroadcast = false } = {}) {
  const turn = await startTurn(2, 2, { withBroadcast });
  const { controller, time, plant, capital } = turn;
  const landing = map.board.at(capital.index + 6);
  const home = map.board.at(controller.seatView.snapshot.players[1].capitalIndex);
  const roll = async (ops: readonly PlantOp[], playback: "snap" | "normal" = "snap") => {
    plant(ops);
    setSnapPin(playback === "snap");
    if (controller.seatView.snapshot.turnPhase === "AwaitingJinnang") click(TESTIDS.actionbarPass);
    await time.settle();
    expect(controller.seatView.snapshot.turnPhase).toBe("Roll");
    await time.advance(AUTO_ROLL_DELAY_MS + 1);
    expect(controller.seatView.snapshot.turnPhase).toBe("AwaitingDecision");
  };
  return { ...turn, landing, home, roll };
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

/** 攻陷前方第二座县城。掷 1 购地，掷 2 到刚接手的城升级。 */
async function rollAfterConquest(attack: "冲车" | "火攻", steps: number) {
  const cards: PlantOp[] =
    attack === "火攻"
      ? [
          { kind: "giveJinnang", seat: 0, cards: [] },
          { kind: "armHeldSkill", seat: 0, skillId: "huogong" },
        ]
      : [{ kind: "giveJinnang", seat: 0, cards: [attack] }];
  const { controller, rail, time, plant, start, first, second } = await startLastSeat();
  plant([
    { kind: "grantProperty", seat: 1, propertyId: second.propertyId, level: 1 },
    { kind: "setDefense", seat: 1, propertyId: second.propertyId, defense: 1 },
    { kind: "placePlayer", seat: 1, position: second.index },
    { kind: "placePlayer", seat: 0, position: start.index },
    // 攻陷前还差 50 两才能购地，报价和可用状态须计入未抵达的奖励。
    { kind: "setCash", seat: 0, cash: 1450 },
    ...cards,
    { kind: "giveJinnang", seat: 1, cards: [] },
    { kind: "pinDice", channel: "march", values: [steps] },
  ]);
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
    controller.dispatchIntent({ type: "toggleTarget", id: second.index });
    controller.dispatchIntent({ type: "confirm" });
  });
  await time.settle();
  expect(controller.seatView.snapshot.turnPhase).toBe("Roll");
  const cash = () => host.querySelector(`[data-testid="${TESTIDS.seatCash(0)}"]`)!.textContent;
  const received = controller.seatView.snapshot.players[0].cash;
  const strikeAt = performance.now();
  for (const duration of [
    CITY_STRIKE.source(false, attack),
    CITY_STRIKE.card(false, attack),
    CITY_STRIKE.line(false, attack),
    CITY_STRIKE.breachMs,
  ])
    await time.advance(duration);
  const vacated = performance.now();
  expect(useFxStore.getState().strike.frame?.stage).toBe("vacated");
  await time.advance(strikeAt + AUTO_ROLL_DELAY_MS + 1 - vacated);
  expect(rail.textContent).toContain(`0/${steps}`);
  expect(sounds).toContain("diceLand");
  expect(cash()).toBe("1450");
  return { controller, rail, time, sounds, received, cash, vacated, first, second };
}

it("冲车攻陷后自动掷骰，异城购地按实收报价，易主和飞钱继续", async () => {
  const { controller, rail, time, sounds, received, cash, vacated, first, second } =
    await rollAfterConquest("冲车", 1);
  const turn = controller.seatView.snapshot.turnNumber;
  expect(button(TESTIDS.actionButton("buy")).disabled).toBe(false);
  expect(rail.textContent).toContain(`购后余银${received - 1500} 两`);
  // 定位驻留棋子。屋面仍在交接时，不能按副本提前报出新城主。
  click(TESTIDS.seatLocate(1));
  const location = host.querySelector('#board-wrap [role="status"]')!;
  const former = controller.seatView.snapshot.players[1].guohao;
  const city = host.querySelector(TESTIDS.city(second.index))!;
  expect(location.textContent).toBe(`${former}在${second.name} · 城主为${former}`);
  expect(city.getAttribute("aria-description")).toContain("当前所选席位名下城池");
  await time.advance(vacated + CITY_STRIKE.vacateMs - performance.now());
  expect(location.textContent).toBe(`${former}在${second.name} · 城主为魏`);
  expect(city.getAttribute("aria-description")).toContain("魏持有");
  expect(city.getAttribute("aria-description")).not.toContain("当前所选席位名下城池");
  await act(async () => nextFrame());
  await time.frames(CITY_STRIKE.takeoverMs);
  expect(rail.textContent).toContain(first.name);
  expect(cash()).toBe("1450");
  const coin = document.querySelector(`[data-testid="${TESTIDS.cashFly(0)}"]`)!;
  act(() => {
    coin.dispatchEvent(new Event("animationend", { bubbles: true }));
  });
  await time.settle();
  expect(button(TESTIDS.seatLocate(0)).getAttribute("aria-label")).toContain(`现金 ${received} 两`);
  expect(host.querySelector(`[data-testid="${TESTIDS.seatSelf}"]`)!.textContent).toContain(
    "+230 两",
  );
  expect(city.getAttribute("aria-description")).not.toContain("守城收益");
  expect(sounds.filter((sound) => sound === "coin")).toHaveLength(1);
  click(TESTIDS.actionButton("buy"));
  await time.settle();
  // 本席是末席，购地还会触发轮末守城收益。逐笔核对本回合两座城的收支。
  const actions = controller.publicActions
    .getState()
    .find((g) => g.kind === "turn" && g.turn === turn)!.actions;
  const cities = actions.flatMap((action) => action.receipts.filter((row) => row.kind === "city"));
  expect(cities.map((row) => [row.tileIndex, row.cash.map((c) => c.amount)])).toEqual([
    [first.index, [-1500]],
    [second.index, [5, 75, 150]],
  ]);
  // 攻陷的县城归新主，和刚买的县城一起产出，前一笔攻城实收不算在内。
  expect(host.querySelector(`[data-testid="${TESTIDS.seatSelf}"]`)!.textContent).toContain(
    "+150 两",
  );
  for (const tile of [first, second])
    expect(
      host.querySelector(TESTIDS.city(tile.index))!.getAttribute("aria-description"),
    ).toContain("魏 · 1 级守城收益 +75 两");
});

it("火攻攻陷后自动掷骰到同城，首次升级交还棋子和归属，不补播攻陷", async () => {
  const { controller, time, sounds, received, cash, second } = await rollAfterConquest("火攻", 2);
  const player = () => controller.seatView.snapshot.players[0];
  const pawn = host.querySelector(`[data-token-player="${player().id}"]`)!;
  const accepted: string[] = [];
  controller.subscribeDiagnostics((event) => {
    if (event.kind === "command" && event.stage === "result" && event.outcome === "accepted")
      accepted.push(event.command);
  });
  click(TESTIDS.actionButton("upgrade"));
  expect(pawn.getAttribute("data-pawn-tile")).toBe(String(second.index));
  expect(
    host.querySelector(TESTIDS.city(second.index))!.getAttribute("aria-description"),
  ).toContain("魏持有");
  expect(cash()).toBe(String(received));
  await time.settle();
  await time.advance(CITY_STRIKE.vacateMs + CITY_STRIKE.takeoverMs);
  expect(accepted).toEqual(["upgradeProperty"]);
  expect(player().properties).toContainEqual(
    expect.objectContaining({ propertyId: second.propertyId, level: 2 }),
  );
  expect(sounds).not.toContain("cityConquest");
  expect(useFxStore.getState().cashFlies).toHaveLength(0);
});

it("沙盘定位跟随已走城格，行军中切席或取消定位都不跳步", async () => {
  const { controller, rail, time, capital, landing, plant } = await startSixStepTurn();
  const first = map.board.at(capital.index + 1);
  const own = map.board.at(capital.index + 3);
  plant([
    { kind: "grantProperty", seat: 0, propertyId: own.propertyId, level: 1 },
    { kind: "pinDice", channel: "march", values: [6] },
  ]);
  setSnapPin(false);
  if (controller.seatView.snapshot.turnPhase === "AwaitingJinnang") click(TESTIDS.actionbarPass);
  await time.settle();
  click(TESTIDS.seatLocate(0));
  const sounds = recordAudio();
  await time.advance(AUTO_ROLL_DELAY_MS + 1);
  const location = host.querySelector('#board-wrap [role="status"]')!;
  expect(liveBroadcast(rail)?.textContent).toBeUndefined();
  expect(rail.querySelector('[aria-label="已走 0 格，计划 6 格"]')).not.toBeNull();
  expect(location.textContent).toBe(`魏在${capital.name} · 城主为魏`);
  expect(sounds).toContain("diceLand");
  await act(async () => nextFrame());
  expect(location.textContent).toBe(`魏在${capital.name} · 城主为魏`);
  for (const step of [1, 2, 3, 4, 5, 6]) {
    await time.frames(MARCH.maxSegMs);
    expect(rail.textContent).toContain(`${step}/6`);
    if (step === 1) {
      expect(location.textContent).toBe(`魏经过${first.name}`);
      expect(
        host.querySelector(TESTIDS.city(first.index))?.hasAttribute("data-city-seat-location"),
      ).toBe(true);
      click(TESTIDS.seatLocate(1));
    }
    if (step === 2) {
      click(TESTIDS.seatLocateCancel);
      expect(location.textContent).toBe("");
    }
    if (step === 3) {
      // 右栏已给出购地选项，沙盘上的在途国号也应能定位，余下三格仍逐格走完。
      const pawn = host.querySelector<HTMLButtonElement>(
        `[data-token-player="${controller.seatView.snapshot.players[0].id}"] button[aria-label="沙盘定位 · 魏"]`,
      );
      if (!pawn) throw new Error("购地抉择期间在途棋子缺少定位入口");
      act(() => pawn.click());
      expect(location.textContent).toBe(`魏经过${own.name}`);
    }
  }
  expect(location.textContent).toBe(`魏在${landing.name}`);
  expect(sounds).not.toContain("jinnangDraw");
});

it("长停后点左席或在途国号按可见步定位", async () => {
  const { time, rail, capital, roll } = await startSixStepTurn();
  const own = map.board.at(capital.index + 2);
  await roll(
    [
      { kind: "giveJinnang", seat: 0, cards: ["识破诡计"] },
      { kind: "grantProperty", seat: 0, propertyId: own.propertyId, level: 1 },
      { kind: "pinDice", channel: "march", values: [6] },
    ],
    "normal",
  );
  await act(nextFrame);
  const pawn = host.querySelector<HTMLElement>(".bv-token-marching")!;
  const [travel] = pawn.getAnimations();
  const route = travel.effect as KeyframeEffect;
  for (const step of [2, 5]) {
    const at = route.getKeyframes()[step].computedOffset * Number(route.getTiming().duration);
    await time.frames(Math.ceil(at) - Number(travel.currentTime));
    await time.advance(1319, { stalled: true });
    await act(nextFrame);
    if (step === 2) click(TESTIDS.seatLocate(0));
    else act(() => pawn.querySelector("button")!.click());
    const tile = map.board.at(capital.index + step);
    const location = host.querySelector("#bv-seat-location")!;
    expect(location.textContent).toBe(`魏经过${tile.name}`);
    // 临时打开的定位框和城名直接接上棋子的当前帧。
    const name = location.querySelector('[data-steps][aria-hidden="true"]')?.getAnimations()[0];
    const outline = host.querySelector(".bv-march-location")?.getAnimations()[0];
    for (const marker of [name, outline]) {
      expect(marker?.currentTime).toBe(travel.currentTime);
      expect((marker!.effect as KeyframeEffect).getKeyframes()[step].computedOffset).toBe(
        route.getKeyframes()[step].computedOffset,
      );
    }
    expect(
      host.querySelector(TESTIDS.city(tile.index))!.hasAttribute("data-city-seat-location"),
    ).toBe(true);
    expect(rail.textContent).toContain(`${step}/6`);
    click(TESTIDS.seatLocateCancel);
  }
  await time.frames(6 * MARCH.maxSegMs);
  expect(button(TESTIDS.seatLocate(0)).getAttribute("aria-label")).toContain("锦囊 1 张");
});

it("掷骰前可查急行千里和八面威风，双箭只累加已出急行令，结束出牌后按合计行军", async () => {
  const { rail, time, plant } = await startSixStepTurn({ withBroadcast: true });
  plant([
    { kind: "armPhase", activeIndex: 0, turnPhase: "AwaitingJinnang", round: 8, turnNumber: 15 },
    { kind: "armFirstTrend", name: "急行千里" },
    { kind: "armHeldSkill", seat: 0, skillId: "yingzi" },
    { kind: "giveJinnang", seat: 0, cards: ["急行令", "急行令", "寻宝"] },
    { kind: "pinDice", channel: "march", values: [2] },
  ]);
  click(TESTIDS.pileBroadcast);
  expect(liveBroadcast(rail)?.textContent).toMatch(/急行千里\+1/);
  expect(host.querySelector(".seat-order")).toBeNull();
  click(TESTIDS.jinnangToggle);
  const plan = () => rail.querySelector('[aria-label="行军准备"]')?.textContent;
  expect(plan()).toMatch(/八面威风.*1–8.*行军时.*急行千里\+1/);
  expect(plan()).not.toContain("急行令");
  expect(rail.querySelector('[aria-label^="掷骰 "]')).toBeNull();
  setSnapPin(false);
  const sounds = recordAudio();
  const boardCard = () =>
    host.querySelector(".board-area .public-card-table")?.getAttribute("aria-label");
  for (const [played, steps] of [2, 4].entries()) {
    click(TESTIDS.jinnangCard("急行令"));
    expect(sounds).toHaveLength(played);
    click(TESTIDS.actionbarPlay);
    await time.settle();
    expect(liveBroadcast(rail)?.textContent).toBeUndefined();
    expect(boardCard()).toContain("急行令");
    await time.frames(cardImpactMs(true) + PUBLIC_CARDS.enterMs + PUBLIC_CARDS.readMs);
    click(TESTIDS.pileTreasures);
    expect(boardCard()).toContain("急行令");
    expect(plan()).toContain(`急行令+${steps}`);
    click(TESTIDS.pileBroadcast);
    expect(liveBroadcast(rail)?.textContent).toContain(`急行令+${steps}`);
    expect(host.querySelector(".seat-order")?.textContent).toBe(`+${steps}`);
    click(TESTIDS.jinnangToggle);
  }
  click(TESTIDS.actionbarPass);
  await time.settle();
  expect(liveBroadcast(rail)?.textContent).toBeUndefined();
  expect(button(TESTIDS.jinnangToggle).getAttribute("aria-selected")).toBe("true");
  await time.advance(AUTO_ROLL_DELAY_MS + 1);
  await act(nextFrame);
  expect(plan()).toBeUndefined();
  expect(rail.textContent).toMatch(/骰 2\+5.*0\/7/);
  expect(sounds).toEqual(["marchBonus", "marchBonus", "stamp", "diceLand"]);
  expect(rail.textContent).toMatch(/急行令\+4.*急行千里\+1/);
  expect(button(TESTIDS.actionButton("skip")).disabled).toBe(false);
  changeMotion("reduce");
  await time.settle();
  expect(rail.textContent).toMatch(/骰 2\+5.*7\/7.*急行令\+4.*急行千里\+1/);
});

it("旁观洛阳至卧龙岗，走完五格才揭晓购地、城数与扣款", async () => {
  const { controller, rail, time, plant } = await startTurn(50, 6);
  const landing = map.board.at(13);
  plant([
    { kind: "placePlayer", seat: 0, position: 6 },
    { kind: "setCash", seat: 0, cash: 1000 },
    { kind: "placePlayer", seat: 1, position: 8 },
    { kind: "setCash", seat: 1, cash: 3500 },
    { kind: "giveJinnang", seat: 1, cards: [] },
    ...[2, 3, 4, 5].flatMap<PlantOp>((seat) => [
      { kind: "giveJinnang", seat, cards: [] },
      { kind: "placePlayer", seat, position: 10 },
      { kind: "setCash", seat, cash: 1000 },
    ]),
    { kind: "setJinnangPiles", deck: Array(5).fill("识破诡计"), discard: [] },
    { kind: "pinDice", channel: "march", values: [1, 5, 1, 1, 1, 1] },
  ]);
  setSnapPin(false);
  if (controller.seatView.snapshot.turnPhase === "AwaitingJinnang") click(TESTIDS.actionbarPass);
  await time.settle();
  await time.advance(AUTO_ROLL_DELAY_MS + 1);
  const mover = controller.seatView.snapshot.players[1];
  // 房间已推进到轮末，连购入后的守城收益都已送达。
  expect(mover.cash).toBe(2075);
  await act(nextFrame);
  await time.frames(MARCH.maxSegMs);
  await act(nextFrame);
  for (let step = 1; step <= 4; step++) {
    await time.frames(MARCH.maxSegMs);
    expect(rail.textContent).not.toContain("正在行军");
    expect(useFxStore.getState().marchReadout).toMatchObject({
      seat: 1,
      stage: "moving",
      walked: step,
      totalSteps: 5,
    });
  }
  const assets = () => button(TESTIDS.seatLocate(1)).getAttribute("aria-label");
  const city = () =>
    host.querySelector(TESTIDS.city(landing.index))!.getAttribute("aria-description");
  expect(assets()).toContain("现金 3500 两，城池 1 座");
  expect(city()).toContain("无主");
  await time.frames(MARCH.maxSegMs);
  expect(assets()).toContain("现金 2000 两，城池 2 座");
  expect(city()).toContain(`${mover.guohao}持有`);
  for (let seat = 2; seat < 6; seat++) {
    await act(nextFrame);
    await time.frames(MARCH.maxSegMs);
  }
  expect(assets()).toContain("现金 2075 两，城池 2 座");
});

it.each([
  ["锦囊页提前", 11, 11, 0],
  ["播报页到达后", 21, 20, 6],
] as const)(
  "%s升级汉中，下一席行军期间仍可对照防御和护盾",
  async (mode, defense, after, shield) => {
    const early = mode === "锦囊页提前";
    const { controller, rail, time, plant, viewport } = await startTurn(38, 6, {
      capitalId: "prop-xianyang",
      botStepMs: BOT_STEP_MS,
      withBroadcast: true,
    });
    plant([
      { kind: "placePlayer", seat: 0, position: 6 },
      { kind: "grantProperty", seat: 0, propertyId: "prop-hanzhong", level: 2 },
      { kind: "setDefense", seat: 0, propertyId: "prop-hanzhong", defense },
      { kind: "giveJinnang", seat: 0, cards: ["冲车", "投石", "布防"] },
      { kind: "armPhase", activeIndex: 0, turnPhase: "AwaitingJinnang" },
      { kind: "giveJinnang", seat: 1, cards: [] },
      { kind: "setJinnangPiles", deck: ["识破诡计", "识破诡计"], discard: [] },
      { kind: "pinDice", channel: "march", values: [5, 6] },
    ]);
    click(TESTIDS.pileBroadcast);
    click(TESTIDS.jinnangToggle);
    if (shield > 0) {
      click(TESTIDS.jinnangCard("布防"));
      click(TESTIDS.actionbarPlay);
      await time.settle();
      act(() => {
        controller.dispatchIntent({ type: "toggleTarget", id: 11 });
        controller.dispatchIntent({ type: "confirm" });
      });
      await time.settle();
    }
    const tab = early ? TESTIDS.jinnangToggle : TESTIDS.pileBroadcast;
    if (!early) click(tab);
    setSnapPin(false);
    click(TESTIDS.actionbarPass);
    await time.settle();
    await time.advance(AUTO_ROLL_DELAY_MS + 1);
    const status = () => liveBroadcast(rail)?.textContent;
    expect(status()).toBeUndefined();
    expect(rail.textContent).toContain("0/5");
    if (!early) {
      await act(nextFrame);
      await time.frames(5 * MARCH.maxSegMs);
      expect(rail.textContent).toContain("5/5");
    }
    click(TESTIDS.actionButton("upgrade"));
    await time.settle();
    expect(button(tab).getAttribute("aria-selected")).toBe("true");
    if (early) {
      expect(status()).toBeUndefined();
      expect(rail.textContent).not.toContain("汉中 2→3 级");
      click(TESTIDS.pileBroadcast);
    }
    expect(status()).toContain("0/6");
    expect(status()).toContain("汉中 2→3 级");
    await act(nextFrame);
    await time.frames(5 * MARCH.maxSegMs);
    expect(status()).toContain("5/6");
    expect(status()).toContain(`${defense}/30→${after}/20`);
    if (shield > 0) expect(status()).toContain(`护盾 ${shield}`);
    else expect(status()).not.toContain("盾");
    await time.frames(MARCH.maxSegMs);
    expect(status()).not.toContain("汉中 2→3 级");
    if (!early) {
      expect(viewport.textContent).toContain("21/30→20/20");
      expect(viewport.textContent).toContain("护盾 6");
    }
  },
);

it("六步途中开启减动即交还队列，关掉后不补走，首次点按购地只付一次", async () => {
  const { controller, rail, time, landing, roll } = await startSixStepTurn();
  await roll([{ kind: "pinDice", channel: "march", values: [6] }], "normal");
  const mover = () => controller.seatView.snapshot.players[0];
  const pawn = host.querySelector(`[data-token-player="${mover().id}"]`)!;
  await act(async () => nextFrame());
  await time.frames(MARCH.maxSegMs);
  expect(rail.textContent).toContain("1/6");
  changeMotion("reduce");
  await time.settle();
  expect(pawn.getAttribute("data-pawn-tile")).toBe(String(landing.index));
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
  await time.frames(MARCH.maxSegMs);
  expect(accepted).toEqual(["buyProperty"]);
  expect(
    mover().properties.filter(({ propertyId }) => propertyId === landing.propertyId),
  ).toHaveLength(1);
  expect(pawn.getAttribute("data-pawn-tile")).toBe(String(landing.index));
});

it.each(["升级", "查阅"] as const)("行军途中首次点按%s立即落位，升级仅执行一次", async (action) => {
  const { controller, rail, time, landing, roll } = await startSixStepTurn();
  await roll(
    [
      { kind: "grantProperty", seat: 0, propertyId: landing.propertyId, level: 1 },
      { kind: "pinDice", channel: "march", values: [6, 1] },
    ],
    "normal",
  );
  const id = controller.seatView.snapshot.players[0].id;
  const pawn = host.querySelector(`[data-token-player="${id}"]`)!;
  await act(async () => nextFrame());
  await time.frames(MARCH.maxSegMs);
  expect(rail.textContent).toContain("1/6");
  expect(pawn.getAttribute("data-pawn-tile")).toBeNull();
  const upgrade = TESTIDS.actionButton("upgrade");
  expect(button(upgrade).disabled).toBe(false);
  if (action === "查阅") {
    click(SCROLL_TESTIDS.cityLevels(landing.index));
    expect(pawn.getAttribute("data-pawn-tile")).toBe(String(landing.index));
    expect(rail.textContent).toContain(landing.name);
    const dialog = `[data-testid="${SCROLL_TESTIDS.cityLevelsDialog}"]`;
    const close = document.querySelector<HTMLButtonElement>(`${dialog} button[aria-label="关闭"]`);
    if (close === null) throw new Error("城池详情缺少关闭按钮");
    act(() => close.click());
    expect(document.querySelector(dialog)).toBeNull();
  }
  click(upgrade);
  expect(pawn.getAttribute("data-pawn-tile")).toBe(String(landing.index));
  await time.settle();
  await time.frames(MARCH.maxSegMs);
  expect(controller.seatView.snapshot.players[0].properties).toContainEqual(
    expect.objectContaining({ propertyId: landing.propertyId, level: 2 }),
  );
  expect(pawn.getAttribute("data-pawn-tile")).toBe(String(landing.index));
});

for (const motion of ["no-preference", "reduce"]) {
  it.each(["寻宝", "结束出牌"])(`额外回合收到决定即能首次点按%s（${motion}）`, async (action) => {
    (window as unknown as HappyDomWindow).happyDOM.settings.device.prefersReducedMotion = motion;
    const { controller, time, plant, start, first, second } = await startLastSeat();
    plant([
      { kind: "placePlayer", seat: 0, position: start.index },
      { kind: "grantProperty", seat: 1, propertyId: second.propertyId, level: 1 },
      { kind: "giveTreasure", seat: 1, treasures: [] },
      { kind: "grantProperty", seat: 0, propertyId: first.propertyId, level: 1 },
      { kind: "giveJinnang", seat: 0, cards: ["挟天子以令诸侯", "急行令"] },
      { kind: "setJinnangPiles", deck: ["横征暴敛", "寻宝"], discard: [] },
      { kind: "pinDice", channel: "march", values: [2] },
    ]);
    setSnapPin(false);
    const sounds = recordAudio();
    click(TESTIDS.jinnangCard("挟天子以令诸侯"));
    const turn = () => button(TESTIDS.seatLocate(0)).getAttribute("aria-label");
    expect(turn()).not.toContain("额外回合");
    click(TESTIDS.actionbarPlay);
    await time.settle();
    expect(controller.seatView.snapshot.turnPhase).toBe("Roll");
    expect(sounds).toEqual(motion === "reduce" ? ["stamp"] : []);
    expect(turn()).toContain("已预约额外回合");
    expect(button(TESTIDS.jinnangToggle).getAttribute("aria-selected")).toBe("true");
    await time.advance(AUTO_ROLL_DELAY_MS + 1);
    expect(sounds.filter((sound) => sound === "stamp" || sound === "diceLand")).toEqual(
      motion === "reduce" ? ["stamp"] : ["stamp", "diceLand"],
    );
    const { snapshot, decisionOptions, decisionPoint } = controller.seatView;
    expect(snapshot).toMatchObject({
      activeIndex: 0,
      decisionOwner: 0,
      turnPhase: "AwaitingJinnang",
      lastMove: {
        from: start.index,
        traversed: [first.index, second.index],
        landIndex: second.index,
      },
    });
    expect(decisionPoint).not.toBeNull();
    expect(decisionOptions?.kind).toBe("playJinnang");
    expect(turn()).toContain("当前回合 5，额外回合");
    expect(turn()).not.toContain("已预约");
    const pawnTile = () =>
      host
        .querySelector(`[data-token-player="${snapshot.players[0].id}"]`)
        ?.getAttribute("data-pawn-tile");
    expect(pawnTile()).toBe(motion === "reduce" ? String(second.index) : null);
    // 额外回合一次摸到寻宝和横征暴敛。手牌架和席位条立即开放完整手牌。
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
      expect(pawnTile()).toBe(String(second.index));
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
    expect(sounds.filter((sound) => sound === "stamp")).toHaveLength(action === "结束出牌" ? 2 : 1);
    expect(pawnTile()).toBe(String(second.index));
  });
}

it.each(["回都", "成交"])("%s接额外回合，提前选牌即落位，铜钱抵达时归账", async (action) => {
  const { controller, time, plant, capital, start, second } = await startLastSeat();
  const supply = action === "回都";
  const seat = supply ? 0 : 1;
  const landing = supply ? capital : second;
  if (!supply) plant([{ kind: "grantProperty", seat: 1, propertyId: second.propertyId, level: 1 }]);
  plant([
    {
      kind: "placePlayer",
      seat: 0,
      position: supply ? map.board.at(capital.index - 2).index : start.index,
    },
    { kind: "giveJinnang", seat: 0, cards: ["挟天子以令诸侯", "兵粮寸断"] },
    { kind: "setJinnangPiles", deck: ["横征暴敛", "寻宝"], discard: [] },
    { kind: "pinDice", channel: "march", values: [supply ? 3 : 2] },
  ]);
  const { players } = controller.seatView.snapshot;
  const pawn = host.querySelector<HTMLElement>(`[data-token-player="${players[0].id}"]`)!;
  setSnapPin(false);
  click(TESTIDS.jinnangCard("挟天子以令诸侯"));
  click(TESTIDS.actionbarPlay);
  await time.settle();
  await time.advance(AUTO_ROLL_DELAY_MS + 1);
  await act(nextFrame);
  await time.frames(MARCH.maxSegMs);
  expect(useFxStore.getState().marchReadout).toMatchObject({ walked: 1, stage: "moving" });
  const received = controller.seatView.snapshot.players[seat].cash;
  expect(received).toBeGreaterThan(players[seat].cash);
  click(TESTIDS.jinnangCard("兵粮寸断"));
  expect(pawn.dataset.pawnTile).toBe(String(landing.index));
  expect(controller.seatView.jinnang?.selectedHandIndex).toBe(0);
  await time.settle();
  const coin = document.querySelector(`[data-testid="${TESTIDS.cashFly(seat)}"]`);
  if (!coin) throw new Error(`额外回合的草选撤掉了${action}铜钱`);
  const cash = () => host.querySelector(`[data-testid="${TESTIDS.seatCash(seat)}"]`)!.textContent;
  expect(cash()).toBe(String(players[seat].cash));
  const own = host.querySelector(`[data-testid="${TESTIDS.seatSelf}"]`)!;
  // 补给在途时已经揭晓额外回合摸牌。成交仍停在卖家交割前。
  expect(/\+2(?!\d)/.test(own.textContent!)).toBe(supply);
  click(TESTIDS.actionbarPlay);
  await time.settle();
  click(TESTIDS.seatTarget(1));
  expect(coin.isConnected).toBe(true);
  await act(async () => coin.dispatchEvent(new Event("animationend", { bubbles: true })));
  expect(cash()).toBe(String(received));
  expect(button(TESTIDS.seatTarget(0)).getAttribute("aria-label")).toContain("摸牌 2 张");
  expect(own.textContent).toMatch(/\+2(?!\d)/);
  expect(controller.seatView.jinnang?.targets?.selected).toEqual([1]);
});

it("回都补给和摸牌分列，细水长流由席位读屏合计，接出急行令只替换摸牌", async () => {
  changeMotion("reduce");
  const { time, plant, capital } = await startLastSeat();
  plant([
    { kind: "placePlayer", seat: 0, position: map.board.at(capital.index - 2).index },
    { kind: "armHeldSkill", seat: 0, skillId: "suifeng" },
    { kind: "giveJinnang", seat: 0, cards: ["挟天子以令诸侯", "急行令"] },
    { kind: "setJinnangPiles", deck: ["横征暴敛", "寻宝"], discard: [] },
    { kind: "pinDice", channel: "march", values: [2] },
  ]);
  setSnapPin(false);
  click(TESTIDS.jinnangCard("挟天子以令诸侯"));
  click(TESTIDS.actionbarPlay);
  await time.settle();
  await time.advance(AUTO_ROLL_DELAY_MS + 1);
  const own = host.querySelector(`[data-testid="${TESTIDS.seatSelf}"]`)!;
  expect(own.textContent).toContain("+1000 两");
  const reading = () => button(TESTIDS.seatLocate(0)).getAttribute("aria-label");
  expect(reading()).toContain("细水长流到账 8 两");
  expect(own.textContent).not.toContain("细水长流");
  expect(own.querySelector(".seat-draw")?.textContent).toBe("+2");
  expect(own.querySelector(".seat-order")).toBeNull();
  click(TESTIDS.jinnangCard("急行令"));
  click(TESTIDS.actionbarPlay);
  await time.settle();
  expect(own.textContent).toContain("+1000 两");
  expect(reading()).toContain("细水长流到账 8 两");
  expect(own.querySelector(".seat-draw")).toBeNull();
  expect(own.querySelector(".seat-order")?.textContent).toBe("+2");
});

it("拦检优先应答，收起回播报，放行并完成珍宝交易后恢复珍宝页", async () => {
  const { controller, rail, viewport, time, landing, roll } = await startSixStepTurn({
    withBroadcast: true,
  });
  click(TESTIDS.pileBroadcast);
  // 本席落地后让下一席依次途经己城、被拦检，放行后到达本席另一座城。
  const [start, own, checkpoint, tradeCity] = [1, 2, 3, 4].map((step) =>
    map.board.at(landing.index + step),
  );
  await roll([
    { kind: "placePlayer", seat: 1, position: start.index },
    { kind: "grantProperty", seat: 1, propertyId: own.propertyId, level: 1 },
    { kind: "grantProperty", seat: 0, propertyId: checkpoint.propertyId, level: 1 },
    { kind: "grantProperty", seat: 0, propertyId: tradeCity.propertyId, level: 1 },
    { kind: "giveJinnang", seat: 0, cards: ["半路杀出", "横征暴敛"] },
    { kind: "giveJinnang", seat: 1, cards: [] },
    {
      kind: "setJinnangPiles",
      deck: ["横征暴敛", "随机应变", "略胜一筹", "识破诡计"],
      discard: [],
    },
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
    tileIndex: checkpoint.index,
  });
  const request = rail.querySelector(`[data-testid="${TESTIDS.reactionText}"]`)!;
  expect(request.textContent).toMatch(/原骰 3 点.*2\/3/);

  click(TESTIDS.reactionMinimize);
  const deadline = controller.seatView.reactionDeadlineAt;
  expect(deadline).toBeNumber();
  click(TESTIDS.seatLocate(1));
  const location = host.querySelector('#board-wrap [role="status"]')!;
  expect(location.textContent).toBe(`${mover.guohao}暂驻${checkpoint.name}`);
  click(TESTIDS.seatLocate(1));
  expect(location.textContent).toBe("");
  expect(controller.seatView.reactionDeadlineAt).toBe(deadline);
  const inspection = liveBroadcast(rail);
  expect(inspection?.textContent).toContain(mover.guohao);
  expect(inspection?.textContent).toContain(`暂停于${checkpoint.name}`);
  expect(inspection?.textContent).toContain("等待「魏」决定是否拦停");
  expect(rail.textContent).not.toContain("略胜一筹");
  expect(die()?.closest("[data-peek-scroll]")).toBeNull();
  const tile = host.querySelector(TESTIDS.city(checkpoint.index))!;
  act(() => tile.dispatchEvent(new MouseEvent("click", { bubbles: true })));
  expect(
    viewport.querySelector(`[data-testid="${SCROLL_TESTIDS.tileDetailScroll}"]`)?.textContent,
  ).toContain(mover.guohao);
  click(SCROLL_TESTIDS.scrollClose);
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
  expect(liveBroadcast(rail)?.textContent).toBeUndefined();
  const progress = () => rail.querySelector('[aria-label="行军进度"]')?.textContent;
  expect(progress()).toMatch(/骰 3.*2\/3/);
  expect(progress()).toContain(checkpoint.name);
  expect(progress()).not.toContain(tradeCity.name);

  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
  expect(useFxStore.getState().marchReadout).toMatchObject({
    stage: "inspection",
    origin: start.index,
    tileIndex: checkpoint.index,
  });
  expect(progress()).toMatch(/骰 3.*2\/3/);
  click(TESTIDS.reactionEntry);
  expect(viewport.scrollTop).toBe(0);
  click(TESTIDS.reactionDecline);
  await time.settle();
  const buyer = controller.seatView.snapshot.players[1];
  expect(buyer.position).toBe(tradeCity.index);
  expect(useFxStore.getState().marching.has(mover.id)).toBe(false);
  const offer = rail.querySelector(`[data-testid="${TESTIDS.treasureTrade}"] footer`)!;
  expect(offer.textContent).toContain(mover.guohao);
  expect(offer.textContent).toContain(formatMoney(buyer.cash));
  expect(button(SCROLL_TESTIDS.cityLevels(tradeCity.index)).textContent).toContain(tradeCity.name);
  expect(button(TESTIDS.treasureTradeSkip).disabled).toBe(false);
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
  expect(useFxStore.getState().marchArrival).toMatchObject({
    seat: 1,
    tileIndex: tradeCity.index,
    origin: start.index,
    lastRoad: [checkpoint.index, tradeCity.index],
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
  expect(button(TESTIDS.pileTreasures).getAttribute("aria-selected")).toBe("true");
  expect(viewport.scrollTop).toBe(123);
  expect(rail.textContent).not.toContain(`${mover.guohao} 到达${tradeCity.name}`);
  expect(viewport.querySelector(`[data-testid="${TESTIDS.citySettlement}"]`)).toBeNull();
  click(TESTIDS.pileBroadcast);
  const broadcast = viewport.querySelector('[aria-label="最近回合播报"]');
  const trade = Array.from(broadcast?.querySelectorAll("button") ?? []).find((row) =>
    row.textContent.includes("珍宝成交"),
  );
  expect(trade?.textContent).toContain(tradeCity.name);
  expect(broadcast?.textContent).toContain("第 1 轮结算");
  const resumed = feed.rows().find((row) => row.getAttribute("data-broadcast-action") === marchId);
  if (resumed === undefined) throw new Error("续行缺少原行军回执");
  expect(resumed.textContent).toContain(`到达${tradeCity.name}`);
  expect(resumed.querySelector("button")?.getAttribute("aria-expanded")).toBe("true");
  expect(feed.offset(resumed)).toBe(marchOffset);
  expect(button(TESTIDS.actionbarPass).disabled).toBe(false);
  click(TESTIDS.actionbarPass);
  await time.settle();
  expect(controller.seatView.snapshot.turnPhase).toBe("Roll");
});

it.each([3, 4])("计划 %i 步，减动下拦检超时后第三格回都，恢复零防并结算补给", async (steps) => {
  const { controller, rail, time, home, roll } = await startSixStepTurn();
  const checkpoint = map.board.at(home.index - 1);
  await roll([
    { kind: "armPhase", round: 2 },
    { kind: "placePlayer", seat: 1, position: map.board.at(home.index - 3).index },
    { kind: "setDefense", seat: 1, propertyId: home.propertyId, defense: 0 },
    { kind: "grantProperty", seat: 0, propertyId: checkpoint.propertyId, level: 1 },
    { kind: "giveJinnang", seat: 0, cards: ["半路杀出"] },
    { kind: "giveJinnang", seat: 1, cards: [] },
    { kind: "pinDice", channel: "march", values: [6, steps] },
  ]);
  setSnapPin(false);
  changeMotion("reduce");
  click(TESTIDS.actionButton("skip"));
  await time.settle();
  const deadline = controller.seatView.reactionDeadlineAt!;
  click(TESTIDS.reactionMinimize);
  click(TESTIDS.pileTreasures);
  const progress = () => rail.querySelector('[aria-label="行军进度"]')?.textContent;
  const defense = () =>
    host.querySelector(TESTIDS.city(home.index))!.getAttribute("aria-description");
  expect(progress()).toContain(`2/${steps}暂驻${checkpoint.name}等待魏`);
  expect(defense()).toContain("防御 0／");
  expect(marchSupply()).toBeUndefined();
  await time.advance(deadline - performance.now() + 1);
  expect(controller.seatView.snapshot.pendingReaction).toBeNull();
  expect(controller.seatView.snapshot.players[0].jinnangHand).toContain("半路杀出");
  expect(defense()).not.toContain("防御 0／");
  expect(marchSupply()).toBe("paid");
  expect(progress()).toContain(
    steps === 4 ? `3/4驻跸${home.name}余 1 步作废` : `3/3到达${home.name}`,
  );
  expect(host.querySelectorAll("#bv-tokens [data-void]")).toHaveLength(steps - 3);
});

it("切到锦囊收到新行动后，回播报保留上一席行军的位置并可回到最新", async () => {
  const { controller, rail, viewport, time, capital, landing, roll } = await startSixStepTurn({
    withBroadcast: true,
  });
  const cityToVisit = map.board.at(landing.index + 1);
  await roll([
    { kind: "placePlayer", seat: 1, position: landing.index },
    { kind: "grantProperty", seat: 0, propertyId: cityToVisit.propertyId, level: 1 },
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
  expect(liveBroadcast(rail)?.textContent).toBeUndefined();
  expect(button(TESTIDS.jinnangToggle).getAttribute("aria-selected")).toBe("true");
  expect(viewport.querySelector('[aria-label$="第 36 张"]')).not.toBeNull();
  expect(viewport.contains(button(TESTIDS.actionbarPass))).toBe(false);
  expect(button(TESTIDS.actionbarPass).disabled).toBe(false);
  click(TESTIDS.pileBroadcast);
  expect(liveBroadcast(rail)?.textContent).toContain(mover.guohao);
  expect(liveBroadcast(rail)?.textContent).toContain("正在行军");

  await act(async () => nextFrame());
  await time.frames(MARCH.maxSegMs);
  expect(viewport.querySelector('[aria-label="最近回合播报"]')?.textContent).toContain(
    `到达${cityToVisit.name}`,
  );
  using feed = measureBroadcast(viewport);
  const arrival = feed.rows().find((row) => row.textContent.includes(`到达${cityToVisit.name}`));
  if (arrival === undefined) throw new Error("播报缺少已收到的行军抵达");
  const id = arrival.getAttribute("data-broadcast-action");
  feed.scroll(feed.offset(arrival) + 7);
  expect(feed.offset(arrival)).toBe(-7);

  click(TESTIDS.jinnangToggle);
  click(TESTIDS.jinnangCard("横征暴敛"));
  click(TESTIDS.actionbarPlay);
  await time.settle();
  click(TESTIDS.pileBroadcast);
  const restored = () => {
    const row = feed.rows().find((entry) => entry.getAttribute("data-broadcast-action") === id);
    if (row === undefined) throw new Error("原行军仍在最近回合窗口内");
    return row;
  };
  expect(feed.rows()[0].textContent).toContain("横征暴敛");
  expect(feed.offset(restored())).toBe(-7);

  const city = host.querySelector(TESTIDS.city(capital.index));
  if (city === null) throw new Error("快查缺少本席都城");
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
  expect(button(TESTIDS.jinnangToggle).getAttribute("aria-selected")).toBe("true");
});

it("选寻宝时上席落位，草选下一张牌时保留本次判词且不补飞或补印", async () => {
  const { controller, rail, time, landing, roll } = await startSixStepTurn();
  const cityToVisit = map.board.at(landing.index + 1);
  await roll([
    { kind: "placePlayer", seat: 1, position: landing.index },
    { kind: "grantProperty", seat: 0, propertyId: cityToVisit.propertyId, level: 1 },
    { kind: "giveTreasure", seat: 0, treasures: [] },
    { kind: "filterTreasureDeckByLevel", level: 1 },
    { kind: "giveJinnang", seat: 0, cards: ["寻宝", "急行令"] },
    { kind: "giveJinnang", seat: 1, cards: [] },
    { kind: "setJinnangPiles", deck: ["识破诡计", "识破诡计"], discard: [] },
    { kind: "pinDice", channel: "march", values: [6, 1] },
  ]);
  setSnapPin(false);
  click(TESTIDS.actionButton("skip"));
  await time.settle();
  await confirmRoundSkill(controller, time);
  expect(liveBroadcast(rail)?.textContent).toBeUndefined();
  expect(useFxStore.getState().marchReadout?.stage).toBe("moving");
  click(TESTIDS.jinnangCard("寻宝"));
  expect(useFxStore.getState().marchReadout).toBeNull();
  click(TESTIDS.actionbarPlay);
  await time.settle();
  const notice = () =>
    host.querySelector(`[data-testid="${TESTIDS.treasureExploration}"]`)?.textContent;
  expect(notice()).toContain("获得珍宝");
  click(TESTIDS.jinnangCard("急行令"));
  await act(async () => nextFrame());
  await time.frames(MARCH.maxSegMs);
  expect(controller.fxBusy).toBe(false);
  expect(notice()).toContain("获得珍宝");
  expect(document.querySelector(`[data-testid="${TESTIDS.treasureFlight(0)}"]`) !== null).toBe(
    false,
  );
  expect(document.querySelector(`[data-testid="${TESTIDS.fxSeal("得")}"]`) !== null).toBe(false);
});

it("定位本席时，前一席驻跸仍按行军进度揭晓，退场后可查阅回执", async () => {
  const { controller, rail, viewport, time, home, roll } = await startSixStepTurn({
    withBroadcast: true,
  });
  const own = map.board.at(home.index - 1);
  await roll([
    { kind: "placePlayer", seat: 1, position: map.board.at(home.index - 2).index },
    { kind: "grantProperty", seat: 1, propertyId: own.propertyId, level: 1 },
    { kind: "giveJinnang", seat: 0, cards: ["横征暴敛"] },
    { kind: "giveJinnang", seat: 1, cards: [] },
    {
      kind: "setJinnangPiles",
      deck: ["横征暴敛", "随机应变", "略胜一筹", "识破诡计"],
      discard: [],
    },
    { kind: "pinDice", channel: "march", values: [6, 3, 3] },
  ]);
  const mover = controller.seatView.snapshot.players[1];
  click(TESTIDS.seatLocate(0));
  const sounds = recordAudio();
  setSnapPin(false);
  click(TESTIDS.actionButton("skip"));
  await time.settle();
  // 在选技前核对回都补给与轮末收入，下一回合可能另有细水长流。
  expect(controller.seatView.snapshot.players[1].cash).toBe(4615);
  await confirmRoundSkill(controller, time);
  expect(controller.seatView.snapshot).toMatchObject({
    activeIndex: 0,
    turnPhase: "AwaitingJinnang",
  });
  const pass = button(TESTIDS.actionbarPass);
  expect(pass.disabled).toBe(false);
  const seatLabel = () => button(TESTIDS.seatLocate(1)).getAttribute("aria-label");
  expect(seatLabel()).toContain(`现金 ${mover.cash} 两`);
  expect(seatLabel()).toContain("锦囊 2 张");
  expect(sounds).toContain("diceLand");

  await act(async () => nextFrame());
  await time.frames(MARCH.maxSegMs);
  expect(useFxStore.getState().marchReadout).toMatchObject({ stage: "moving", walked: 1 });
  expect(sounds).not.toContain("jinnangDraw");

  const pawn = host.querySelector<HTMLButtonElement>(
    `[data-token-player="${mover.id}"] button[aria-label="沙盘定位 · ${mover.guohao}"]`,
  );
  if (!pawn) throw new Error("缺少在途棋子随身的定位入口");
  act(() => pawn.click());
  expect(host.querySelector('#board-wrap [role="status"]')!.textContent).toBe(
    `${mover.guohao}经过${own.name}`,
  );

  click(TESTIDS.pileBroadcast);
  using feed = measureBroadcast(viewport, () => (liveBroadcast(rail)?.childElementCount ? 24 : 0));
  using resize = observeBroadcastResize(viewport);
  const history = viewport.querySelector('[aria-label="最近回合播报"]');
  expect(history?.textContent).not.toContain(`驻跸${home.name}`);
  await time.frames(MARCH.maxSegMs);
  const arrival = Array.from(history?.querySelectorAll("button") ?? []).find((row) =>
    row.textContent.includes(`驻跸${home.name}`),
  );
  if (arrival === undefined) throw new Error("播报缺少可展开的驻跸回执");
  expect(arrival.textContent).toContain(mover.guohao);
  expect(arrival.textContent).toContain("2/3");
  expect(seatLabel()).toContain("锦囊 2 张");
  expect(seatLabel()).toContain(`现金 ${mover.cash} 两`);
  const supply = document.querySelector(`[data-testid="${TESTIDS.cashFly(1)}"]`);
  if (supply === null) throw new Error("回都缺少补给铜钱");
  expect(marchSupply()).toBe("pending");
  await act(async () => {
    supply.dispatchEvent(new Event("animationend", { bubbles: true }));
  });
  const received = controller.seatView.snapshot.players[1].cash;
  expect(marchSupply()).toBe("paid");
  expect(host.querySelector(`[data-testid="${TESTIDS.seatCash(1)}"]`)?.textContent).toBe("4500");
  await time.advance(FX.cashGlowMs);
  expect(host.querySelector(`[data-testid="${TESTIDS.seatCash(1)}"]`)?.textContent).toBe(
    String(received),
  );
  const row = arrival.closest("li[data-broadcast-action]");
  if (!(row instanceof HTMLElement)) throw new Error("缺少驻跸播报行");
  feed.scroll(feed.offset(row) - 48);
  act(() => arrival.click());
  expect(feed.offset(row)).toBe(48);

  await time.frames(MARCH.maxSegMs);
  expect(liveBroadcast(rail)?.textContent).toBe("");
  resize.notify();
  expect(feed.offset(row)).toBe(48);
  expect(pass.disabled).toBe(false);
  const receipt = document.getElementById(arrival.getAttribute("aria-controls")!);
  expect(receipt?.textContent).toContain("主骰 · 3 点");
  expect(receipt?.textContent).toContain("都城补给");

  await time.advance(FX.marchArrivalMs + 1);
  expect(marchSupply()).toBeUndefined();
  expect(liveBroadcast(rail)?.textContent).toBe("");
  expect(receipt?.isConnected).toBe(true);

  click(TESTIDS.actionbarPass);
  await time.settle();
  expect(liveBroadcast(rail)?.textContent).toContain("自动掷骰行军");
  resize.notify();
  expect(feed.offset(row)).toBe(48);
  expect(arrival.getAttribute("aria-expanded")).toBe("true");
  // 惯性滑动已移动正文，布局通知先于本帧 scroll 到达，不能写回上次的阅读位置。
  viewport.scrollTop += 60;
  resize.notify();
  expect(feed.offset(row)).toBe(-12);
  act(() => viewport.dispatchEvent(new Event("scroll")));
  await time.advance(AUTO_ROLL_DELAY_MS + 1);
  expect(liveBroadcast(rail)?.textContent).toBeUndefined();
  expect(rail.textContent).toContain("0/3");
});

it("跨过三个实际回合再收起轮首抉择，仍在原位展开第一回合", async () => {
  // 首轮先由两席电脑行军。本席和末席各走一步到无主城，随后进入第 2 轮选技。
  const { controller, viewport, time, plant } = await startTurn(5, 4, { withBroadcast: true });
  plant([
    // 上一席已经购下本席都城前的江州，改从咸阳走一步到无主的晋阳。
    { kind: "placePlayer", seat: 0, position: 1 },
    { kind: "giveJinnang", seat: 1, cards: [] },
    { kind: "setJinnangPiles", deck: ["识破诡计"], discard: [] },
    { kind: "pinDice", channel: "march", values: [1, 1] },
  ]);
  expect(controller.seatView.snapshot.turnNumber).toBe(3);
  const { players, roundAnchor } = controller.seatView.snapshot;
  const landing = map.board.at(players[roundAnchor].position);
  click(TESTIDS.pileBroadcast);
  using feed = measureBroadcast(viewport);
  const expiring = feed
    .rows()
    .find(
      (row) =>
        row.closest('[data-broadcast-turn="1"]') && row.textContent.includes(`到达${landing.name}`),
    );
  const expand = expiring?.querySelector("button");
  if (expiring === undefined || expand == null) throw new Error("播报缺少跨回合的可读行军");
  const selectedId = expiring.getAttribute("data-broadcast-action");
  feed.scroll(feed.offset(expiring) - 58);
  expect(viewport.scrollTop).toBeGreaterThan(0);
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
  expect(controller.seatView.snapshot).toMatchObject({
    turnNumber: 4,
    round: 2,
    turnPhase: "AwaitingRoundSkillDraft",
  });
  click(TESTIDS.modalMinimize);
  await time.settle();
  const retained = feed
    .rows()
    .find((row) => row.getAttribute("data-broadcast-action") === selectedId);
  if (retained === undefined) throw new Error("第 1 回合的行军仍在最近五回合内");
  expect(retained.querySelector("button")?.getAttribute("aria-expanded")).toBe("true");
  expect(feed.offset(retained)).toBe(58);
});
