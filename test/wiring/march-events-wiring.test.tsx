// 行军、拦检和行动交接都经生产单机房间、JSON 帧与座位控制器。
import { afterAll, afterEach, beforeAll, expect, it } from "bun:test";
import { setSnapPin } from "@app/fx/catchup";
import { resetFxOrchestration } from "@app/fx/orchestrator";
import { E2E_DEBUG_BRIDGE_KEY, FX, MARCH, nextFrame } from "@app/fx/timings";
import { waitForGameArchive } from "@app/gameLogArchive";
import type { WorkerClock } from "@app/net/worker-clock";
import { TESTIDS } from "@app/screens/game/testids";
import { useGameStore } from "@app/store/gameStore";
import { useNetStore } from "@app/store/netStore";
import { loadMap, type MapData } from "@dafung/core/engine/board-loader";
import type { PlantOp } from "@dafung/core/engine/planter";
import { AUTO_ROLL_DELAY_MS } from "@dafung/core/engine/timings";
import { IDBFactory } from "fake-indexeddb";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import pkg from "../../package.json";
import rawMap from "../../packages/core/maps/guanzhong.json";
import { installControlledClock } from "./controlled-clock";
import { ensureHappyDom, releaseHappyDom } from "./happy-dom-register";

const mapData = rawMap as MapData;
const map = loadMap(mapData);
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
  useGameStore.getState().reset();
  useNetStore.getState().reset();
  resetFxOrchestration();
  setSnapPin(false);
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

async function startAtLand(ops: readonly PlantOp[]) {
  const time = installControlledClock({ monotonic: true });
  clock = time;
  setSnapPin(true);
  localStorage.setItem(E2E_DEBUG_BRIDGE_KEY, "1");
  const controller = new LocalController(
    map,
    {
      seats: [
        { name: "甲", guohao: "魏", isBot: false },
        { name: "乙", isBot: true },
      ],
      seed: 2,
      mapId: "guanzhong",
      botStepMs: 0,
    },
    roomClock,
  );
  setController(controller, mapData);
  host = document.createElement("div");
  document.body.append(host);
  const mounted = createRoot(host);
  root = mounted;
  act(() => mounted.render(<GameScreen />));
  const rail = host.querySelector<HTMLElement>('aside[aria-label="对局操作"]');
  const viewport = rail?.querySelector<HTMLElement>("[data-peek-scroll]");
  const capital = host.querySelector(TESTIDS.city(3));
  if (!rail || !viewport || !capital) throw new Error("缺少右栏或辽东选都场景");

  act(() => capital.dispatchEvent(new MouseEvent("click", { bubbles: true })));
  click(TESTIDS.confirmCapitalOk);
  await time.settle();
  act(() => {
    for (const op of ops) controller.plantForDebug(op);
  });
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

it("真实拦检优先应答，收起后能在资源卷动之外读行军，放行后接到珍宝交易", async () => {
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
  click(TESTIDS.actionButton("skip"));
  await time.settle();
  expect(controller.seatView.snapshot.turnPhase).toBe("AwaitingReaction");
  expect(button(TESTIDS.reactionDecline).disabled).toBe(false);
  expect(die() === null).toBe(true);

  click(TESTIDS.reactionMinimize);
  expect(rail.textContent).toContain(`${mover.guohao} 暂停于咸阳`);
  expect(rail.textContent).toContain("街亭");
  expect(rail.textContent).toContain("锦囊 +1");
  expect(rail.textContent).not.toContain("随机应变");
  click(TESTIDS.pileTreasures);
  viewport.scrollTop = 123;
  const inspectionDie = die();
  expect(inspectionDie !== null && !viewport.contains(inspectionDie)).toBe(true);

  click(TESTIDS.reactionEntry);
  click(TESTIDS.reactionDecline);
  await time.settle();
  expect(controller.seatView.snapshot.players[1].position).toBe(16);
  expect(rail.textContent).toContain(`${mover.guohao} 到达凉州`);
  expect(rail.textContent).toContain("街亭 · 锦囊 +1");
  expect(button(TESTIDS.treasureTradeSkip).disabled).toBe(false);

  const [treasure] = controller.seatView.snapshot.players[0].treasures;
  click(TESTIDS.treasureTradeItem(treasure.id));
  click(TESTIDS.treasureTradeMode("fair"));
  click(TESTIDS.treasureTradeConfirm);
  await time.settle();
  await confirmRoundSkill(controller, time);
  expect(viewport.scrollTop).toBe(123);
  expect(rail.textContent).not.toContain(`${mover.guohao} 到达凉州`);
  const receipt = viewport.querySelector(`[data-testid="${TESTIDS.citySettlement}"]`);
  expect(receipt?.textContent).toContain("第 1 轮结算");
  expect(button(TESTIDS.actionbarPass).disabled).toBe(false);
  click(TESTIDS.actionbarPass);
  await time.settle();
  expect(controller.seatView.snapshot.turnPhase).toBe("Roll");
});

it("已交回本席出牌时，仍能读上一席正在播放的行军和探宝", async () => {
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
  expect(viewport.querySelector('[aria-label$="第 36 张"]') !== null).toBe(true);
  expect(viewport.contains(button(TESTIDS.actionbarPass))).toBe(false);
  expect(button(TESTIDS.actionbarPass).disabled).toBe(false);
  expect(rail.textContent).toContain(`${mover.guohao} 正在行军`);

  await act(async () => nextFrame());
  await time.advance(MARCH.maxSegMs);
  expect(rail.textContent).toContain(`${mover.guohao} 探宝`);
  expect(rail.textContent).toContain("函谷关");
  expect(rail.textContent).not.toContain(`${mover.guohao} 到达函谷关`);
  expect(button(TESTIDS.actionbarPass).disabled).toBe(false);
  click(TESTIDS.actionbarPass);
  await time.settle();
  expect(controller.seatView.snapshot.turnPhase).toBe("Roll");
});

it("本席出牌期间可读前一席途经摸牌和驻跸，抵达提示随演出退场", async () => {
  const { controller, rail, viewport, time } = await startAtLand([
    { kind: "placePlayer", seat: 1, position: 27 },
    { kind: "grantProperty", seat: 1, propertyId: "prop-changan", level: 1 },
    { kind: "giveJinnang", seat: 0, cards: ["横征暴敛"] },
    { kind: "giveJinnang", seat: 1, cards: [] },
    { kind: "setJinnangPiles", deck: ["识破诡计", "随机应变", "识破诡计"], discard: [] },
    { kind: "pinDice", channel: "march", values: [6, 3] },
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
  const pass = button(TESTIDS.actionbarPass);
  expect(pass.disabled).toBe(false);

  await act(async () => nextFrame());
  await time.advance(MARCH.maxSegMs);
  expect(rail.textContent).toContain("长安 · 锦囊 +1");

  await time.advance(MARCH.maxSegMs);
  const arrival = `${mover.guohao} 驻跸晋阳`;
  expect(rail.textContent).toContain(arrival);
  expect(pass.disabled).toBe(false);
  const receipt = viewport.querySelector(`[data-testid="${TESTIDS.citySettlement}"]`);
  expect(receipt?.textContent).toContain("都城补给");

  await time.advance(FX.marchArrivalMs + 1);
  expect(rail.textContent).not.toContain(arrival);
  expect(receipt?.isConnected).toBe(true);
});
