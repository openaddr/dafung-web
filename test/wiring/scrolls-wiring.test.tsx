import type { EventBatchMsg, PlayerCommand, SeatDecision } from "@dafung/core/protocol/wire";
import { reactionFrame, seatEventBatch, seatSummary } from "./seat-summary";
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
import * as tauriApp from "@tauri-apps/api/app";
import * as tauriCore from "@tauri-apps/api/core";
import { useFxStore } from "@app/fx/fxStore";
import { readCityDamage } from "@app/fx/city-damage-history";
import { actionsInTurn, readPublicActions } from "@app/fx/public-actions";
import { resetFxOrchestration } from "@app/fx/orchestrator";
import { warReportView } from "@app/fx/war-report";
import { visibleStrikeAction } from "@app/fx/action-visibility";
import { WarReportReader } from "@dafung/core/protocol/seat-queries";
import { beginMarch } from "@app/fx/useMarch";
import { setSnapPin } from "@app/fx/catchup";
import type { WorkerClock } from "@app/net/worker-clock";
import { setAudio } from "@app/fx/audio";
import {
  CAPITAL_DRAW,
  CITY_STRIKE,
  E2E_DEBUG_BRIDGE_KEY,
  FX,
  MARCH,
  nextFrame,
} from "@app/fx/timings";
import { SCROLL_TESTIDS as T } from "@app/screens/game/scroll/testids";
import { TESTIDS } from "@app/screens/game/testids";
import { MANUAL_TID } from "@app/screens/manual/testids";
import { GAME_DIAG_TID } from "@app/screens/shared/testids";
import { seatCashEntries } from "@app/fx/seat-cash-history";
import { readSeatBoard } from "@dafung/core/protocol/seat-queries";
import { useGameStore } from "@app/store/gameStore";
import type { GameEngine, GameCommand } from "@dafung/core/engine/authority";
import { loadMap } from "@dafung/core/engine/board-loader";
import { applyCityDamage } from "@dafung/core/engine/defense";
import { formatMoney } from "@dafung/core/engine/money";
import { skillById } from "@dafung/core/engine/skills";
import {
  bankruptcyDecisionOf,
  isBankruptcyDecisionCommand,
} from "@dafung/core/room/bankruptcy-decisions";
import {
  applyPlant,
  armDebt,
  armPhase,
  armStratagem,
  giveJinnang,
  grantProperty,
  placePlayer,
  setCash,
  setDefense,
  setJinnangPiles,
  setTreasureDeck,
  type PlantOp,
} from "@dafung/core/engine/planter";
import { AUTO_ROLL_DELAY_MS, BOT_STEP_MS } from "@dafung/core/engine/timings";
import { createTreasureDeck, guidePriceOf } from "@dafung/core/engine/treasures";
import { landDecisionOf } from "@dafung/core/room/land-decisions";
import { treasureDecisionOf } from "@dafung/core/room/treasure-decisions";
import { androidBack } from "./android-back";
import type { Window as HappyDomWindow } from "happy-dom";
import { act } from "react";
import { MAP } from "../../scripts/engine-helpers";
import { click, docQ, matchScreenHost, q, SEATS, seedPlayingEngine } from "./match-screen";
import { setController } from "@app/controllers/registry";
import rawZhongyuanData from "../../packages/core/maps/zhongyuan.json";
import { landActiveAt, unownedRoute } from "../city-route";
import { finishRound, finishTurn } from "../turn-end";
import { installControlledClock } from "./controlled-clock";
import { cardPaints, changeMotion, ensureGameDom, releaseHappyDom } from "./happy-dom-register";
import { recordAudio } from "./record-audio";
import { compactStrike, measureStrikeBoard } from "./city-plaque";
import { withIndexedDb } from "../infra/indexed-db";

aroundEach(withIndexedDb);

// 这里只引用模块类型，实际加载推迟到测试 DOM 就绪后。
type GameScreenModule = typeof import("@app/screens/game/GameScreen");
type GameControllerClass = import("@app/controllers/controller").GameController;
let GameScreen: GameScreenModule["GameScreen"];
let LocalController: typeof import("@app/controllers/local").LocalController;

/** 接线控制器面(GameController 生产基类的最小子型 + resync 测试口;构造见 beforeAll)。 */
type WiringController = GameControllerClass & {
  resync(): void;
  receiveEvents(frame?: EventBatchMsg): void;
};
let newWiringController: (e: GameEngine) => WiringController;

const TREASURE_DECK = createTreasureDeck();
const [SMALL_HU, SECOND_HU] = TREASURE_DECK.filter(({ name }) => name === "小斛");
const STRAW_HAT = TREASURE_DECK.find(({ name }) => name === "草帽")!;
const HU_BING = TREASURE_DECK.find(({ name }) => name === "胡饼")!;
const SMALL_HU_PRICE = formatMoney(guidePriceOf(SMALL_HU.level));
const SEED = 1486;

// 判胜会封场。测试复用同一进程，换局时也要重新开放演出队列。
const screen = matchScreenHost(resetFxOrchestration);
let clock: ReturnType<typeof installControlledClock>;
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

function seedEngine() {
  return seedPlayingEngine(SEATS, SEED);
}

function prepareTwoExplorations(engine: GameEngine) {
  setTreasureDeck(engine, [
    engine.treasureDeck.find(({ name }) => name === "带血的诏书")!,
    engine.treasureDeck.find(({ name }) => name === "蓑衣")!,
  ]);
  engine.dice.setRngState(45);
}

function mountScrolls(engine: GameEngine, content = <GameScreen />) {
  return screen.mountPlaying(engine, newWiringController(engine), content);
}

function cityTrades() {
  return docQ(T.tileDetailScroll)!.querySelector('[aria-label="本城交涉"]');
}

function startGame(ops: PlantOp[] = [], content = <GameScreen />) {
  const engine = seedEngine();
  for (const op of ops) applyPlant(engine, op);
  return mountScrolls(engine, content);
}

function expectActiveDialog(panel: Element) {
  expect(panel.closest("[hidden], [inert]") === null).toBe(true);
  expect(panel.closest('[aria-hidden="true"]') === null).toBe(true);
}

function broadcastTrigger(scope: ParentNode, title: string): HTMLButtonElement {
  const row = Array.from(
    scope.querySelectorAll<HTMLButtonElement>('[aria-label="最近回合播报"] button[aria-expanded]'),
  ).find((button) => button.textContent.includes(title));
  if (row === undefined) throw new Error(`播报缺少可展开的「${title}」行`);
  return row;
}

/** 宏任务让步与业务延时分开:本拍只排零延时任务,不跨越退场/钤印节拍。 */
const settle = () => clock.settle();

/** 明确走完退场协议后断卸载,不轮询真实业务时钟。布尔断言避免失败时序列化
 *  happy-dom 节点的循环引用;时间取生产单源,不缩短玩家节拍。 */
async function finishExit(query: () => Element | null, label: string): Promise<void> {
  await clock.advance(0);
  expect(query() === null, label).toBe(true);
}

/** 首座持有汉中，第二席来访。给访客备足现金以隔离清算分支。 */
function plantTrade(handles: ReturnType<typeof startGame>, level: number | "max" = 1): string {
  const { engine, plant, snap } = handles;
  plant({
    kind: "giveTreasure",
    seat: 0,
    treasures: [STRAW_HAT, HU_BING, SMALL_HU, SECOND_HU],
  });
  plant({ kind: "setCash", seat: 1, cash: Math.max(snap().players[1].cash, 5000) });
  const propertyId = "prop-hanzhong";
  plant({
    kind: "grantProperty",
    seat: 0,
    propertyId,
    level: level === "max" ? engine.catalog.get(propertyId)!.maxLevel : level,
  });
  plant({ kind: "placePlayer", seat: 1, position: engine.tileIndexOfProperty(propertyId) });
  plant({ kind: "armVisitor", propertyId, ownerSeat: 0 });
  plant({
    kind: "armPhase",
    phase: "Playing",
    activeIndex: 1,
    turnPhase: "AwaitingTreasureOwner",
  });
  return propertyId;
}

beforeAll(async () => {
  ensureGameDom();
  // 安装 document 后再加载 Base UI 消费链与 controller 图。
  const screenMod = await import("@app/screens/game/GameScreen");
  const ctrlMod = await import("@app/controllers/controller");
  ({ LocalController } = await import("@app/controllers/local"));
  GameScreen = screenMod.GameScreen;
  // 接线测试通过进程内引擎执行命令，再同步本席视图。
  const Base = ctrlMod.GameController;
  class WiringControllerImpl extends Base {
    constructor(private readonly e: GameEngine) {
      super(e);
    }
    protected override get mySeat(): number {
      return 0;
    }

    protected override submitCommand(cmd: PlayerCommand, decisionPoint: string): void {
      if (cmd.type === "pickCapital" || cmd.type === "setAutoPilot")
        throw new Error(`接线场景不接受 ${cmd.type}`);
      if (
        (cmd.type === "resolveTreasureOwner" || isBankruptcyDecisionCommand(cmd)) &&
        decisionPoint !== this.seatView.decisionPoint
      )
        throw new Error("卷轴未提交原决策点");
      this.e.submitCommand(cmd); // 引擎统一命令口:校验全在,违例当场抛(零兜底)
      if (
        cmd.type === "resolveTreasureOwner" ||
        isBankruptcyDecisionCommand(cmd) ||
        (cmd.type === "useJinnang" && cmd.cardId === null)
      ) {
        this.receiveEvents();
      } else this.resync();
    }
    private readDecision(): SeatDecision {
      let decision: SeatDecision = { decisionPoint: null };
      if (this.e.turnPhase === "AwaitingReaction") return reactionFrame(this.e, this.mySeat);
      if (this.e.decisionOwner === this.mySeat && this.e.turnPhase === "AwaitingDecision") {
        decision = {
          decisionPoint: `落地-${this.e.turnNumber}`,
          decisionOptions: landDecisionOf(this.e),
        };
      } else if (this.e.decisionOwner === this.mySeat && this.e.turnPhase === "AwaitingJinnang") {
        decision = {
          decisionPoint: `出牌-${this.e.turnNumber}`,
          decisionOptions: { kind: "playJinnang" },
        };
      } else if (
        this.e.decisionOwner === this.mySeat &&
        this.e.turnPhase === "AwaitingTreasureOwner"
      ) {
        decision = {
          decisionPoint: `珍宝-${this.e.turnNumber}`,
          decisionOptions: treasureDecisionOf(this.e),
        };
      } else if (
        this.e.decisionOwner === this.mySeat &&
        this.e.turnPhase === "AwaitingBankruptcySettle"
      ) {
        const decisionOptions = bankruptcyDecisionOf(this.e);
        decision = {
          decisionPoint: `清算-${this.e.turnNumber}-${decisionOptions.debt.amount}`,
          decisionOptions,
        };
      }
      return decision;
    }

    // 测试侧重灌口(protected sync 的公开面;种植后调)。
    resync(): void {
      this.acceptSeatSummary(
        seatSummary(this.e, this.mySeat, this.readDecision()),
        performance.now(),
      );
      this.sync();
    }

    receiveEvents(frame = seatEventBatch(this.e, this.mySeat)): void {
      this.acceptSeatEvents({ ...frame, ...this.readDecision() }, performance.now());
      this.sync();
    }
  }
  newWiringController = (e) => new WiringControllerImpl(e);
});

beforeEach(() => {
  screen.resetStores();
  // 棋子按动画时间轴判定到格，计时器唤醒时同步推进单调时间。
  clock = installControlledClock({ monotonic: true });
});

afterEach(async () => {
  localStorage.removeItem("dafung.warlordCategory");
  await settle(); // 原生异步测量余拍也包进 act,再卸组件执行各自的定时器清理
  screen.cleanup();
  setAudio(null);
  clock.restore();
});

afterAll(async () => {
  // 排干 React 调度器余拍:release 后再触发会在无 window 环境抛
  // 「window is not defined」——window 还在时让完这一拍再拆 happy-dom。
  await new Promise((r) => setTimeout(r, 0));
  await releaseHappyDom();
});

it.each(["no-preference", "reduce"] as const)(
  "按权威顺序开签，右栏草选可改选和取消，确认才迁入并钤一次筑章（%s）",
  async (motion) => {
    const device = (window as unknown as HappyDomWindow).happyDOM.settings.device;
    device.prefersReducedMotion = motion;
    try {
      const controller = new LocalController(
        MAP,
        { seats: SEATS.slice(0, 2), seed: SEED, mapId: "guanzhong", botStepMs: BOT_STEP_MS },
        roomClock,
      );
      setController(controller);
      const el = screen.mount(<GameScreen preparing />);
      const { capital, snapshot } = controller.seatView;
      const option = capital!.options.find((candidate) => candidate.available)!;
      const city = el.querySelector(TESTIDS.city(option.tileIndex))!;
      const sounds = recordAudio();
      const panel = el.querySelector('aside[aria-label="对局操作"]')!;
      const title = () => panel.querySelector("h2")?.textContent;
      const shownOrder = () =>
        Array.from(
          panel.querySelectorAll('ol[aria-label="选择都城的顺序"] > li'),
          (entry) => entry.textContent,
        );
      const order = snapshot.draftOrder.map((seat) => snapshot.players[seat].guohao);

      click(city);
      expect(controller.seatView.capital?.selectedOption).toBeNull();
      screen.render(<GameScreen preparing={false} />);
      expect(title()).toBe(motion === "reduce" ? "选择都城" : "抽签");
      expect(shownOrder()).toEqual(order);
      expect(panel.querySelector('[aria-current="step"]')?.textContent).toBe(
        order[motion === "reduce" ? snapshot.currentDraftIndex : 0],
      );
      expect((q(panel, TESTIDS.confirmCapitalOk) as HTMLButtonElement | null)?.disabled).toBe(true);

      for (const { tileIndex, cost } of capital!.options) {
        expect(q(panel, TESTIDS.capitalCandidate(tileIndex))!.textContent).toContain(
          formatMoney(cost),
        );
      }
      // 翻签尚未结束时，右栏和沙盘已可操作同一草选。
      click(q(panel, TESTIDS.capitalCandidate(option.tileIndex))!);
      expect(controller.seatView.capital?.selectedOption).toEqual(option);
      expect(panel.querySelector('[aria-current="step"]')?.textContent).toBe(
        order[snapshot.currentDraftIndex],
      );
      expect(title()).toBe("选择都城");
      expect(city.getAttribute("aria-pressed")).toBe("true");
      expect(panel.textContent).toContain(formatMoney(option.cost));
      expect(panel.textContent).toContain(formatMoney(snapshot.players[0].cash - option.cost));
      expect(panel.textContent).toContain(
        formatMoney(MAP.catalog.get(option.propertyId)!.resupply),
      );
      expect(docQ(T.tileDetailScroll) === null).toBe(true);
      click(q(panel, TESTIDS.capitalCandidate(option.tileIndex))!);
      await settle();
      expect(controller.seatView.capital?.selectedOption).toBeNull();
      expect((q(panel, TESTIDS.confirmCapitalOk) as HTMLButtonElement).disabled).toBe(true);
      expect(city.getAttribute("aria-pressed")).toBe("false");
      expect(controller.seatView.snapshot.players[0]).toMatchObject({
        capitalIndex: -1,
        cash: snapshot.players[0].cash,
      });
      click(city);
      const confirm = docQ(TESTIDS.confirmCapitalOk)!;
      const pointer = { bubbles: true, pointerType: "touch", pointerId: 1, isPrimary: true };
      // 在确认钮上滑动，WebView 抬指补发的点击不能提交。下一次轻触仍然有效。
      act(() => {
        confirm.dispatchEvent(new PointerEvent("pointerdown", pointer));
        confirm.dispatchEvent(new PointerEvent("pointermove", { ...pointer, clientY: 30 }));
        confirm.dispatchEvent(new PointerEvent("pointerup", { ...pointer, clientY: 30 }));
        confirm.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
      });
      expect(controller.seatView.capital?.selectedOption).toEqual(option);
      act(() => {
        confirm.dispatchEvent(new PointerEvent("pointerdown", pointer));
        confirm.dispatchEvent(new PointerEvent("pointerup", pointer));
        confirm.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
      });
      expect((confirm as HTMLButtonElement).disabled).toBe(true);
      click(confirm);
      await settle();
      const settled = controller.seatView.snapshot.players[0];
      expect(settled).toMatchObject({
        capitalIndex: option.tileIndex,
        position: option.tileIndex,
        cash: snapshot.players[0].cash - option.cost,
      });
      const seal = q(el, TESTIDS.fxSeal("筑"));
      if (!seal) throw new Error("定都后缺少筑章");
      if (motion === "no-preference") {
        expect(sounds).not.toContain("stamp");
        act(() => {
          for (let i = 0; i < 2; i++) {
            seal.dispatchEvent(
              new AnimationEvent("animationend", { animationName: "fx-seal-slam", bubbles: true }),
            );
          }
        });
      }
      expect(sounds.filter((sound) => sound === "stamp")).toEqual(["stamp"]);
    } finally {
      act(() => {
        device.prefersReducedMotion = "no-preference";
      });
    }
  },
);

it("银两不足仍可从沙盘草选比较，右栏与城格同时选中，确认不可用", () => {
  localStorage.setItem(E2E_DEBUG_BRIDGE_KEY, "1");
  try {
    const controller = new LocalController(
      MAP,
      { seats: SEATS.slice(0, 2), seed: SEED, mapId: "guanzhong" },
      roomClock,
    );
    setController(controller);
    const { tileIndex, cost } = controller.seatView.capital!.options[1];
    controller.plantForDebug({ kind: "setCash", seat: 0, cash: cost - 1 });
    const el = screen.mount(<GameScreen />);
    const city = el.querySelector(TESTIDS.city(tileIndex))!;
    click(city);
    expect(city.getAttribute("aria-pressed")).toBe("true");
    expect(q(el, TESTIDS.capitalCandidate(tileIndex))?.getAttribute("aria-pressed")).toBe("true");
    const confirm = q(el, TESTIDS.confirmCapitalOk) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    click(confirm);
    click(city);
    expect(controller.seatView.capital?.selectedOption).toBeNull();
    expect(controller.seatView.snapshot.players[0]).toMatchObject({
      cash: cost - 1,
      capitalIndex: -1,
    });
  } finally {
    localStorage.removeItem(E2E_DEBUG_BRIDGE_KEY);
  }
});

it("电脑首选在棋盘首画后翻签和落印，第二签不能覆盖首签候选", async () => {
  const seats = Array.from({ length: 6 }, (_, index) => ({
    name: `座 ${index + 1}`,
    isBot: index !== 0,
    guohao: index === 0 ? "魏" : undefined,
  }));
  const controller = new LocalController(
    MAP,
    { seats, seed: 1, mapId: "guanzhong", botStepMs: BOT_STEP_MS },
    roomClock,
  );
  setController(controller);
  const el = screen.mount(<GameScreen preparing />);
  const { players, draftOrder, currentDraftIndex } = controller.seatView.snapshot;
  expect(currentDraftIndex).toBe(1);
  const [first, second] = draftOrder.map((seat) => players[seat]);
  const active = () => el.querySelector('[aria-current="step"]')?.textContent;
  const pawn = () => el.querySelector(`[data-token-player="${first.id}"]`);
  await clock.advance(FX.capitalRaiseMs);
  screen.render(<GameScreen preparing={false} />);
  expect(active()).toBe(first.guohao);
  expect(pawn()?.getAttribute("data-pawn-tile")).toBeNull();
  for (const tile of [5, 20, 14]) expect(q(el, TESTIDS.capitalCandidate(tile)) !== null).toBe(true);
  await clock.advance(CAPITAL_DRAW.flipMs + 5 * CAPITAL_DRAW.stepMs + CAPITAL_DRAW.holdMs);
  expect(active()).toBe(first.guohao);
  expect(pawn()?.getAttribute("data-pawn-tile")).toBe(String(first.capitalIndex));
  expect(q(el, TESTIDS.fxSeal("筑")) !== null).toBe(true);
  await clock.advance(FX.capitalRaiseMs);
  expect(active()).toBe(second.guohao);
});

it("两席同批建都按次落印扣款，本席首动可直接选牌且手动切页不被抢回", async () => {
  const controller = new LocalController(
    MAP,
    { seats: SEATS.slice(0, 2), seed: 1, mapId: "guanzhong", botStepMs: BOT_STEP_MS },
    roomClock,
  );
  setController(controller);
  const el = screen.mount(<GameScreen withBroadcast />);
  const choice = controller.seatView.capital!.options[0];
  click(q(el, TESTIDS.capitalCandidate(choice.tileIndex))!);
  const confirm = q(el, TESTIDS.confirmCapitalOk)!;
  click(confirm);
  click(confirm);
  await settle();
  const [first, last] = controller.seatView.snapshot.players;
  const position = () =>
    el.querySelector(`[data-token-player="${last.id}"]`)?.getAttribute("data-pawn-tile");
  const panel = el.querySelector('aside[aria-label="对局操作"]')!;
  expect(first.cash).toBe(MAP.startingCash - choice.cost);
  expect(q(el, TESTIDS.jinnangToggle)?.getAttribute("aria-selected")).toBe("true");
  const stone = q(el, TESTIDS.jinnangCard("投石"))!;
  using _hit = spyOn(document, "elementFromPoint").mockReturnValue(stone);
  point(stone, "pointerdown");
  const reading = () => q(el, TESTIDS.selectedJinnangText)?.parentElement?.textContent;
  expect(reading()).toContain("可攻击 1 城");
  expect(reading()).not.toContain(MAP.board.at(last.capitalIndex).name);
  expect(controller.seatView.jinnang!.selectedHandIndex).toBeNull();
  expect(position()).toBeNull();
  expect(q(el, TESTIDS.seatCash(1))?.textContent).toBe(String(MAP.startingCash));
  expect(q(el, TESTIDS.seatCash(0))?.textContent).toBe(String(first.cash));
  expect(panel.textContent).not.toContain("定都");
  await clock.advance(FX.capitalRaiseMs);
  expect(reading()).toContain(MAP.board.at(last.capitalIndex).name);
  point(stone, "pointercancel");
  expect(position()).toBe(String(last.capitalIndex));
  expect(q(el, TESTIDS.seatCash(1))?.textContent).toBe(String(last.cash));
  expect(panel.textContent).not.toContain("定都");
  click(q(el, TESTIDS.pileBroadcast)!);
  expect(panel.textContent).toContain(formatMoney(last.cash));
  click(q(el, TESTIDS.pileTreasures)!);
  await clock.advance(FX.capitalRaiseMs);
  expect(q(el, TESTIDS.pileTreasures)?.getAttribute("aria-selected")).toBe("true");
});

it("中原争霸八席从旁观选都推进到本席唯一候选，建城后八枚棋子各自入都", async () => {
  const map = loadMap(rawZhongyuanData);
  const seats = Array.from({ length: 8 }, (_, seat) => ({
    name: `座 ${seat + 1}`,
    isBot: seat !== 0,
    guohao: seat === 0 ? "魏" : undefined,
  }));
  const controller = new LocalController(
    map,
    { seats, seed: 7, mapId: "zhongyuan", botStepMs: BOT_STEP_MS },
    roomClock,
  );
  setController(controller);
  const el = screen.mount(<GameScreen />);
  const panel = el.querySelector('aside[aria-label="对局操作"]')!;
  const observing = controller.seatView.snapshot;
  await settle();
  await clock.advance(FX.capitalRaiseMs);
  const actor = observing.players[observing.currentSetupPlayerIndex];
  expect(observing.draftOrder.at(-1)).toBe(0);
  expect(panel.querySelector('header [role="status"]')?.textContent).toBe(
    `${actor.guohao} ${observing.currentDraftIndex + 1}/8`,
  );
  expect(panel.querySelector('[aria-current="step"]')?.textContent).toBe(actor.guohao);
  expect(q(panel, TESTIDS.confirmCapitalOk) === null).toBe(true);
  const [otherChoice] = observing.offeredCapitals;
  click(q(panel, TESTIDS.capitalCandidate(otherChoice))!);
  expect(q(panel, T.tileDetailScroll)).not.toBeNull();
  expect(controller.seatView.capital).toBeNull();

  for (let i = observing.currentDraftIndex; i < 7; i++) await clock.advance(BOT_STEP_MS);
  await settle();
  const { capital, snapshot } = controller.seatView;
  expect(snapshot.currentSetupPlayerIndex).toBe(0);
  expect(panel.querySelector('[aria-current="step"]')?.textContent).toBe("魏");
  expect(capital?.options).toHaveLength(1);
  const [option] = capital!.options;
  const previous =
    snapshot.players[snapshot.draftOrder[snapshot.currentDraftIndex - 1]].capitalIndex;
  click(el.querySelector(TESTIDS.city(option.tileIndex))!);
  click(q(panel, TESTIDS.confirmCapitalOk)!);
  await settle();

  const settled = controller.seatView.snapshot;
  expect(settled.phase).toBe("Playing");
  const capitals = [previous, option.tileIndex];
  const stamps = useFxStore
    .getState()
    .seals.filter((seal) => seal.char === "筑" && capitals.includes(seal.tileIndex))
    .map((seal) => seal.tileIndex);
  expect(stamps).toEqual([option.tileIndex]);
  expect(q(el, TESTIDS.pileButtons)).toBeNull();
  expect(panel.textContent).toContain(formatMoney(option.cost));
  expect(panel.textContent).toContain(formatMoney(map.startingCash - option.cost));
  await clock.advance(FX.capitalRaiseMs);
  const tabs = q(el, TESTIDS.pileButtons)!.querySelectorAll('[role="tab"]');
  expect(Array.from(tabs, (tab) => tab.getAttribute("data-testid"))).toEqual([
    TESTIDS.jinnangToggle,
    TESTIDS.pileTreasures,
    TESTIDS.pileSkills,
  ]);
  expect(tabs[0].getAttribute("aria-selected")).toBe("true");
  expect(settled.players[0]).toMatchObject({
    capitalIndex: option.tileIndex,
    position: option.tileIndex,
    cash: map.startingCash - option.cost,
  });
  expect(settled.players.map((player) => player.position)).toEqual(
    settled.players.map((player) => player.capitalIndex),
  );
  expect(new Set(settled.players.map((player) => player.capitalIndex))).toEqual(
    new Set(map.board.tiles.map((tile) => tile.index)),
  );
});

it("四席普通出牌时返回只请求离局，继续对局和再次返回均不结束出牌", () => {
  using back = androidBack();
  useGameStore.getState().setScreen("game");
  const { snap } = startGame([
    { kind: "giveJinnang", seat: 0, cards: ["火烧连营"] },
    { kind: "armPhase", activeIndex: 0, turnPhase: "AwaitingJinnang" },
  ]);
  const before = snap();
  back.press();
  click(docQ(T.confirmCancel)!);
  back.press();
  expect(docQ(T.confirmDialog)).not.toBeNull();
  back.press();
  expect(docQ(T.confirmDialog)).toBeNull();
  expect(useGameStore.getState().screen).toBe("game");
  expect(snap()).toBe(before);
  back.press();
  click(docQ(T.confirmOk)!);
  expect(useGameStore.getState().screen).toBe("setup");
});

it("安卓选都从非候选快查退到原草选，连退只撤草选、请求离局和继续选都", async () => {
  using back = androidBack();
  const controller = new LocalController(
    MAP,
    { seats: SEATS.slice(0, 2), seed: SEED, mapId: "guanzhong", botStepMs: BOT_STEP_MS },
    roomClock,
  );
  setController(controller);
  const el = screen.mount(<GameScreen />);
  await settle();
  const option = controller.seatView.capital?.options[1];
  if (!option?.available) throw new Error("选都场景的第二个候选须可建城");
  const city = el.querySelector(TESTIDS.city(option.tileIndex))!;
  const candidate = docQ(TESTIDS.capitalCandidate(option.tileIndex))!;
  click(city);
  await settle();
  const decision = controller.seatView.decisionPoint;
  const cash = controller.seatView.snapshot.players[0].cash;
  const levels = el.querySelector<HTMLElement>(
    'section[aria-label="选择都城"] [data-peek-scroll]',
  )!;
  levels.scrollTop = 32;
  click(docQ(T.cityLevels(option.tileIndex))!);
  expect(docQ(T.cityLevelsDialog)?.textContent).toContain(MAP.board.at(option.tileIndex).name);
  back.press();
  expect(docQ(T.cityLevelsDialog)).toBeNull();
  expect(controller.seatView.capital?.selectedOption).toEqual(option);
  const other = MAP.board.tiles.find(
    ({ index }) => !controller.seatView.snapshot.offeredCapitals.includes(index),
  )!;
  click(el.querySelector(TESTIDS.city(other.index))!);
  expect(docQ(T.tileDetailScroll)).not.toBeNull();
  click(q(docQ(T.tileDetailScroll)!, T.cityLevels(other.index))!);
  expect(docQ(T.cityLevelsDialog)?.textContent).toContain(other.name);
  back.press();
  expect(docQ(T.cityLevelsDialog)).toBeNull();
  expect(docQ(T.tileDetailScroll)).not.toBeNull();
  back.press();
  expect(docQ(T.tileDetailScroll)).toBeNull();
  expect(levels.isConnected && levels.scrollTop).toBe(32);
  expect(controller.seatView.decisionPoint).toBe(decision);
  expect(controller.seatView.snapshot.players[0].cash).toBe(cash);
  expect(docQ(TESTIDS.confirmCapitalOk)?.closest("[hidden]")).toBeNull();
  expect(controller.seatView.capital?.selectedOption).toEqual(option);
  expect(city.getAttribute("aria-pressed")).toBe("true");
  expect(candidate.getAttribute("aria-pressed")).toBe("true");
  expect(candidate.textContent).toBe(`贰${city.getAttribute("aria-label")}`);
  back.press();
  expect(controller.seatView.capital?.selectedOption).toBeNull();
  expect(docQ(TESTIDS.modalRestore)).toBeNull();
  expect(docQ(T.confirmDialog)).toBeNull();
  back.press();
  expect(docQ(T.confirmDialog)).not.toBeNull();
  back.press();
  expect(docQ(T.confirmDialog)).toBeNull();
  expect(docQ(TESTIDS.modalMinimize)).toBeNull();
  click(el.querySelector(TESTIDS.city(option.tileIndex))!);
  expect(controller.seatView.capital?.selectedOption).toEqual(option);
  expect(controller.seatView.snapshot.players[0].capitalIndex).toBe(-1);
});

const touch = { bubbles: true, pointerType: "touch", isPrimary: true, pointerId: 7 };

function point(at: Element, type: string, clientX = 750, clientY = 54) {
  act(() => {
    at.dispatchEvent(
      new PointerEvent(type, { ...touch, clientX, clientY, detail: type === "click" ? 1 : 0 }),
    );
  });
}

it.each(["设置", "玩家详情", "战报"])(
  "购地收起%s后首触可开菜单，返回仍由本席决定是否购地",
  async (previous) => {
    using back = androidBack();
    const { el, engine, plant, writeEngine, snap } = startGame([
      { kind: "armPhase", activeIndex: 0, turnPhase: "Roll" },
      { kind: "pinDice", channel: "march", values: [1] },
    ]);
    const [start, landing] = unownedRoute(engine, 2);
    plant({ kind: "placePlayer", seat: 0, position: start.index });
    const menu = () => q(el, TESTIDS.settingsButton)!;
    click(previous === "玩家详情" ? q(el, TESTIDS.topbarOverview)! : menu());
    await settle();
    if (previous === "战报") {
      click(docQ(TESTIDS.settingsWarReport)!);
      await settle();
    }
    const original = docQ(
      previous === "玩家详情"
        ? TESTIDS.warlordsOverview
        : previous === "战报"
          ? TESTIDS.logDrawer
          : TESTIDS.settingsDialog,
    )!;
    expectActiveDialog(original);
    writeEngine((e) => e.submitCommand({ type: "rollAndMove" }));
    await settle();
    expect(original.closest("[hidden]") !== null).toBe(true);
    const buy = docQ(TESTIDS.actionButton("buy"))!;
    using hit = spyOn(document, "elementFromPoint").mockReturnValue(menu());
    point(menu(), "pointerdown");
    point(menu(), "pointerup");
    await settle();
    if (previous === "战报") {
      expect(docQ(TESTIDS.logDrawer) === original).toBe(true);
      expectActiveDialog(original);
      back.press();
      await settle();
    }
    const settings = docQ(TESTIDS.settingsDialog)!;
    if (previous === "设置") expect(settings === original).toBe(true);
    expectActiveDialog(settings);
    back.press();
    await settle();
    expect(docQ(TESTIDS.settingsDialog) === null).toBe(true);
    if (previous === "玩家详情") {
      const seat = q(el, TESTIDS.seatLocate(2))!;
      hit.mockReturnValue(seat);
      point(seat, "pointerdown");
      await clock.advance(500);
      point(seat, "pointerup");
      const visible = docQ(TESTIDS.warlordsOverview)!;
      expectActiveDialog(visible);
      expect(visible.querySelector('[aria-pressed="true"]')?.getAttribute("aria-label")).toBe(
        `查看${snap().players[2].guohao}的详情`,
      );
      back.press();
      await settle();
    }
    expect(docQ(TESTIDS.actionButton("buy")) === buy).toBe(true);
    expect(engine.findOwner(landing.propertyId)).toBeNull();
    click(buy);
    expect(engine.findOwner(landing.propertyId)?.id).toBe(engine.players[0].id);
  },
);

it("关中首按结束出牌和不取，WebView 未派发 click 也各只发一笔命令", async () => {
  const { engine, plant, writeEngine } = startGame([
    { kind: "giveJinnang", seat: 0, cards: ["急行令"] },
    { kind: "armPhase", activeIndex: 0, turnPhase: "AwaitingJinnang" },
    { kind: "pinDice", channel: "march", values: [1] },
  ]);
  const [start, landing] = unownedRoute(engine, 2);
  plant({ kind: "placePlayer", seat: 0, position: start.index });
  const pass = docQ(TESTIDS.actionbarPass)!;
  using hit = spyOn(document, "elementFromPoint").mockReturnValue(pass);
  using commands = spyOn(engine, "submitCommand");
  point(pass, "pointerdown");
  await clock.advance(756, { stalled: true });
  expect(commands).not.toHaveBeenCalled();
  point(pass, "pointerup");
  expect(engine.turnPhase).toBe("Roll");
  writeEngine((e) => e.submitCommand({ type: "rollAndMove" }));
  const skip = docQ(TESTIDS.actionButton("skip"))!;
  hit.mockReturnValue(skip);
  point(skip, "pointerdown", 665, 358);
  point(skip, "pointerup", 665, 358);
  await settle();
  expect(engine.activeIndex).toBe(1);
  expect(engine.findOwner(landing.propertyId)).toBeNull();
  expect(commands.mock.calls.map(([cmd]) => cmd.type)).toEqual([
    "useJinnang",
    "rollAndMove",
    "endDecision",
  ]);
});

it("首按滑出、失焦、遮挡、取消或换代不提交，尾击不穿透，仍可无触点激活", async () => {
  const { engine, plant } = startGame([
    { kind: "giveJinnang", seat: 0, cards: ["急行令"] },
    { kind: "armPhase", activeIndex: 0, turnPhase: "AwaitingJinnang" },
  ]);
  const pass = docQ(TESTIDS.actionbarPass)!;
  using hit = spyOn(document, "elementFromPoint").mockReturnValue(pass);
  for (const interrupt of [
    "pointercancel",
    "lostpointercapture",
    "slide",
    "outside",
    "blur",
    "cover",
  ]) {
    point(pass, "pointerdown");
    if (interrupt === "slide") point(pass, "pointermove", 723);
    else if (interrupt === "outside") {
      hit.mockReturnValueOnce(document.body);
      point(pass, "pointermove", 748);
    } else if (interrupt === "blur") window.dispatchEvent(new Event("blur"));
    else if (interrupt === "cover") hit.mockReturnValueOnce(document.body);
    else point(pass, interrupt);
    point(pass, "pointerup");
    point(pass, "click");
    expect(engine.turnPhase, interrupt).toBe("AwaitingJinnang");
  }
  point(pass, "pointerdown");
  plant({ kind: "armPhase", activeIndex: 0, turnPhase: "Roll" });
  plant({ kind: "armPhase", activeIndex: 0, turnPhase: "AwaitingJinnang" });
  const fresh = docQ(TESTIDS.actionbarPass)!;
  hit.mockReturnValue(fresh);
  point(fresh, "pointerup");
  act(() => {
    fresh.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
  });
  expect(engine.turnPhase).toBe("AwaitingJinnang");
  click(fresh);
  expect(engine.turnPhase).toBe("Roll");
  await settle();
});

it("首按珍宝和连切三签只认当前触点，迟到的兼容点击不切回旧签", async () => {
  const { el } = startGame([{ kind: "armPhase", activeIndex: 0, turnPhase: "Roll" }]);
  using hit = spyOn(document, "elementFromPoint");
  const hand = docQ(TESTIDS.jinnangToggle)!;
  const skills = docQ(TESTIDS.pileSkills)!;
  const treasures = docQ(TESTIDS.pileTreasures)!;
  expect(hand.getAttribute("aria-selected")).toBe("true");
  let previous = hand;
  for (const tab of [treasures, treasures, skills, hand, skills]) {
    const target = tab === skills ? tab : tab.querySelector("span")!;
    hit.mockReturnValue(target);
    point(target, "pointerdown");
    point(target, "pointerup");
    expect(tab.getAttribute("aria-selected")).toBe("true");
    point(previous, "click");
    expect(tab.getAttribute("aria-selected")).toBe("true");
    previous = tab;
  }
  // 查城接管后回到同一个可用页签，不得续接上个窗口的触点。
  hit.mockReturnValue(hand);
  point(hand, "pointerdown");
  click(el.querySelector(TESTIDS.city(1))!);
  click(docQ(T.scrollClose)!);
  point(hand, "pointerup");
  expect(skills.getAttribute("aria-selected")).toBe("true");
  click(hand);
  expect(hand.getAttribute("aria-selected")).toBe("true");
  await settle();
});

it("购地就绪可立即操作，等待时逐格到达县城，恢复同一抉择后扣款进驻并领取开疆拓土", async () => {
  using back = androidBack();
  localStorage.setItem(E2E_DEBUG_BRIDGE_KEY, "1");
  try {
    const controller = new LocalController(
      MAP,
      { seats: SEATS.slice(0, 2), seed: 6727, mapId: "guanzhong", botStepMs: BOT_STEP_MS },
      roomClock,
    );
    controller.plantForDebug({ kind: "pinDice", channel: "march", values: [6] });
    setController(controller);
    const el = screen.mount(<GameScreen withBroadcast />);
    const { tileIndex: capital } = controller.seatView.capital!.options.find(
      ({ available, tileIndex }) =>
        available && MAP.catalog.get(MAP.board.at(tileIndex + 6).propertyId)!.tier === "县",
    )!;
    const landing = MAP.board.at(capital + 6);
    const opening = controller.seatView.snapshot;
    expect(opening.players.every((p) => p.jinnangHandCount === 0 && p.treasures.length === 0)).toBe(
      true,
    );
    click(el.querySelector(TESTIDS.city(capital))!);
    click(docQ(TESTIDS.confirmCapitalOk)!);
    await clock.advance(BOT_STEP_MS);
    const started = controller.seatView.snapshot;
    expect(started).toMatchObject({ activeIndex: opening.draftOrder[0], round: 1 });
    const [self, other] = started.players;
    expect(self.jinnangHand.length).toBeGreaterThan(0);
    expect(self.jinnangHand).toHaveLength(self.jinnangHandCount);
    expect(self.treasures).toHaveLength(MAP.startingTreasures);
    expect(other.jinnangHand).toEqual([]);
    expect(other.jinnangHandCount).toBeGreaterThan(0);
    expect(q(el, TESTIDS.seatAttr(1, "hand"))?.textContent).toBe(String(other.jinnangHandCount));
    act(() => {
      controller.plantForDebug({ kind: "armPhase", round: 8, turnNumber: 15 });
      controller.plantForDebug({ kind: "armFirstTrend", name: "开疆拓土" });
      // 购地同批会执行下一席的出牌，避开过河拆桥对本席手牌的影响。
      controller.plantForDebug({ kind: "giveJinnang", seat: 1, cards: [] });
      controller.plantForDebug({
        kind: "setJinnangPiles",
        deck: ["急行令", "急行令"],
        discard: [],
      });
    });
    const sidebar = el.querySelector('aside[aria-label="对局操作"]')!;
    const viewport = sidebar.querySelector<HTMLElement>("[data-peek-scroll]")!;
    click(q(sidebar, TESTIDS.pileTreasures)!);
    viewport.scrollTop = 72;
    if (controller.seatView.snapshot.turnPhase === "AwaitingJinnang")
      click(q(el, TESTIDS.actionbarPass)!);
    await settle();
    expect(controller.seatView.snapshot.turnPhase).toBe("Roll");
    await clock.advance(AUTO_ROLL_DELAY_MS + 1);
    const { snapshot, decisionOptions } = controller.seatView;
    expect(snapshot.lastMove).toMatchObject({
      from: capital,
      traversed: [1, 2, 3, 4, 5, 6].map((step) => MAP.board.at(capital + step).index),
      landIndex: landing.index,
    });
    const pawn = el.querySelector(`[data-token-player="${snapshot.players[0].id}"]`)!;
    expect(pawn.getAttribute("data-pawn-tile")).toBeNull();
    expect((docQ(TESTIDS.actionButton("buy")) as HTMLButtonElement).disabled).toBe(false);
    await act(async () => nextFrame());
    expect(sidebar.querySelector('[aria-label="掷骰 6 点"]')).not.toBeNull();
    for (const progress of ["0/6", "1/6", "2/6", "3/6", "4/6", "5/6"]) {
      expect(sidebar.textContent).toContain(progress);
      expect(pawn.getAttribute("data-pawn-tile")).not.toBe(String(landing.index));
      await clock.frames(MARCH.maxSegMs);
    }
    expect(q(sidebar, TESTIDS.landDecision)?.textContent).toContain(landing.name);
    expect(sidebar.textContent).not.toContain(`到达${landing.name}`);
    expect(sidebar.textContent).toContain("6/6");
    expect(pawn.getAttribute("data-pawn-tile")).toBe(String(landing.index));
    expect(decisionOptions).toMatchObject({
      kind: "landDecision",
      landing: { propertyId: landing.propertyId, tileIndex: landing.index },
      options: [
        { command: "buyProperty", cost: 1500 },
        { command: "endDecision", cost: 0 },
      ],
    });
    act(() => {
      const seatView = useGameStore.getState().seatView!;
      const clearedSnapshot = { ...snapshot, choices: [], lastLandOutcome: null };
      useGameStore.setState({
        seatView: { ...seatView, snapshot: clearedSnapshot },
        snapshot: clearedSnapshot,
      });
    });
    const decision = q(sidebar, TESTIDS.landDecision) as HTMLElement;
    const purchaseBalance = snapshot.players[0].cash - 1000;
    expect(decision.textContent).toContain("城价1500 两");
    expect(decision.textContent).toContain("开疆拓土+500 两");
    expect(decision.textContent).toContain(`购后余银${formatMoney(purchaseBalance)}`);
    expect(decision.textContent).toContain(formatMoney(75));
    expect(snapshot.players[0].properties).not.toContainEqual(
      expect.objectContaining({ propertyId: landing.propertyId }),
    );
    const decisionPoint = controller.seatView.decisionPoint;
    click(q(decision, T.cityLevels(landing.index))!);
    expect(docQ(T.cityLevelsDialog)?.textContent).toContain(landing.name);
    back.press();
    expect(docQ(T.cityLevelsDialog)).toBeNull();
    expect(decision.hidden).toBe(false);
    expect(controller.seatView.decisionPoint).toBe(decisionPoint);
    const mapCity = el.querySelector(TESTIDS.city(MAP.board.next(landing.index)))!;
    click(mapCity);
    expect(docQ(T.tileDetailScroll) === null).toBe(true);
    click(q(sidebar, TESTIDS.modalMinimize)!);
    expect(decision.hidden).toBe(true);
    click(mapCity);
    expect(docQ(T.tileDetailScroll)).not.toBeNull();
    click(docQ(T.scrollClose)!);
    expect(decision.hidden).toBe(false);
    expect(controller.seatView.decisionPoint).toBe(decisionPoint);
    const buy = q(decision, TESTIDS.actionButton("buy")) as HTMLButtonElement;
    const skip = q(decision, TESTIDS.actionButton("skip")) as HTMLButtonElement;
    using _hit = spyOn(document, "elementFromPoint").mockReturnValue(buy);
    point(buy, "pointerdown");
    point(buy, "pointerup");
    point(buy, "click");
    expect(buy.disabled && skip.disabled).toBe(true);
    await settle();
    const settled = controller.seatView.snapshot;
    expect(settled.players[0].cash).toBe(purchaseBalance);
    expect(q(el, TESTIDS.worldTrend)?.getAttribute("aria-label")).toContain("本席已领 500 两");
    expect(settled.players[0].jinnangHand).toEqual(snapshot.players[0].jinnangHand);
    expect(settled.players[0].properties).toContainEqual(
      expect.objectContaining({ propertyId: landing.propertyId, level: 1, defense: 40 }),
    );
    expect(settled.activeIndex).toBe(1);
    expect(q(sidebar, TESTIDS.landDecision)).toBeNull();
    expect(q(sidebar, TESTIDS.pileTreasures)?.getAttribute("aria-selected")).toBe("true");
    expect(viewport.scrollTop).toBe(72);
    expect(sidebar.textContent).not.toContain(`购得${landing.name}`);
    click(q(sidebar, TESTIDS.pileBroadcast)!);
    const receipt = sidebar.querySelector('[aria-label="事件播报"]');
    expect(receipt?.textContent).toContain(`购得${landing.name}`);
    expect(receipt?.textContent).toContain(`余银 ${formatMoney(settled.players[0].cash)}`);
    const purchase = broadcastTrigger(viewport, `购得${landing.name}`);
    expect(purchase.textContent).toContain("−1500 两");
    expect(purchase.textContent).toContain("开疆拓土 +500 两");
  } finally {
    localStorage.removeItem(E2E_DEBUG_BRIDGE_KEY);
  }
});

it.each([
  [21, 20, "upgrade"],
  [11, 11, "upgrade"],
  [11, 11, "skip"],
] as const)(
  "布防后到达受损己城，预览从 %i/30 升至 %i/20，查阅级表后选择 %s",
  (defense, preview, action) => {
    using back = androidBack();
    const engine = seedEngine();
    const [start, city] = unownedRoute(engine, 2);
    const { propertyId } = city;
    for (const op of [
      { kind: "placePlayer", seat: 0, position: start.index },
      { kind: "armPhase", activeIndex: 0, turnPhase: "AwaitingJinnang" },
      { kind: "grantProperty", seat: 0, propertyId, level: 2 },
      { kind: "setDefense", seat: 0, propertyId, defense },
      { kind: "giveJinnang", seat: 0, cards: ["布防"] },
      { kind: "pinDice", channel: "march", values: [1] },
    ] satisfies PlantOp[])
      applyPlant(engine, op);
    engine.submitCommand({ type: "useJinnang", cardId: "布防" });
    engine.submitCommand({ type: "useJinnang", cardId: "布防", targets: [city.index] });
    engine.submitCommand({ type: "rollAndMove" });
    const { controller, el } = mountScrolls(
      engine,
      <GameScreen withBroadcast={action === "upgrade"} />,
    );
    const decision = q(el, TESTIDS.landDecision)!;
    const before = controller.seatView.snapshot.players[0];
    const shield = before.properties.find((holding) => holding.propertyId === propertyId)!.shield!;
    const rows = Array.from(decision.querySelectorAll("tr"), (row) =>
      Array.from(row.cells, (cell) => cell.textContent),
    );
    expect(rows).toContainEqual(["护盾", String(shield[0].points)]);
    expect(rows).toContainEqual(["防御", `${defense}/30`, `${preview}/20`]);
    click(q(decision, T.cityLevels(city.index))!);
    expect(docQ(T.cityLevelsDialog)?.textContent).toContain(city.name);
    back.press();
    expect(docQ(T.cityLevelsDialog)).toBeNull();
    expect(controller.seatView.snapshot.players[0]).toEqual(before);
    click(q(decision, TESTIDS.actionButton(action))!);
    const after = controller.seatView.snapshot.players[0];
    expect(after.cash).toBe(before.cash);
    expect(after.jinnangHand).toEqual(before.jinnangHand);
    expect(after.properties).toContainEqual(
      expect.objectContaining({
        propertyId,
        level: action === "upgrade" ? 3 : 2,
        defense: action === "upgrade" ? preview : defense,
        shield,
      }),
    );
    expect(q(el, TESTIDS.landDecision)).toBeNull();
    if (action === "upgrade") {
      click(q(el, TESTIDS.pileBroadcast)!);
      const receipt = el.querySelector('[aria-label="事件播报"]');
      expect(receipt?.textContent).toContain(`${city.name} 2→3 级`);
      expect(receipt?.textContent).toContain(`${defense}/30→${preview}/20`);
      expect(receipt?.textContent).toContain(`盾 ${shield[0].points}`);
    }
  },
);

it("战报：阅读旧条目时上方新增，保留原条目及其 DOM 身份", async () => {
  const { writeEngine } = startGame();
  writeEngine((e) => {
    for (let i = 0; i < 100; i++) e.logEvent("system", null, `旧战报 ${i}`, `old=${i}`);
  });
  click(docQ(TESTIDS.settingsButton)!);
  click(docQ(TESTIDS.settingsWarReport)!);
  await settle();

  const list = docQ(TESTIDS.logDrawer)!.querySelector("ul")!;
  const findRow = (brief: string) =>
    Array.from(list.children).find((row) => row.textContent?.endsWith(brief));
  const oldRow = findRow("旧战报 0");
  expect(oldRow).toBeDefined();
  act(() => {
    list.scrollTop = 100;
    list.dispatchEvent(new Event("scroll"));
  });

  writeEngine((e) => e.logEvent("system", null, "新战报", "new"));
  expect(list.firstElementChild!.textContent).toContain("新战报");
  expect(findRow("旧战报 0") === oldRow).toBe(true);
});

// happy-dom 不排版。弹窗隐藏时没有可测矩形，显示后按实际条目顺序给出每行位置。
function measureWarRows(list: HTMLUListElement) {
  const hidden = () => list.closest("[hidden]") !== null;
  let top = 0;
  Object.defineProperty(list, "scrollTop", {
    get: () => (hidden() ? 0 : top),
    set: (next: number) => {
      if (!hidden()) top = next;
    },
  });
  Object.defineProperty(list, "getBoundingClientRect", {
    value: () => (hidden() ? new DOMRect() : new DOMRect(0, 98, 474, 226)),
  });
  const rows = Array.from(list.children);
  for (const row of rows) {
    Object.defineProperty(row, "getBoundingClientRect", {
      value: () => {
        if (hidden()) return new DOMRect();
        const index = Array.from(list.children).indexOf(row);
        return new DOMRect(0, 98 + index * 32 - list.scrollTop, 474, 32);
      },
    });
  }
  return rows;
}

it("战报在顶端跟读时清未读，暂收和阅读旧条目期间的新条目留到回顶再清", async () => {
  const { el, writeEngine } = startGame();
  const unread = () => q(el, TESTIDS.settingsUnreadDot) !== null;
  click(docQ(TESTIDS.settingsButton)!);
  expect(unread()).toBe(true);
  click(docQ(TESTIDS.settingsWarReport)!);
  await settle();
  expect(unread()).toBe(false);
  writeEngine((game) => game.logEvent("system", null, "跟读新条目", "latest"));
  expect(unread()).toBe(false);

  const report = docQ(TESTIDS.logDrawer)!;
  const list = report.querySelector("ul")!;
  measureWarRows(list);
  const scroll = (top: number) =>
    act(() => {
      list.scrollTop = top;
      list.dispatchEvent(new Event("scroll"));
    });
  scroll(54);
  click(q(report, TESTIDS.modalMinimize)!);
  await settle();
  writeEngine((game) => game.logEvent("system", null, "暂收时来信", "hidden"));
  expect((q(el, TESTIDS.settingsButton) as HTMLButtonElement).disabled).toBe(true);
  expect(unread()).toBe(true);
  click(docQ(TESTIDS.modalRestore)!);
  await settle();
  expect(unread()).toBe(true);
  expect(list.scrollTop).toBe(86);
  scroll(0);
  expect(unread()).toBe(false);
});

it("从战报进入应答不出，重新可见时继续读原行，后续回执不改变行内位置", async () => {
  const { el, writeEngine } = startGame([
    { kind: "armPhase", activeIndex: 1, turnPhase: "AwaitingJinnang" },
    { kind: "giveJinnang", seat: 1, cards: ["横征暴敛"] },
    { kind: "giveJinnang", seat: 0, cards: ["识破诡计"] },
  ]);
  click(q(el, TESTIDS.settingsButton)!);
  click(docQ(TESTIDS.settingsWarReport)!);
  await settle();
  writeEngine((game) =>
    game.submitCommand({ type: "useJinnang", cardId: "横征暴敛", handIndex: 0 }),
  );
  const report = docQ(TESTIDS.logDrawer)!;
  const title = report.querySelector<HTMLElement>('[data-slot="dialog-title"]')!;
  const list = report.querySelector("ul")!;
  const rows = measureWarRows(list);
  act(() => {
    list.scrollTop = 72;
    list.dispatchEvent(new Event("scroll"));
    title.focus();
  });
  const readingTop = () => rows[2].getBoundingClientRect().top - list.getBoundingClientRect().top;
  expect(readingTop()).toBe(-8);
  click(q(report, TESTIDS.reactionEntry)!);
  expect(report.closest("[hidden]") !== null).toBe(true);
  click(docQ(TESTIDS.reactionDecline)!);
  await settle();
  expect(report.closest("[hidden]")).toBeNull();
  expect(document.activeElement === title).toBe(true);
  expect(list.children.length).toBeGreaterThan(rows.length);
  expect(readingTop()).toBe(-8);
  writeEngine((game) => game.logEvent("system", null, "后续回执", "late"));
  expect(readingTop()).toBe(-8);
});

function fourHumanSeats() {
  return seedPlayingEngine(
    [..."魏蜀吴晋"].map((guohao) => ({ name: guohao, guohao, isBot: false })),
    SEED,
  );
}

it.each([
  { hand: ["冲车"], outcome: "弃置「冲车」" },
  { hand: [], outcome: "无牌可弃" },
])("反识破后折叠播报同时保留恢复判词和拆桥结果 $outcome", ({ hand, outcome }) => {
  const game = fourHumanSeats();
  armPhase(game, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
  giveJinnang(game, 0, ["过河拆桥", "识破诡计"]);
  giveJinnang(game, 1, ["识破诡计", ...hand]);
  const play = { type: "useJinnang", cardId: "过河拆桥" } as const;
  expect(game.submitCommand(play)).toBeUndefined();
  expect(game.submitCommand({ ...play, targets: [1] })).toBeUndefined();
  const counter = { type: "respondReaction", use: true, cardId: "识破诡计", handIndex: 0 } as const;
  for (const seat of [1, 0]) expect(game.submitCommand({ ...counter, seat })).toBeUndefined();

  const { el } = mountScrolls(game, <GameScreen withBroadcast />);
  click(q(el, TESTIDS.pileBroadcast)!);
  const row = broadcastTrigger(el, "「过河拆桥」恢复生效");
  expect(row.textContent).toContain(game.players[1].guohao + outcome);
});

it("旁观席只在随机应变确认替换后看到交接的新旧技能，保留原技不揭晓候选", async () => {
  const game = fourHumanSeats();
  armPhase(game, { activeIndex: 1, turnPhase: "AwaitingJinnang" });
  game.gainSkill(1, "yingzi");
  giveJinnang(game, 1, ["随机应变", "随机应变", "投石"]);
  const { el, controller } = mountScrolls(game);
  click(q(el, TESTIDS.pileSkills)!);
  const table = () => q(el, TESTIDS.noticeBanner)!.textContent;
  const play = async (cmd: GameCommand) => {
    expect(game.submitCommand(cmd)).toBeUndefined();
    await act(async () => controller.receiveEvents());
  };
  const card = { type: "useJinnang", cardId: "随机应变", handIndex: 0 } as const;
  changeMotion("reduce");
  try {
    await play(card);
    const first = game.pendingSkillSwap!.candidates;
    await play({ type: "resolveSkillSwap", action: "keep" });
    for (const id of ["yingzi", ...first]) expect(table()).not.toContain(skillById(id).name);
    await play(card);
    const [chosen, ...other] = game.pendingSkillSwap!.candidates;
    expect(table()).not.toContain(skillById(chosen).name);
    await play({
      type: "resolveSkillSwap",
      action: "replace",
      oldSkillId: "yingzi",
      newSkillId: chosen,
    });
    expect(table()).toContain("八面威风");
    expect(table()).toContain(skillById(chosen).name);
    for (const id of other) expect(table()).not.toContain(skillById(id).name);
  } finally {
    changeMotion("no-preference");
  }
});

it("制衡旁观席只在确认后看见弃牌和换入张数，接着打出新牌才揭晓牌名", async () => {
  const game = fourHumanSeats();
  armPhase(game, { activeIndex: 1, turnPhase: "AwaitingJinnang" });
  game.gainSkill(1, "zhiheng");
  giveJinnang(game, 1, ["冲车", "识破诡计", "冲车"]);
  setJinnangPiles(game, ["急行令", "投石"], []);
  const { el, controller } = mountScrolls(game);
  click(q(el, TESTIDS.pileTreasures)!);
  const exchange = { type: "useSkill", skillId: "zhiheng" } as const;
  const table = () => q(el, TESTIDS.noticeBanner)!;
  const status = () => table().querySelector('[role="status"]')?.getAttribute("aria-label");
  const play = async (cmd: GameCommand) => {
    expect(game.submitCommand(cmd)).toBeUndefined();
    await act(async () => controller.receiveEvents());
  };
  changeMotion("reduce");
  try {
    await play(exchange);
    await play({ ...exchange, cancel: true });
    expect(table().textContent).not.toContain("制衡");
    await play(exchange);
    await play({
      ...exchange,
      cards: [
        { handIndex: 1, cardId: "识破诡计" },
        { handIndex: 2, cardId: "冲车" },
      ],
    });
    expect(status()).toMatch(/制衡.*弃置冲车.*识破诡计.*换入 2 张/);
    expect(table().textContent).not.toMatch(/急行令|投石/);
    await play({ type: "useJinnang", cardId: "急行令", handIndex: 2 });
    expect(status()).toContain("打出急行令");
    expect(q(el, TESTIDS.seatAttr(1, "hand"))!.textContent).toBe("2");
  } finally {
    changeMotion("no-preference");
  }
});

it("妙计按本席本轮记在锦囊手牌上，撤选、同名出牌、连续额外回合不提前扣用或补发", async () => {
  const game = fourHumanSeats();
  const extra = "挟天子以令诸侯";
  armPhase(game, { activeIndex: 0, round: 13, turnPhase: "AwaitingJinnang" });
  armStratagem(game, extra);
  giveJinnang(game, 0, [extra, "布防", "急行令"]);
  setJinnangPiles(game, Array(8).fill("投石"), []);
  const { el, writeEngine } = mountScrolls(game);
  const chance = () => q(el, TESTIDS.jinnangRack)!.getAttribute("aria-description");
  const draft = () => {
    click(q(el, TESTIDS.jinnangCard("布防"))!);
    click(q(el, TESTIDS.stratagemToggle)!);
  };
  draft();
  click(q(el, TESTIDS.actionbarCancel)!);
  expect(chance()).toContain("本轮可用");
  click(q(el, TESTIDS.jinnangCard(extra))!);
  click(q(el, TESTIDS.actionbarPlay)!);
  writeEngine(finishTurn);
  expect(chance()).toContain("本轮可用");
  draft();
  click(q(el, TESTIDS.actionbarPlay)!);
  writeEngine(finishTurn);
  expect(chance()).toContain("本轮已用");
  click(q(el, TESTIDS.jinnangCard("急行令"))!);
  expect(q(el, TESTIDS.stratagemToggle)).toBeNull();
  writeEngine(finishRound);
  await settle();
  expect(chance()).toBeNull();
  expect(q(el, TESTIDS.worldTrend)).toBeNull();
});

it("净化当冲车同时触发空城计和草船借箭，归账才从受击城交出原牌，归座不重演", async () => {
  const game = fourHumanSeats();
  const city = game.board.at(game.players[1].capitalIndex);
  game.gainSkill(1, "kongchengji");
  game.gainSkill(1, "caochuanjiejian");
  setDefense(game, 1, city.propertyId, 3);
  armPhase(game, { activeIndex: 1, round: 13, turnPhase: "AwaitingJinnang" });
  giveJinnang(game, 1, ["布防"]);
  const fortify = { type: "useJinnang", cardId: "布防", handIndex: 0 } as const;
  expect(game.submitCommand(fortify)).toBeUndefined();
  expect(game.submitCommand({ ...fortify, targets: [city.index] })).toBeUndefined();
  armPhase(game, { activeIndex: 3, round: 13, turnNumber: 51 });
  game.endTurn();
  armStratagem(game, "冲车");
  placePlayer(game, 0, city.index);
  giveJinnang(game, 1, []);
  giveJinnang(game, 0, ["净化"]);
  const { el, controller } = mountScrolls(game);
  click(q(el, TESTIDS.pileSkills)!);
  click(el.querySelector(TESTIDS.city(city.index))!);
  const history = () => docQ(T.tileDetailScroll)!.textContent;
  const play = { type: "useJinnang", cardId: "净化", handIndex: 0, asCardId: "冲车" } as const;
  expect(game.submitCommand(play)).toBeUndefined();
  expect(game.submitCommand({ ...play, targets: [city.index] })).toBeUndefined();
  await act(async () => controller.receiveEvents());
  const owner = game.players[1].guohao;
  const hand = () => q(el, TESTIDS.seatAttr(1, "hand"))!.textContent;
  const collection = () => q(el, TESTIDS.noticeBanner)!.querySelector('[aria-label*="草船借箭"]');
  const cityReadout = () =>
    el.querySelector(TESTIDS.city(city.index))!.getAttribute("aria-description");
  expect(cityReadout()).toContain("防御 3／40，护盾 6");
  expect(history()).toContain("护盾6");
  for (const ms of [
    CITY_STRIKE.source(true, "冲车"),
    CITY_STRIKE.card(true, "冲车"),
    CITY_STRIKE.line(true, "冲车"),
  ])
    await clock.advance(ms);
  expect(cityReadout()).toContain("防御 3／40，护盾 0");
  expect(history()).not.toMatch(/护盾6|到期|空城计保城/);
  expect(docQ(T.tileDetailDefense)!.textContent).toBe("3/40");
  await clock.advance(CITY_STRIKE.barMs);
  expect(cityReadout()).toContain("防御 1／40，护盾 0");
  expect(docQ(T.tileDetailDefense)!.textContent).toBe("1/40");
  expect(collection()).toBeNull();
  expect(hand()).toBe("0");
  expect(history()).toContain("空城计保城");
  expect(history()).not.toContain("草船借箭");
  await act(async () =>
    docQ(TESTIDS.cashFly(0))!.dispatchEvent(new Event("animationend", { bubbles: true })),
  );
  expect(hand()).toBe("1");
  expect(collection()?.getAttribute("aria-label")).toContain(
    `${owner}草船借箭，从${city.name}收下净化`,
  );
  expect(collection()?.textContent).toContain("净化");
  expect(history()).toContain(`${owner} · 草船借箭收下「净化」`);
  screen.cleanup();
  const resumed = mountScrolls(game, <GameScreen withBroadcast />);
  expect(q(resumed.el, TESTIDS.noticeBanner)!.querySelector('[aria-label*="草船借箭"]')).toBeNull();
  expect(q(resumed.el, TESTIDS.seatAttr(1, "hand"))!.textContent).toBe("1");
  click(q(resumed.el, TESTIDS.pileBroadcast)!);
  const row = broadcastTrigger(resumed.el, "「冲车」生效");
  expect(row.textContent).toContain(`${owner} · 空城计`);
  expect(row.textContent).toContain(`${city.name}保留 1 点防御值`);
  expect(row.textContent).toContain(`${owner} · 草船借箭`);
  expect(row.textContent).toContain("收下「净化」");
  click(resumed.el.querySelector(TESTIDS.city(city.index))!);
  expect(history()).toMatch(/冲车.*空城计保城.*草船借箭收下「净化」/);
});

it.each(["同批", "跨批", "中途减动"])("幽州快查%s两击，分拍归账，归座不重报", async (delivery) => {
  const game = seedPlayingEngine(
    [..."隋赵益幽"].map((guohao) => ({ name: guohao, guohao, isBot: false })),
    3004,
  );
  const tile = game.tileIndexOfProperty("prop-youzhou");
  game.gainSkill(3, "kongchengji");
  grantProperty(game, 3, "prop-youzhou", 3);
  grantProperty(game, 3, "prop-liaodong", 1); // 同属幽，守城收益与降级后的幽州不同。
  setDefense(game, 3, "prop-youzhou", 11);
  game.players.forEach((_, i) => giveJinnang(game, i, i === 2 ? ["火烧连营"] : []));
  const fire = { type: "useJinnang", cardId: "火烧连营" } as const;
  game.submitCommand(fire);
  game.submitCommand({ ...fire, targets: [tile] });
  for (let i = 0; i < 3; i++) game.endTurn();
  game.players.forEach((_, i) => giveJinnang(game, i, i === 1 ? ["临阵磨枪", "冲车"] : []));
  game.submitCommand({ type: "useJinnang", cardId: "临阵磨枪", handIndex: 0 });
  const { controller, el } = mountScrolls(game);
  const open = () => click(el.querySelector(TESTIDS.city(tile))!);
  const expectDefense = (level: number, defense: number, full: number) => {
    expect(docQ(T.tileDetailDefense)!.textContent).toBe(`${defense}/${full}`);
    expect(el.querySelector(TESTIDS.city(tile))!.getAttribute("aria-description")).toContain(
      `幽持有，${level} 级，防御 ${defense}／${full}`,
    );
  };
  const turnRows = () =>
    Array.from(
      docQ(T.tileDetailScroll)!.querySelectorAll('ol[aria-label^="本回合"] > li'),
      (li) => li.textContent,
    );
  click(q(el, TESTIDS.jinnangToggle)!);
  open();
  const ram = { type: "useJinnang", cardId: "冲车", handIndex: 0 } as const;
  const closeTurn = () => {
    armPhase(game, { turnPhase: "AwaitingDecision" });
    game.submitCommand({ type: "endDecision" });
    return seatEventBatch(game, 0);
  };
  await act(async () => {
    game.submitCommand(ram);
    game.submitCommand({ ...ram, targets: [tile] });
    const hit = seatEventBatch(game, 0);
    if (delivery === "跨批") controller.receiveEvents(hit);
    else {
      const batch = closeTurn();
      batch.events.unshift(...hit.events);
      controller.receiveEvents(batch);
    }
  });
  const ramId = useFxStore.getState().progress!.actionId;
  const ramAction = actionsInTurn(controller.publicActions.getState(), game.turnNumber).find(
    ({ id }) => id === ramId,
  );
  expect(ramAction?.declaredTargets).toMatchObject({ kind: "city", ids: [tile] });
  expect(turnRows()).toEqual([]);
  expectDefense(3, 8, 20);
  for (const ms of [
    CITY_STRIKE.source(true, "冲车"),
    CITY_STRIKE.card(true, "冲车"),
    CITY_STRIKE.line(true, "冲车"),
  ])
    await clock.advance(ms);
  expect(turnRows()).toEqual([expect.stringMatching(/赵.*冲车.*幽.*8→1.*空城计/)]);
  expectDefense(3, 1, 20);
  expect(turnRows()[0]).not.toContain("35 两");
  if (delivery === "中途减动") {
    try {
      changeMotion("reduce");
      await settle();
      expectDefense(2, 30, 30);
    } finally {
      changeMotion("no-preference");
    }
  } else {
    await act(async () =>
      docQ(TESTIDS.cashFly(1))!.dispatchEvent(new Event("animationend", { bubbles: true })),
    );
    expect(turnRows()[0]).toContain("赵 +35 两");
    if (delivery === "跨批") await act(async () => controller.receiveEvents(closeTurn()));
    expect(turnRows()).toHaveLength(1);
    expectDefense(3, 0, 20);
    await clock.advance(CITY_STRIKE.breachMs);
    expectDefense(2, 0, 30);
    expect(turnRows()).toHaveLength(1);
    await clock.advance(CITY_STRIKE.levelMs);
    expectDefense(2, 30, 30);
    // 轮首选技前尚未换实际回合，主动查阅这座城可交还已确认的旧火。
    await act(async () => open());
  }
  expectDefense(2, 30, 30);
  const revealed = turnRows();
  expect(revealed).toEqual([
    expect.stringMatching(/赵.*冲车.*8→1.*空城计.*即时奖励 · 赵 \+35 两/),
    expect.stringMatching(/益.*燃烧.*1→0.*降至 2 级.*30.*即时奖励 · 益 \+5 两/),
    "幽 · 2 级守城收益+150 两",
  ]);
  expect(revealed.join("").match(/\+\d+ 两/g)).toEqual(["+35 两", "+5 两", "+150 两"]);
  const { strike, progress } = useFxStore.getState();
  const { hits } = readCityDamage(
    controller.publicActions.getState(),
    game.turnNumber,
    tile,
    strike,
    progress,
  );
  expect(hits[0].actionId).toBe(ramId);
  expect(hits.map((hit) => hit.source)).toEqual([
    { kind: "jinnang", seat: 1, cardId: "冲车" },
    { kind: "settlement", seat: 2 },
  ]);
  click(docQ(T.scrollClose)!);
  screen.cleanup();
  const resumed = mountScrolls(game);
  click(resumed.el.querySelector(TESTIDS.city(tile))!);
  expect(turnRows()).toEqual(revealed);
  const history = readPublicActions(resumed.snap(), game.board, game.turnNumber);
  const restored = readCityDamage(
    history,
    game.turnNumber,
    tile,
    { pending: [], frame: null },
    null,
  );
  expect(restored.hits.map(({ actionId, id }) => [actionId, id])).toEqual(
    hits.map(({ actionId, id }) => [actionId, id]),
  );
  for (const { seat, candidates } of game.pendingRoundSkillDraft!.offers)
    game.submitCommand({ type: "chooseRoundSkill", seat, skillId: candidates[0] });
  act(() => resumed.controller.resync());
  expect(turnRows()).toEqual([]);
  click(docQ(T.scrollClose)!);
  click(q(resumed.el, TESTIDS.settingsButton)!);
  click(docQ(TESTIDS.settingsWarReport)!);
  await settle();
  const report = docQ(TESTIDS.logDrawer)!.textContent;
  expect(report).toContain("赵 对「幽州」实扣 7 点防御值，得即时奖励 35 两");
  expect(report).toContain("益 对「幽州」实扣 1 点防御值，得即时奖励 5 两");
});

it("旁观停留在无主城快查，购地回执先到也等行军落印才显示城主", async () => {
  const game = fourHumanSeats();
  const [start, city] = unownedRoute(game, 2);
  placePlayer(game, 1, start.index);
  armPhase(game, { turnPhase: "Roll" });
  applyPlant(game, { kind: "pinDice", channel: "march", values: [1] });
  const { controller, el } = mountScrolls(game);
  click(el.querySelector(TESTIDS.city(city.index))!);
  const detail = () => docQ(T.tileDetailScroll)!.textContent;
  expect(game.submitCommand({ type: "rollAndMove" })).toBeUndefined();
  const march = seatEventBatch(game, 0);
  expect(game.submitCommand({ type: "buyProperty" })).toBeUndefined();
  const batch = seatEventBatch(game, 0);
  batch.events.unshift(...march.events);
  await act(async () => controller.receiveEvents(batch));
  expect(detail()).toContain("无主");
  expect(detail()).not.toContain("购地");
  expect(q(el, TESTIDS.seatAttr(1, "city"))!.textContent).toBe("1");
  await act(nextFrame);
  await clock.frames(MARCH.maxSegMs);
  expect(detail()).toMatch(/蜀持有.*购地/);
  expect(q(el, TESTIDS.seatAttr(1, "city"))!.textContent).toBe("2");
});

it("蜀误烧己城后同回合买回，防御见底仍归蜀，交割后无主，落印再归蜀", async () => {
  const game = fourHumanSeats();
  const [start, city] = unownedRoute(game, 4);
  placePlayer(game, 1, start.index);
  grantProperty(game, 1, city.propertyId, 1);
  setDefense(game, 1, city.propertyId, 2);
  game.players.forEach((_, i) => giveJinnang(game, i, i === 1 ? ["火烧连营"] : []));
  applyPlant(game, { kind: "pinDice", channel: "march", values: [1] });
  const { controller, el } = mountScrolls(game);
  const tile = () => el.querySelector(TESTIDS.city(city.index))!;
  click(tile());
  const fire = { type: "useJinnang", cardId: "火烧连营", handIndex: 0 } as const;
  const commands: GameCommand[] = [
    fire,
    { ...fire, targets: [city.index] },
    { type: "rollAndMove" },
    { type: "buyProperty" },
  ];
  const events = commands.flatMap((command) => {
    expect(game.submitCommand(command)).toBeUndefined();
    return game.gameEvents;
  });
  await act(async () => controller.receiveEvents(seatEventBatch(game, 0, events)));
  const check = (owner: string, count: string) => {
    expect(tile().getAttribute("aria-description")).toContain(owner);
    expect(q(el, TESTIDS.seatAttr(1, "city"))!.textContent).toBe(count);
  };
  check("蜀持有，1 级，防御 2／40", "2");
  for (const ms of [
    CITY_STRIKE.source(true, "火烧连营"),
    CITY_STRIKE.card(true, "火烧连营"),
    CITY_STRIKE.line(true, "火烧连营"),
  ])
    await clock.advance(ms);
  check("蜀持有，1 级，防御 0／40", "2");
  await clock.advance(CITY_STRIKE.breachMs);
  await clock.advance(CITY_STRIKE.vacateMs);
  check("无主", "1");
  expect(docQ(T.tileDetailScroll)!.textContent).toContain("无人符合接城条件");
  await clock.advance(CITY_STRIKE.takeoverMs);
  await act(nextFrame);
  await clock.frames(MARCH.maxSegMs);
  check("蜀持有，1 级，防御 40／40", "2");
  expect(docQ(T.tileDetailScroll)!.textContent).toMatch(/蜀持有.*购地/);
});

it("停留在快查时，同批两次投石按命中逐笔更新防御和当前伤害榜", async () => {
  const game = fourHumanSeats();
  const [city] = unownedRoute(game, 1);
  grantProperty(game, 2, city.propertyId, 1);
  game.players.forEach((_, i) => giveJinnang(game, i, i === 1 ? ["投石", "投石"] : []));
  const { controller, el } = mountScrolls(game);
  click(el.querySelector(TESTIDS.city(city.index))!);
  const defense = () => docQ(T.tileDetailDefense)!.textContent;
  const detail = () => docQ(T.tileDetailScroll)!.textContent;
  const play = { type: "useJinnang", cardId: "投石", handIndex: 0 } as const;
  const stone = () => {
    expect(game.submitCommand(play)).toBeUndefined();
    expect(game.submitCommand({ ...play, targets: [city.index] })).toBeUndefined();
    return seatEventBatch(game, 0);
  };
  const first = stone();
  const both = stone();
  both.events.unshift(...first.events);
  await act(async () => controller.receiveEvents(both));
  expect(defense()).toBe("40/40");
  expect(detail()).not.toContain("当前伤害排行榜");
  const hit = async () => {
    for (const ms of [
      CITY_STRIKE.source(false, "投石"),
      CITY_STRIKE.card(false, "投石"),
      CITY_STRIKE.line(false, "投石"),
    ])
      await clock.advance(ms);
  };
  await hit();
  expect(detail()).toContain("40→37");
  expect(defense()).toBe("37/40");
  expect(detail()).toMatch(/当前伤害排行榜.*蜀.*3 点/);
  expect(detail()).not.toContain("即时奖励");
  await act(async () =>
    docQ(TESTIDS.cashFly(1))!.dispatchEvent(new Event("animationend", { bubbles: true })),
  );
  expect(defense()).toBe("37/40");
  expect(detail()).toMatch(/蜀 \+15 两.*当前伤害排行榜.*蜀.*3 点/);
  await clock.advance(CITY_STRIKE.breachMs);
  await hit();
  expect(defense()).toBe("34/40");
  expect(detail()).toMatch(/37→34.*当前伤害排行榜.*蜀.*6 点/);
});

it("蜀都城失守，城匾先保旗扣银，魏吴同时到账才接上两席的分池", async () => {
  using _board = measureStrikeBoard();
  const game = seedPlayingEngine(
    [..."蜀魏吴"].map((guohao) => ({ name: guohao, guohao, isBot: false })),
  );
  const city = game.board.at(game.players[0].capitalIndex);
  setDefense(game, 0, city.propertyId, 5);
  applyCityDamage(game, game.players[0], city.propertyId, 3, game.players[2]);
  game.endTurn();
  placePlayer(game, 1, city.index);
  game.players.forEach((_, i) => {
    setCash(game, i, i === 0 ? 101 : 100);
    giveJinnang(game, i, i === 1 ? ["投石"] : []);
  });
  const { controller, el } = mountScrolls(game);
  click(q(el, TESTIDS.pileSkills)!);
  const stone = { type: "useJinnang", cardId: "投石", handIndex: 0 } as const;
  game.submitCommand(stone);
  game.submitCommand({ ...stone, targets: [city.index] });
  await act(async () => controller.receiveEvents());
  const amount = (seat: number) => q(el, TESTIDS.seatLocate(seat))!.getAttribute("aria-label");
  const mark = `[data-strike-tile="${city.index}"]`;
  const compact = () => compactStrike(el, city.index);
  for (const ms of [
    CITY_STRIKE.source(true, "投石"),
    CITY_STRIKE.card(true, "投石"),
    CITY_STRIKE.line(true, "投石"),
    CITY_STRIKE.breachMs,
    CITY_STRIKE.retainedMs,
  ])
    await clock.advance(ms);
  for (const seat of [2, 1]) {
    expect(amount(0)).toContain("现金 51 两");
    expect(amount(1)).toContain("现金 100 两");
    expect(amount(2)).toContain("现金 100 两");
    expect(compact()).toContain("蜀−50 两");
    expect(compact()).not.toMatch(/魏|吴/);
    await act(async () =>
      docQ(TESTIDS.cashFly(seat))!.dispatchEvent(new Event("animationend", { bubbles: true })),
    );
  }
  expect(compact()).toMatch(/蜀−50 两.*魏.*吴/);
  expect(el.querySelector(mark)!.textContent).toContain("魏+20 两吴+30 两魏+10 两");
  for (const seat of [1, 2]) expect(amount(seat)).toContain("现金 130 两");
  screen.cleanup();
  const resumed = mountScrolls(game).el;
  expect(resumed.querySelector(mark)).toBeNull();
  expect([0, 1, 2].map((seat) => q(resumed, TESTIDS.seatCash(seat))!.textContent)).toEqual([
    "51",
    "130",
    "130",
  ]);
});

it.each(["正常", "中途减动"])("晋阳快查吴接城、魏末击，两席同时归账 · %s", async (mode) => {
  const game = seedPlayingEngine(
    [..."蜀魏吴"].map((guohao) => ({ name: guohao, guohao, isBot: false })),
  );
  const tile = game.tileIndexOfProperty("prop-jinyang");
  grantProperty(game, 0, "prop-jinyang", 1);
  applyCityDamage(game, game.players[0], "prop-jinyang", 24, game.players[2]);
  applyCityDamage(game, game.players[0], "prop-jinyang", 14, game.players[1]);
  game.endTurn();
  game.players.forEach((_, i) => giveJinnang(game, i, i === 1 ? ["投石"] : []));
  const { controller, el } = mountScrolls(game);
  click(el.querySelector(TESTIDS.city(tile))!);
  const detail = () => docQ(T.tileDetailScroll)!.textContent;
  const stone = { type: "useJinnang", cardId: "投石", handIndex: 0 } as const;
  await act(async () => {
    game.submitCommand(stone);
    game.submitCommand({ ...stone, targets: [tile] });
    controller.receiveEvents();
  });
  for (const ms of [
    CITY_STRIKE.source(false, "投石"),
    CITY_STRIKE.card(false, "投石"),
    CITY_STRIKE.line(false, "投石"),
    CITY_STRIKE.breachMs,
    CITY_STRIKE.vacateMs - 1,
  ])
    await clock.advance(ms);
  expect(detail()).toMatch(/蜀持有.*吴.*24 点.*魏.*14 点/);
  expect(el.querySelector(TESTIDS.city(tile))!.getAttribute("aria-description")).toContain(
    "蜀持有，1 级，防御 0／40",
  );
  expect(docQ(T.tileDetailDefense)!.textContent).toBe("0/40");
  expect(detail()).not.toMatch(/吴接城|奖励|16 点/);
  await clock.advance(1);
  expect(detail()).toMatch(/吴持有.*魏.*最后一击.*吴接城.*累计伤害最高.*吴.*24 点.*魏.*16 点/);
  expect(detail()).not.toMatch(/14 点|奖励/);
  await clock.advance(CITY_STRIKE.takeoverMs);
  const receipt = (seat: number) =>
    q(el, TESTIDS.seat(seat))!.querySelector('[role="status"]')?.textContent;
  const rewards = () => {
    const { strike, progress } = useFxStore.getState();
    const { log } = seatSummary(game, 0);
    return warReportView(
      new WarReportReader(),
      log,
      controller.publicActions.getState(),
      strike,
      progress,
      useFxStore.getState().pendingSeatChanges,
      false,
    )
      .slice(0)
      .filter(
        ({ offset }) => log[offset].turn === game.turnNumber && log[offset].amount !== undefined,
      )
      .map(({ offset, player }) => [player, log[offset].amount]);
  };
  for (const seat of [2, 1]) {
    expect(detail()).not.toContain("奖励");
    expect(receipt(1)).toBeUndefined();
    expect(receipt(2)).toBeUndefined();
    expect(rewards()).toEqual([]);
    const coin = docQ(TESTIDS.cashFly(seat))!;
    if (mode === "中途减动" && seat === 1) {
      try {
        changeMotion("reduce");
        await settle();
        expect(receipt(1)).toContain("+145 两");
        expect(receipt(2)).toContain("+90 两");
      } finally {
        changeMotion("no-preference");
      }
    }
    await act(async () => coin.dispatchEvent(new Event("animationend", { bubbles: true })));
  }
  expect(receipt(1)).toMatch(
    /魏.*晋阳.*扣防 2 点.*即时奖励 10 两.*攻陷奖励 75 两.*结算奖励 60 两.*\+145 两/,
  );
  expect(receipt(2)).toMatch(/吴.*晋阳.*结算奖励.*\+90 两/);
  expect(receipt(2)).not.toMatch(/即时奖励|攻陷奖励/);
  expect(rewards()).toEqual([
    ["魏", 10],
    ["魏", 75],
    ["魏", 60],
    ["吴", 90],
  ]);
  expect(detail()).toMatch(/即时奖励 · 魏 \+10 两.*攻陷奖励 · 魏 \+75 两/);
  expect(detail()).toMatch(/结算奖励 · 魏 \+60 两.*结算奖励 · 吴 \+90 两/);
  // 魏随后破产。蜀再次行动时，攻陷记录仍按当时的资格显示。
  armDebt(game, 20000, null);
  game.submitCommand({ type: "declareBankruptcy" });
  game.endTurn();
  for (const { seat, candidates } of game.pendingRoundSkillDraft!.offers)
    game.submitCommand({ type: "chooseRoundSkill", seat, skillId: candidates[0] });
  act(() => controller.resync());
  expect(detail()).toMatch(/魏.*最后一击.*吴接城.*魏 \+75 两/);
  expect(receipt(1)).toBeUndefined();
  expect(receipt(2)).toBeUndefined();
  expect(detail()).not.toContain("已破产");
});

it("八席首次行动可查开局受损，再次行动补回五回合外的失城两击，额外回合不重报", () => {
  const game = seedPlayingEngine(
    [..."幽滇楚隋赵凉益豫"].map((guohao) => ({ name: guohao, guohao, isBot: false })),
    1,
  );
  const [city] = unownedRoute(game, 1);
  grantProperty(game, 0, city.propertyId, 1);
  setDefense(game, 0, city.propertyId, 9);
  function attack(count: number) {
    game.players.forEach((_, i) =>
      giveJinnang(game, i, i === game.activeIndex ? Array(count).fill("投石") : []),
    );
    for (let i = 0; i < count; i++) {
      const play = { type: "useJinnang", cardId: "投石", handIndex: 0 } as const;
      expect(game.submitCommand(play)).toBeUndefined();
      expect(game.submitCommand({ ...play, targets: [city.index] })).toBeUndefined();
    }
  }
  attack(1);
  finishTurn(game);
  const { controller, el } = mountScrolls(game);
  const tile = () => el.querySelector(TESTIDS.city(city.index))!;
  const detail = () => docQ(T.tileDetailScroll)!.textContent;
  expect(tile().getAttribute("aria-description")).not.toContain("本回合前");
  click(tile());
  expect(detail()).toMatch(/第 1 回合.*豫.*9→6/);
  click(docQ(T.scrollClose)!);

  // 摘要送达后另起事件批，不能把回合结束追加到已交付的播报行。
  // 滇在摸牌时就要有可出锦囊，否则会直接进入掷骰。
  setJinnangPiles(game, ["投石", "投石"], []);
  finishTurn(game);
  attack(2); // 第 3 回合滇接城。
  finishTurn(game);
  attack(1); // 第 4 回合楚打的是滇的城。
  for (let i = 0; i < 5; i++) finishTurn(game);
  act(() => controller.resync());
  expect(tile().getAttribute("aria-description")).not.toContain("本回合前");
  for (const { seat, candidates } of game.pendingRoundSkillDraft!.offers)
    game.submitCommand({ type: "chooseRoundSkill", seat, skillId: candidates[0] });
  setJinnangPiles(game, ["挟天子以令诸侯"], []);
  finishTurn(game);
  act(() => controller.resync());
  expect(tile().getAttribute("aria-description")).toContain("本回合前失城");
  click(tile());
  expect(detail()).toMatch(/第 3 回合.*滇.*6→3.*滇.*3→0.*滇接城/);
  expect(detail()).not.toMatch(/9→6|40→37/);
  expect(game.submitCommand({ type: "useJinnang", cardId: "挟天子以令诸侯" })).toBeUndefined();
  finishTurn(game);
  act(() => controller.resync());
  expect(controller.seatView.snapshot).toMatchObject({ activeIndex: 0, turnNumber: 11 });
  expect(tile().getAttribute("aria-description")).not.toContain("本回合前");
  expect(detail()).not.toContain("6→3");
});

it.each(["名下城池", "总览"])("停留在%s时到接城拍才把吴的城交给蜀", async (page) => {
  const game = fourHumanSeats();
  const [city] = unownedRoute(game, 1);
  grantProperty(game, 2, city.propertyId, 1);
  setDefense(game, 2, city.propertyId, 1);
  game.players.forEach((_, i) => giveJinnang(game, i, i === 1 ? ["投石"] : []));
  const { controller, el } = mountScrolls(game);
  click(q(el, TESTIDS.topbarOverview)!);
  if (page === "名下城池") {
    click(docQ(TESTIDS.warlordsOverview)!.querySelector('[aria-label="查看吴的详情"]')!);
    click(docQ(TESTIDS.warlordTab("city"))!);
  }
  const check = (taken: boolean) => {
    if (page === "名下城池")
      expect(docQ(TESTIDS.cityLedgerRow(city.propertyId)) === null).toBe(taken);
    else {
      expect(docQ(TESTIDS.warlordsCities(2))!.textContent).toBe(taken ? "1" : "2");
      expect(docQ(TESTIDS.warlordsCities(1))!.textContent).toBe(taken ? "2" : "1");
    }
  };
  const play = { type: "useJinnang", cardId: "投石", handIndex: 0 } as const;
  game.submitCommand(play);
  game.submitCommand({ ...play, targets: [city.index] });
  await act(async () => controller.receiveEvents());
  check(false);
  for (const ms of [
    CITY_STRIKE.source(false, "投石"),
    CITY_STRIKE.card(false, "投石"),
    CITY_STRIKE.line(false, "投石"),
    CITY_STRIKE.breachMs,
    CITY_STRIKE.vacateMs - 1,
  ])
    await clock.advance(ms);
  check(false);
  await clock.advance(1);
  check(true);
});

it("另一城还在亮牌时，从名下城池快查只对齐本城投石，天然余 1 点不记作空城计", async () => {
  const game = fourHumanSeats();
  const [other, city] = unownedRoute(game, 2);
  game.gainSkill(2, "kongchengji");
  for (const { propertyId } of [other, city]) grantProperty(game, 2, propertyId, 1);
  setDefense(game, 2, city.propertyId, 4);
  game.players.forEach((_, i) => giveJinnang(game, i, i === 1 ? ["投石", "投石"] : []));
  const { controller, el } = mountScrolls(game);
  click(q(el, TESTIDS.topbarOverview)!);
  click(docQ(TESTIDS.warlordsOverview)!.querySelector('[aria-label="查看吴的详情"]')!);
  click(docQ(TESTIDS.warlordTab("city"))!);
  const play = { type: "useJinnang", cardId: "投石", handIndex: 0 } as const;
  for (const { index } of [other, city]) {
    await act(async () => {
      game.submitCommand(play);
      game.submitCommand({ ...play, targets: [index] });
      controller.receiveEvents();
    });
  }
  await act(async () => click(docQ(TESTIDS.cityLedgerRow(city.propertyId))!));
  const text = docQ(T.tileDetailScroll)!.textContent;
  expect(text).toMatch(/蜀.*投石.*吴.*4→1.*蜀 \+15 两/);
  expect(text).not.toContain("空城计");
  expect(el.querySelector(TESTIDS.city(other.index))!.getAttribute("aria-description")).toContain(
    "防御 40／40",
  );
});

it("单城燃烧到期，播报区分施火和保城，战报可查火势和再次保城的轮次", async () => {
  const game = fourHumanSeats();
  const [city] = unownedRoute(game, 3);
  game.gainSkill(1, "kongchengji");
  grantProperty(game, 1, city.propertyId, 1);
  setDefense(game, 1, city.propertyId, 4);
  armPhase(game, { activeIndex: 0, turnPhase: "AwaitingJinnang", round: 4 });
  game.players.forEach((_, i) => giveJinnang(game, i, i === 0 ? ["火烧连营"] : []));
  const fire = { type: "useJinnang", cardId: "火烧连营" } as const;
  expect(game.submitCommand(fire)).toBeUndefined();
  expect(game.submitCommand({ ...fire, targets: [city.index] })).toBeUndefined();
  for (let i = 0; i < 4; i++) {
    armPhase(game, { turnPhase: "AwaitingDecision" });
    expect(game.submitCommand({ type: "endDecision" })).toBeUndefined();
  }

  const { el } = mountScrolls(game, <GameScreen withBroadcast />);
  click(q(el, TESTIDS.pileBroadcast)!);
  const row = broadcastTrigger(el, "触发「空城计」");
  expect(row.querySelector(".broadcast-seat")?.textContent).toBe("蜀");
  expect(row.textContent).toContain(city.name);
  expect(row.textContent).toContain("魏施火");
  expect(row.textContent).toContain("扣防 0 点");

  click(q(el, TESTIDS.settingsButton)!);
  click(docQ(TESTIDS.settingsWarReport)!);
  await settle();
  const entry = Array.from(docQ(TESTIDS.logDrawer)!.querySelectorAll("li")).find((item) =>
    item.textContent.includes("蜀 触发【空城计】"),
  )!;
  expect(entry.textContent).toContain(city.name);
  expect(entry.textContent).toContain("剩余 2 枚火焰标记");
  expect(entry.textContent).toContain("3 个实际回合后结算");
  expect(entry.textContent).toContain("第 8 轮可再次保城");
});

it("播报摘要按公开席位、金额与摸牌张数渲染，展开后读完整判词", () => {
  const engine = seedEngine();
  const { controller, el } = mountScrolls(engine, <GameScreen withBroadcast />);
  const { round, turnNumber: turn } = engine;
  const notices = [
    {
      seat: 0,
      title: "失去银子",
      text: "支付了三十五两。",
      figure: { kind: "money", amount: -35 },
    },
    { seat: 1, title: "摸锦囊", text: "两张新锦囊已经入手。", figure: { kind: "cards", count: 2 } },
  ] as const;
  act(() =>
    controller.publicActions.setState(
      [
        {
          id: `${round}/${turn}/turn`,
          kind: "turn",
          round,
          turn,
          actions: notices.map((notice, id) => ({
            id,
            lastSeq: id,
            source: { kind: "settlement", seat: notice.seat },
            receipts: [
              { ...notice, id: 0, turn, kind: "notice" },
              { ...notice, id: 1, turn, kind: "notice", text: "结算完成。" },
            ],
            march: null,
            exploration: null,
            duel: null,
          })),
        },
      ],
      true,
    ),
  );

  click(q(el, TESTIDS.pileBroadcast)!);
  const loss = broadcastTrigger(el, "失去银子");
  expect(loss.querySelector(".broadcast-seat")?.textContent).toBe(engine.players[0].guohao);
  expect(loss.querySelector(".broadcast-edge .text-danger")?.textContent).toBe("−35 两");
  const draw = broadcastTrigger(el, "摸锦囊");
  expect(draw.querySelector(".broadcast-seat")?.textContent).toBe(engine.players[1].guohao);
  expect(draw.querySelector(".broadcast-edge")?.textContent).toBe("2 张");

  click(loss);
  expect(document.getElementById(loss.getAttribute("aria-controls")!)?.textContent).toContain(
    notices[0].text,
  );
});

it("展开上一回合的驻跸只交还该笔补给，同席额外回合仍逐格前进", async () => {
  clock.restore();
  clock = installControlledClock({ monotonic: true });
  const engine = seedEngine();
  const capital = engine.players[1].capitalIndex;
  for (const op of [
    { kind: "armPhase", activeIndex: 1, turnPhase: "AwaitingJinnang" },
    {
      kind: "placePlayer",
      seat: 1,
      position: (capital + engine.board.count - 2) % engine.board.count,
    },
    { kind: "giveJinnang", seat: 1, cards: ["挟天子以令诸侯"] },
    { kind: "setJinnangPiles", deck: Array(8).fill("识破诡计"), discard: [] },
    { kind: "pinDice", channel: "march", values: [3, 3] },
  ] satisfies PlantOp[])
    applyPlant(engine, op);
  const { controller, el } = mountScrolls(engine, <GameScreen withBroadcast />);
  click(q(el, TESTIDS.pileBroadcast)!);
  const play = (command: GameCommand) =>
    act(async () => {
      engine.submitCommand(command);
      controller.receiveEvents();
    });
  await play({ type: "useJinnang", cardId: "挟天子以令诸侯" });
  await clock.advance(AUTO_ROLL_DELAY_MS);
  await play({ type: "rollAndMove" });
  await act(async () => nextFrame());
  await clock.frames(MARCH.maxSegMs);
  await clock.frames(MARCH.maxSegMs);
  await clock.advance(AUTO_ROLL_DELAY_MS - 2 * MARCH.maxSegMs);
  expect(engine.activeIndex).toBe(1);
  await play({ type: "rollAndMove" });
  const status = () => el.querySelector('[aria-label="事件播报"][role="status"]')?.textContent;
  expect(status()).toContain("0/3");
  expect(docQ(TESTIDS.cashFly(1))).not.toBeNull();
  click(broadcastTrigger(el, "驻跸"));
  expect(docQ(TESTIDS.cashFly(1))).toBeNull();
  await act(async () => nextFrame());
  await clock.frames(MARCH.maxSegMs);
  expect(status()).toContain("1/3");
});

describe("右栏珍宝交易", () => {
  it("同城窃玉偷香等应答后才把同款中的一件从失主席交给出牌席，减动仍能识别", async () => {
    const engine = seedEngine();
    for (const op of [
      { kind: "armPhase", activeIndex: 1, turnPhase: "AwaitingJinnang" },
      { kind: "placePlayer", seat: 1, position: engine.players[0].position },
      { kind: "giveTreasure", seat: 0, treasures: [SMALL_HU, SECOND_HU] },
      { kind: "giveTreasure", seat: 1, treasures: [] },
      { kind: "giveJinnang", seat: 0, cards: ["识破诡计"] },
      { kind: "giveJinnang", seat: 1, cards: ["窃玉偷香", "急行令"] },
    ] satisfies PlantOp[])
      applyPlant(engine, op);
    const play = { type: "useJinnang", cardId: "窃玉偷香" } as const;
    engine.submitCommand(play);
    engine.submitCommand({ ...play, targets: [0] });
    const { controller, snap } = mountScrolls(engine);
    expect(snap().pendingReaction?.view.cardId).toBe(play.cardId);
    expect(docQ(TESTIDS.treasureTransfer) === null).toBe(true);
    changeMotion("reduce");
    try {
      await act(async () => {
        engine.submitCommand({ type: "respondReaction", seat: 0, use: false });
        controller.receiveEvents();
      });
      const [victim, thief] = snap().players;
      expect(victim.treasures).toHaveLength(1);
      expect(thief.treasures).toHaveLength(1);
      expect(docQ(TESTIDS.treasureTransfer)?.getAttribute("aria-label")).toBe(
        `${thief.guohao}从${victim.guohao}窃得小斛`,
      );
      screen.cleanup();
      const resumed = mountScrolls(engine);
      expect(resumed.snap().players[1].treasures).toEqual(thief.treasures);
      expect(docQ(TESTIDS.treasureTransfer) === null).toBe(true);
    } finally {
      changeMotion("no-preference");
    }
  });

  it("单机房间的实际成交可原位展开同一笔收付与珍宝牌面", async () => {
    setSnapPin(true);
    localStorage.setItem(E2E_DEBUG_BRIDGE_KEY, "1");
    try {
      const controller = new LocalController(
        MAP,
        { seats: SEATS.slice(0, 2), seed: 6727, mapId: "guanzhong", botStepMs: BOT_STEP_MS },
        roomClock,
      );
      setController(controller);
      const el = screen.mount(<GameScreen withBroadcast />);
      click(el.querySelector(TESTIDS.city(3))!);
      click(docQ(TESTIDS.confirmCapitalOk)!);
      await clock.advance(BOT_STEP_MS);
      const owned = new Set(
        controller.seatView.snapshot.players.flatMap((player) =>
          player.properties.map(({ propertyId }) => propertyId),
        ),
      );
      const city = MAP.board.tiles.find(
        ({ propertyId }) => propertyId !== null && !owned.has(propertyId),
      );
      if (city?.propertyId == null) throw new Error("成交场景缺少可种植城池");
      act(() => {
        for (const op of [
          { kind: "giveTreasure", seat: 0, treasures: [SMALL_HU] },
          { kind: "setCash", seat: 1, cash: 5000 },
          { kind: "grantProperty", seat: 0, propertyId: city.propertyId, level: 1 },
          { kind: "placePlayer", seat: 1, position: city.index },
          { kind: "armVisitor", propertyId: city.propertyId, ownerSeat: 0 },
          { kind: "armPhase", activeIndex: 1, turnPhase: "AwaitingTreasureOwner" },
        ] satisfies PlantOp[])
          controller.plantForDebug(op);
      });
      const buyerBefore = controller.seatView.snapshot.players[1];
      click(docQ(TESTIDS.treasureTradeItem(SMALL_HU.id))!);
      click(docQ(TESTIDS.treasureTradeMode("fair"))!);
      click(docQ(TESTIDS.treasureTradeConfirm)!);
      await settle();

      const [seller, buyer] = controller.seatView.snapshot.players;
      const paid = formatMoney(buyerBefore.cash - buyer.cash);
      expect(paid).toBe(SMALL_HU_PRICE);
      expect(buyer.treasures.some(({ id }) => id === SMALL_HU.id)).toBe(true);
      const draft = controller.seatView.roundSkillDraft;
      if (draft === null) throw new Error("成交后缺少次轮选技抉择");
      act(() => {
        controller.dispatchIntent({ type: "selectRoundSkill", skillId: draft.candidates[0].id });
        controller.dispatchIntent({ type: "confirm" });
      });
      await clock.advance(BOT_STEP_MS);

      // 交易与选技结束后仍在锦囊页，点播报查阅上轮交割。
      expect(q(el, TESTIDS.jinnangToggle)?.getAttribute("aria-selected")).toBe("true");
      click(q(el, TESTIDS.pileBroadcast)!);
      const broadcast = el.querySelector('[aria-label="最近回合播报"]')!;
      const trade = broadcastTrigger(el, "珍宝成交");
      expect(trade.getAttribute("aria-expanded")).toBe("false");
      expect(trade.textContent).toContain(`−${paid}`);
      expect(broadcast.querySelector(".match-treasure-card")).toBeNull();

      click(trade);
      expect(trade.getAttribute("aria-expanded")).toBe("true");
      const detail = document.getElementById(trade.getAttribute("aria-controls")!);
      expect(detail?.textContent).toContain(`${seller.guohao} +${paid}`);
      expect(detail?.textContent).toContain(`${buyer.guohao} −${paid}`);
      const card = detail?.querySelector(".match-treasure-card");
      expect(card?.textContent).toContain("小斛");
      expect(cardPaints.get(card!.querySelector("canvas")!)?.image.getAttribute("src")).toEndWith(
        "/v27-hu.webp",
      );

      click(q(el, TESTIDS.pileTreasures)!);
      click(q(el, TESTIDS.pileBroadcast)!);
      const reopened = broadcastTrigger(el, "珍宝成交");
      expect(reopened.getAttribute("aria-expanded")).toBe("true");
      const round = broadcastTrigger(el, "轮结算");
      click(round);
      expect(reopened.getAttribute("aria-expanded")).toBe("false");
      expect(round.getAttribute("aria-expanded")).toBe("true");
      click(round);
      expect(round.getAttribute("aria-expanded")).toBe("false");
      expect(el.querySelector('[aria-label="最近回合播报"] .match-treasure-card')).toBeNull();
    } finally {
      setSnapPin(false);
      localStorage.removeItem(E2E_DEBUG_BRIDGE_KEY);
    }
  });

  it("寻宝拼点恢复后不出，按原骰归堆且手牌架立即可用", async () => {
    const { el, engine, snap } = startGame([
      { kind: "armPhase", activeIndex: 0, turnPhase: "AwaitingJinnang" },
      { kind: "giveJinnang", seat: 0, cards: ["寻宝", "略胜一筹", "急行令"] },
      { kind: "filterTreasureDeckByLevel", level: 7 },
    ]);
    engine.dice.setRngState(46);
    const result = () => docQ(TESTIDS.treasureExploration)!.textContent;
    const before = snap().players[0].treasures;
    click(q(el, TESTIDS.jinnangToggle)!);
    click(q(el, TESTIDS.jinnangCard("寻宝"))!);
    click(q(el, TESTIDS.actionbarPlay)!);
    expect(result()).toContain("原骰 6 点");
    expect(result()).not.toMatch(/略胜一筹|拼点值|获得|未得|持有/);

    click(q(el, TESTIDS.reactionDecline)!);
    expect(result()).toContain("原骰 6 点");
    expect(result()).not.toContain("略胜一筹");
    expect(result()).toContain("放回牌堆底");
    expect(result()).toContain(`共 ${before.length} 件`);
    expect(snap().players[0].treasures).toEqual(before);
    expect(engine.treasureDeck.at(-1)?.name).toBe("传国玉玺");
    expect(docQ(TESTIDS.treasureFlight(0))).toBeNull();
    click(q(el, TESTIDS.jinnangCard("急行令"))!);
    click(q(el, TESTIDS.actionbarPlay)!);
    expect(snap().players[0].jinnangHand).toEqual(["略胜一筹"]);
    await settle();
  });

  it.each(["合批购地", "连续两批升级"])(
    "本人寻宝接行军，%s仍可读判词并一次决定",
    async (delivery) => {
      const engine = seedEngine();
      const buying = delivery === "合批购地";
      const [start, city] = unownedRoute(
        engine,
        2,
        ([, target]) => engine.catalog.get(target.propertyId)!.tier === "县",
      );
      applyPlant(engine, { kind: "placePlayer", seat: 0, position: start.index });
      applyPlant(engine, { kind: "armPhase", activeIndex: 0, turnPhase: "AwaitingJinnang" });
      applyPlant(engine, { kind: "giveJinnang", seat: 0, cards: ["寻宝"] });
      applyPlant(engine, { kind: "pinDice", channel: "march", values: [1] });
      if (!buying)
        applyPlant(engine, {
          kind: "grantProperty",
          seat: 0,
          propertyId: city.propertyId,
          level: 1,
        });
      engine.dice.setRngState(45);
      const { controller } = mountScrolls(engine);
      await act(async () => {
        engine.submitCommand({ type: "useJinnang", cardId: "寻宝", handIndex: 0 });
        const first = seatEventBatch(engine, 0);
        if (!buying) controller.receiveEvents(first);
        engine.submitCommand({ type: "rollAndMove" });
        const march = seatEventBatch(engine, 0);
        if (buying) march.events.unshift(...first.events);
        controller.receiveEvents(march);
      });
      const result = () => docQ(TESTIDS.treasureExploration)?.textContent;
      expect(result()).toBeDefined();
      expect(result()).toContain("带血的诏书");
      expect(result()).toContain("6 级");
      expect(result()).toContain("原骰 6 点");
      await clock.advanceWithPaint(700, 2 * FX.sealSlamMs);
      expect(result()).toContain("获得珍宝");
      click(docQ(TESTIDS.actionButton(buying ? "buy" : "upgrade"))!);
      expect(engine.players[0].properties).toContainEqual(
        expect.objectContaining({ propertyId: city.propertyId, level: buying ? 1 : 2 }),
      );
      await clock.advance(FX.treasureExplorationMs);
      expect(result()).toBeUndefined();
    },
  );

  it.each(["中途减动", "查首笔", "自动掷骰"])(
    "连续探宝按当次原骰、拼点值和得失揭晓，%s不泄露下一笔",
    async (mode) => {
      const engine = seedEngine();
      applyPlant(engine, { kind: "armPhase", activeIndex: 1, turnPhase: "AwaitingJinnang" });
      const roll = mode === "自动掷骰";
      applyPlant(engine, {
        kind: "giveJinnang",
        seat: 1,
        cards: roll ? ["寻宝", "寻宝"] : ["寻宝", "寻宝", "急行令"],
      });
      if (roll) applyPlant(engine, { kind: "pinDice", channel: "march", values: [1] });
      prepareTwoExplorations(engine);
      const { controller, el } = mountScrolls(engine, <GameScreen withBroadcast />);
      click(q(el, TESTIDS.pileBroadcast)!);
      const sounds = recordAudio();
      const play = () => {
        engine.submitCommand({ type: "useJinnang", cardId: "寻宝", handIndex: 0 });
        return seatEventBatch(engine, 0);
      };
      await act(async () => {
        const first = play();
        const second = play();
        second.events.unshift(...first.events);
        if (roll) {
          engine.submitCommand({ type: "rollAndMove" });
          const march = seatEventBatch(engine, 0);
          march.events.unshift(...second.events);
          controller.receiveEvents(march);
        } else controller.receiveEvents(second);
      });
      const feed = () => el.querySelector('[aria-label="第 1 回合"]')!.textContent;
      const edict = () => broadcastTrigger(el, "带血的诏书");
      expect(controller.seatView.snapshot.players[1].treasures).toHaveLength(4);
      if (roll) expect(sounds).toContain("diceLand");
      expect(feed()).not.toContain("蓑衣");
      expect(edict().textContent).toContain("原骰 6 点");
      expect(feed()).not.toContain("探宝成功");
      await clock.advance(FX.sealSlamMs);
      expect(edict().textContent).toContain("拼点值 6 点");
      expect(feed()).not.toContain("探宝成功");
      if (mode === "中途减动") {
        try {
          changeMotion("reduce");
          expect(edict().textContent).toContain("探宝成功");
          expect(broadcastTrigger(el, "蓑衣").textContent).toContain("探宝成功");
          expect(docQ(TESTIDS.treasureExploration)?.textContent).toContain("持有珍宝共 4 件");
        } finally {
          changeMotion("no-preference");
        }
        await clock.advance(FX.treasureExplorationMs);
        expect(docQ(TESTIDS.treasureFlight(1)) === null).toBe(true);
        expect(docQ(TESTIDS.fxSeal("得")) === null).toBe(true);
        expect(sounds).not.toContain("stamp");
        return;
      }
      if (mode === "查首笔") {
        const firstSeal = docQ(TESTIDS.fxSeal("得"))!;
        click(edict());
        await settle();
        expect(feed()).toContain("持有珍宝共 3 件");
        expect(firstSeal.isConnected).toBe(false);
        expect(sounds).not.toContain("stamp");
      } else {
        await clock.advance(FX.sealSlamMs);
        expect(edict().textContent).toContain("探宝成功");
        expect(feed()).not.toContain("蓑衣");
        await act(async () => nextFrame());
        await clock.advance(FX.treasureExplorationMs - 2 * FX.sealSlamMs);
      }
      expect(broadcastTrigger(el, "蓑衣").textContent).toContain("原骰 3 点");
      expect(docQ(TESTIDS.treasureFlight(1)) !== null).toBe(true);
      await clock.advance(2 * FX.sealSlamMs);
      expect(broadcastTrigger(el, "蓑衣").textContent).toContain("探宝成功");
      if (mode === "查首笔") {
        const seal = docQ(TESTIDS.fxSeal("得"))!;
        const land = () =>
          seal.dispatchEvent(
            new AnimationEvent("animationend", { animationName: "fx-seal-slam", bubbles: true }),
          );
        act(() => {
          land();
          land();
        });
        expect(sounds.filter((sound) => sound === "stamp")).toHaveLength(1);
      }
      await act(async () => nextFrame());
      await clock.advance(FX.treasureExplorationMs - 2 * FX.sealSlamMs);
      expect(docQ(TESTIDS.treasureFlight(1)) === null).toBe(true);
    },
  );

  it("寻宝、回都和判胜合批时亮牌一次，判词退场后查战报不再亮牌", async () => {
    const engine = seedEngine();
    const capital = engine.players[0].capitalIndex;
    for (const op of [
      { kind: "armPhase", activeIndex: 0, turnPhase: "AwaitingJinnang" },
      { kind: "giveJinnang", seat: 0, cards: ["寻宝"] },
      {
        kind: "placePlayer",
        seat: 0,
        position: (capital + engine.board.count - 4) % engine.board.count,
      },
      { kind: "setCash", seat: 0, cash: 14000 },
      { kind: "pinDice", channel: "march", values: [5] },
    ] satisfies PlantOp[])
      applyPlant(engine, op);
    engine.dice.setRngState(45);
    const { controller, el } = mountScrolls(engine, <GameScreen withBroadcast />);
    click(q(el, TESTIDS.pileBroadcast)!);
    await act(async () => {
      engine.submitCommand({ type: "useJinnang", cardId: "寻宝", handIndex: 0 });
      const first = seatEventBatch(engine, 0);
      engine.submitCommand({ type: "rollAndMove" });
      const march = seatEventBatch(engine, 0);
      march.events.unshift(...first.events);
      controller.receiveEvents(march);
    });
    expect(engine.phase).toBe("GameOver");
    const result = () => docQ(TESTIDS.treasureExploration)?.textContent;
    expect(result()).toContain("获得珍宝");
    await act(async () => nextFrame());
    await clock.advanceWithPaint(FX.treasureExplorationMs, 2 * FX.sealSlamMs);
    expect(el.querySelector('[aria-label="事件播报"][role="status"]')?.textContent).toContain(
      "正在行军",
    );
    expect(result()).toBeUndefined();
    click(docQ(TESTIDS.settingsButton)!);
    // 查战报交还在途行军，等同批回都和判胜的异步更新一起提交。
    await act(async () => click(docQ(TESTIDS.settingsWarReport)!));
    expect(result()).toBeUndefined();
  });

  it("旁观席停留在城池快查仍逐件揭晓寻宝，下一张公开牌接替后得印不再补响", async () => {
    const engine = seedEngine();
    applyPlant(engine, { kind: "armPhase", activeIndex: 1, turnPhase: "AwaitingJinnang" });
    applyPlant(engine, { kind: "giveJinnang", seat: 1, cards: ["寻宝", "寻宝", "急行令"] });
    prepareTwoExplorations(engine);
    const { controller } = mountScrolls(engine);
    const sounds = recordAudio();
    const play = (cardId: string) =>
      act(async () => {
        engine.submitCommand({ type: "useJinnang", cardId, handIndex: 0 });
        controller.receiveEvents();
      });
    click(document.querySelector(TESTIDS.city(3))!);
    await play("寻宝");
    expect(docQ(T.tileDetailScroll)).not.toBeNull();
    const seal = docQ(TESTIDS.fxSeal("得"))!;
    expect(docQ(TESTIDS.treasureFlight(1))).not.toBeNull();
    // 手动回看其他席，得宝席滚出左翼时保留判词，滚回也不能补飞。
    const rail = docQ(TESTIDS.seatRail)!;
    Object.defineProperties(rail, {
      clientHeight: { value: 80 },
      scrollHeight: { value: 160 },
    });
    rail.getBoundingClientRect = () => new DOMRect(0, 40, 80, 80);
    act(() => {
      rail.dispatchEvent(new Event("scroll"));
    });
    expect(docQ(TESTIDS.treasureFlight(1)) === null).toBe(true);
    expect(docQ(TESTIDS.treasureExploration)?.textContent).toContain("获得珍宝");
    rail.getBoundingClientRect = () => new DOMRect(0, 0, 80, 80);
    act(() => {
      rail.dispatchEvent(new Event("scroll"));
    });
    expect(docQ(TESTIDS.treasureFlight(1)) === null).toBe(true);
    await play("寻宝");
    await play("急行令");
    expect(docQ(TESTIDS.treasureExploration)?.textContent).toContain("带血的诏书");
    await clock.advanceWithPaint(FX.treasureExplorationMs, 2 * FX.sealSlamMs);
    expect(docQ(TESTIDS.treasureExploration)?.textContent).toContain("蓑衣");
    await clock.advanceWithPaint(FX.treasureExplorationMs, 2 * FX.sealSlamMs);
    expect(document.querySelector(".public-card-table")?.getAttribute("aria-label")).toContain(
      "打出急行令",
    );
    expect(docQ(TESTIDS.treasureExploration) === null).toBe(true);
    act(() =>
      seal.dispatchEvent(
        new AnimationEvent("animationend", { animationName: "fx-seal-slam", bubbles: true }),
      ),
    );
    await clock.advance(FX.treasureExplorationMs);
    expect(docQ(TESTIDS.treasureExploration) === null).toBe(true);
    expect(docQ(TESTIDS.treasureFlight(1)) === null).toBe(true);
    expect(sounds).not.toContain("stamp");
  });

  it("访客寻宝后在途经城直接拦停，城主可在抵达后交易", async () => {
    clock.restore();
    clock = installControlledClock({ monotonic: true });
    const engine = seedEngine();
    engine.gainSkill(0, "yuli");
    const [start, city] = unownedRoute(
      engine,
      3,
      ([, target]) => engine.catalog.get(target.propertyId)!.tier === "县",
    );
    for (const op of [
      { kind: "armPhase", activeIndex: 1, turnPhase: "AwaitingJinnang" },
      { kind: "giveJinnang", seat: 1, cards: ["寻宝"] },
      { kind: "placePlayer", seat: 1, position: start.index },
      { kind: "setCash", seat: 1, cash: 5000 },
      { kind: "grantProperty", seat: 0, propertyId: city.propertyId, level: 1 },
      { kind: "giveJinnang", seat: 0, cards: ["半路杀出"] },
      { kind: "giveTreasure", seat: 0, treasures: [SMALL_HU] },
      { kind: "pinDice", channel: "march", values: [2] },
    ] satisfies PlantOp[])
      applyPlant(engine, op);
    const { controller, el } = mountScrolls(engine, <GameScreen withBroadcast />);
    click(q(el, TESTIDS.pileBroadcast)!);
    act(() => {
      engine.submitCommand({ type: "useJinnang", cardId: "寻宝", handIndex: 0 });
      controller.receiveEvents();
    });
    await settle();
    expect(controller.seatView.snapshot.turnPhase).toBe("Roll");
    expect(docQ(TESTIDS.treasureExploration)).not.toBeNull();
    expect(controller.fxBusy).toBe(false);
    act(() => {
      engine.submitCommand({ type: "rollAndMove" });
      controller.resync();
    });
    expect(engine.turnPhase).toBe("AwaitingReaction");
    const inspection = controller.seatView.snapshot.pendingReaction?.view;
    if (inspection?.kind !== "march") throw new Error(`${city.name}缺少拦检窗`);
    expect(inspection.tileIndex).toBe(city.index);
    const reactionTarget = () =>
      el
        .querySelector(TESTIDS.city(inspection.tileIndex))!
        .getAttribute("data-city-reaction-target");
    expect(reactionTarget()).toBe("march");

    act(() => {
      engine.submitCommand({
        type: "respondReaction",
        seat: 0,
        use: true,
        cardId: "半路杀出",
        handIndex: 0,
        targetTileIndex: inspection.tileIndex,
      });
      controller.receiveEvents();
    });
    await settle();
    expect(controller.seatView.snapshot.turnPhase).toBe("AwaitingTreasureOwner");
    const notice = docQ(TESTIDS.noticeBanner);
    const [owner, mover] = controller.seatView.snapshot.players;
    expect(notice?.querySelector("[data-stage=stopped]")?.getAttribute("aria-label")).toBe(
      `${owner.guohao}打出半路杀出`,
    );
    expect(reactionTarget()).toBeNull();
    expect(docQ(TESTIDS.duelOverlay)).toBeNull();
    const tradePanel = docQ(TESTIDS.treasureTrade)!;
    const offer = tradePanel.querySelector("footer")!;
    expect(offer.textContent).toContain(mover.guohao);
    expect(offer.textContent).toContain(formatMoney(mover.cash));
    expect(q(tradePanel, T.cityLevels(city.index))?.textContent).toContain(city.name);
    expect(el.querySelector('[aria-label="事件播报"]')?.textContent).toBeUndefined();
    expect(docQ(TESTIDS.treasureExploration)).toBeNull();
    click(el.querySelector(TESTIDS.city(10))!);
    expect(docQ(T.tileDetailScroll)).toBeNull();
    expect(docQ(TESTIDS.treasureTrade)?.hasAttribute("hidden")).toBe(false);
    expect(docQ(TESTIDS.treasureTradeSkip)?.hasAttribute("disabled")).toBe(false);

    click(docQ(TESTIDS.treasureTradeItem(SMALL_HU.id))!);
    click(docQ(TESTIDS.treasureTradeMode("fair"))!);
    click(docQ(TESTIDS.treasureTradeConfirm)!);
    await settle();
    expect(el.textContent).not.toContain("珍宝成交");
    const coin = docQ(TESTIDS.cashFly(0))!;
    await act(async () => coin.dispatchEvent(new Event("animationend", { bubbles: true })));
    expect(docQ(TESTIDS.seatSelf)?.textContent).toContain(`+${SMALL_HU_PRICE}`);
    const skill = docQ(TESTIDS.cashFly(0))!;
    await act(async () => skill.dispatchEvent(new Event("animationend", { bubbles: true })));
    expect(docQ(TESTIDS.seatSelf)?.textContent).toContain("渔翁得利+15");
    const trade = broadcastTrigger(el, "珍宝成交");
    expect(trade.textContent).toContain(city.name);
    click(trade);
    const receipt = docQ(TESTIDS.citySettlement);
    expect(receipt?.textContent).toContain(`${city.name} · 升至 2 级`);
    expect(receipt?.textContent).toContain(`${owner.guohao} +${SMALL_HU_PRICE}`);
    expect(receipt?.textContent).toContain(`${mover.guohao} −${SMALL_HU_PRICE}`);
  });

  it("城主提前拒售，锦囊页不插入结果，切回播报等访客到达才揭晓拒售", async () => {
    const engine = seedEngine();
    const [start, , city] = unownedRoute(engine, 3);
    for (const op of [
      { kind: "armPhase", activeIndex: 0, turnPhase: "Roll" },
      { kind: "placePlayer", seat: 0, position: start.index },
      { kind: "grantProperty", seat: 1, propertyId: city.propertyId, level: 1 },
      { kind: "giveTreasure", seat: 1, treasures: [SMALL_HU] },
      { kind: "pinDice", channel: "march", values: [2] },
    ] satisfies PlantOp[])
      applyPlant(engine, op);
    const { controller, el } = mountScrolls(engine, <GameScreen withBroadcast />);
    click(q(el, TESTIDS.jinnangToggle)!);
    const status = () => el.querySelector('[aria-label="事件播报"]')?.textContent;
    const play = (cmd: GameCommand) =>
      act(async () => {
        engine.submitCommand(cmd);
        controller.receiveEvents();
      });
    await play({ type: "rollAndMove" });
    const [guest, owner] = controller.seatView.snapshot.players;
    const visitTurn = engine.turnNumber;
    expect(status()).toBeUndefined();
    click(q(el, TESTIDS.pileBroadcast)!);
    expect(status()).toContain("决定是否交易");
    await play({ type: "resolveTreasureOwner", action: { type: "skip" } });
    expect(status()).not.toContain("决定是否交易");
    expect(status()).toContain("0/2");
    expect(status()).not.toContain("不交易");
    await act(nextFrame);
    await clock.frames(MARCH.maxSegMs);
    expect(status()).toContain("1/2");
    expect(status()).not.toContain("不交易");
    expect(docQ(TESTIDS.treasureTransfer) === null).toBe(true);
    await clock.frames(MARCH.maxSegMs);
    expect(status()).toContain(`到达${city.name}`);
    expect(status()).toContain(`城主${owner.guohao}不交易`);
    click(q(el, TESTIDS.jinnangToggle)!);
    const refusal = docQ(TESTIDS.treasureTransfer);
    expect(refusal?.getAttribute("aria-label")).toBe(
      `${city.name}，${owner.guohao}拒绝向${guest.guohao}出售珍宝`,
    );
    expect(refusal?.querySelector(".match-treasure-card") === null).toBe(true);
    for (const [seat, { cash, treasures }] of [guest, owner].entries())
      expect(controller.seatView.snapshot.players[seat]).toMatchObject({ cash, treasures });

    await clock.advance(999);
    expect(docQ(TESTIDS.treasureTransfer)).not.toBeNull();
    await clock.advance(1);
    expect(docQ(TESTIDS.treasureTransfer)).toBeNull();
    click(el.querySelector(TESTIDS.city(city.index))!);
    const record = cityTrades()!.textContent;
    expect(record).toContain(`第 ${visitTurn} 回合`);
    expect(record).toContain(`城主${owner.guohao}`);
    expect(record).toContain(`访客${guest.guohao}`);
    expect(record).toContain("拒售");
    expect(record).not.toMatch(/小斛|两|成交/);
    click(el.querySelector(TESTIDS.city(start.index))!);
    expect(cityTrades() === null).toBe(true);
  });

  it.each(["选牌再取消", "直接结束出牌"])(
    "城主待答时保留宝匣，换席后%s立即收起拒售",
    async (action) => {
      const engine = seedEngine();
      const [start, city] = unownedRoute(engine, 2);
      giveJinnang(engine, 0, ["兵粮寸断"]);
      grantProperty(engine, 1, city.propertyId, 1);
      armPhase(engine, { activeIndex: 3, turnPhase: "Roll" });
      placePlayer(engine, 3, start.index);
      applyPlant(engine, { kind: "pinDice", channel: "march", values: [1] });
      expect(engine.submitCommand({ type: "rollAndMove" })).toBeUndefined();
      const { controller } = mountScrolls(engine);
      const transfer = () => docQ(TESTIDS.treasureTransfer)?.getAttribute("data-trade");
      await clock.advance(10_000);
      expect(transfer()).toBe("waiting");
      await act(async () => {
        engine.submitCommand({ type: "resolveTreasureOwner", action: { type: "skip" } });
        controller.receiveEvents();
      });
      expect(transfer()).toBe("refused");
      if (action === "直接结束出牌") {
        click(docQ(TESTIDS.actionbarPass)!);
        await settle();
        expect(controller.seatView.snapshot.turnPhase).toBe("Roll");
        expect(transfer()).toBeUndefined();
        return;
      }
      click(docQ(TESTIDS.jinnangCard("兵粮寸断"))!);
      expect(controller.seatView.jinnang?.selectedOption?.id).toBe("兵粮寸断");
      expect(transfer()).toBeUndefined();
      click(docQ(TESTIDS.actionbarCancel)!);
      expect(transfer()).toBeUndefined();
    },
  );

  it("比价按原触点时长判定，长帧先派松手、移出和系统取消均不误选珍宝", async () => {
    const handles = startGame();
    plantTrade(handles);
    const item = docQ(TESTIDS.treasureTradeItem(SMALL_HU.id))!;
    using hit = spyOn(document, "elementFromPoint").mockReturnValue(item);
    const reading = () => docQ(TESTIDS.treasureTradeReading);
    for (const ms of [917, 500, 900, 1900, 1934]) {
      point(item, "pointerdown");
      // 同一帧收齐按下和松手，定时器还没机会运行。
      const up = new PointerEvent("pointerup", { ...touch, clientX: 750, clientY: 54 });
      Object.defineProperty(up, "timeStamp", { value: performance.now() + ms });
      act(() => item.dispatchEvent(up));
      point(item, "click");
      expect(reading() !== null, `${ms}ms`).toBe(true);
      click(q(reading()!, TESTIDS.modalClose)!);
      await clock.advance(500);
      expect(reading()).toBeNull();
      expect(item.getAttribute("aria-pressed")).toBe("false");
    }
    for (const event of [
      "pointermove",
      "pointercancel",
      "lostpointercapture",
      "dafung-safe-area",
    ]) {
      point(item, "pointerdown");
      if (event === "pointermove") hit.mockReturnValueOnce(document.body);
      if (event === "dafung-safe-area") window.dispatchEvent(new Event(event));
      else point(item, event, 748);
      await clock.advance(917);
      point(item, "pointerup");
      point(item, "click");
      expect(reading()).toBeNull();
      expect(item.getAttribute("aria-pressed")).toBe("false");
    }
    point(item, "pointerdown");
    await clock.advance(499);
    point(item, "pointerup");
    expect(item.getAttribute("aria-pressed")).toBe("true");
    expect(reading()).toBeNull();
  });

  it("汉中首次选宝保留方式，换宝须重选，暂收查榜和查看沙盘后只提交一件小斛", async () => {
    using back = androidBack();
    const handles = startGame();
    const { roundAnchor, players } = handles.engine;
    const last = (roundAnchor + players.length - 1) % players.length;
    handles.writeEngine((game) => {
      armPhase(game, { round: 7, activeIndex: last });
      landActiveAt(game, unownedRoute(game, 1)[0].index);
    });
    handles.plant({ kind: "armFirstTrend", name: "富甲天下" });
    handles.writeEngine((e) => e.submitCommand({ type: "endDecision" }));
    const propertyId = plantTrade(handles, 2);
    handles.plant({ kind: "setDefense", seat: 0, propertyId, defense: 11 });
    const { engine, snap } = handles;
    const panel = docQ(TESTIDS.treasureTrade)!;
    const shelf = panel.querySelector<HTMLElement>('[data-slot="scroll-area-viewport"]')!;
    const hat = docQ(TESTIDS.treasureTradeItem(STRAW_HAT.id))!;
    const bing = docQ(TESTIDS.treasureTradeItem(HU_BING.id))!;
    const item = docQ(TESTIDS.treasureTradeItem(SMALL_HU.id))!;
    const confirm = docQ(TESTIDS.treasureTradeConfirm)!;
    const quote = panel.querySelector("output")!;
    const fair = docQ(TESTIDS.treasureTradeMode("fair"))!;
    const premium = docQ(TESTIDS.treasureTradeMode("premium"))!;
    const upgradedDefense = quote.querySelector(".treasure-trade-defense strong")!;
    const checkOffers = (name: string, guidePrice: string, premiumPrice: string) => {
      expect(panel.querySelector("footer output")?.textContent).toBe(name);
      expect(fair.querySelector("data")?.textContent).toBe(guidePrice);
      expect(premium.querySelector("data")?.textContent).toBe(premiumPrice);
    };
    const logLenBefore = engine.log.length;
    click(fair);
    expect(confirm.hasAttribute("disabled")).toBe(true);
    click(hat);
    expect(confirm.hasAttribute("disabled")).toBe(false);
    checkOffers("草帽", "100 两", "550 两");
    click(bing);
    checkOffers("胡饼", "100 两", "550 两");
    expect(confirm.hasAttribute("disabled")).toBe(true);
    expect(fair.getAttribute("aria-pressed")).toBe("false");
    expect(upgradedDefense.getAttribute("aria-hidden")).toBe("true");
    click(premium);
    // 横屏换向或导航栏收放可能只变安全区。即使松手仍命中原控件，也不能沿用旧触点。
    for (const target of [hat, fair, confirm, docQ(TESTIDS.treasureTradeSkip)!]) {
      using _hit = spyOn(document, "elementFromPoint").mockReturnValue(target);
      point(target, "pointerdown");
      window.dispatchEvent(new Event("dafung-safe-area"));
      point(target, "pointerup");
      point(target, "click");
      expect(snap().turnPhase).toBe("AwaitingTreasureOwner");
      expect(bing.getAttribute("aria-pressed")).toBe("true");
      expect(premium.getAttribute("aria-pressed")).toBe("true");
    }
    checkOffers("胡饼", "100 两", "550 两");
    expect(confirm.hasAttribute("disabled")).toBe(false);
    click(item);
    checkOffers("小斛", "200 两", "650 两");
    expect(confirm.hasAttribute("disabled")).toBe(true);
    expect(premium.getAttribute("aria-pressed")).toBe("false");
    click(premium);
    expect(upgradedDefense.getAttribute("aria-hidden")).toBe("true");
    expect(quote.textContent).toContain("2 级");
    click(fair);
    expect(item.getAttribute("aria-pressed")).toBe("true");
    expect(upgradedDefense.getAttribute("aria-hidden")).toBe("false");
    expect(quote.textContent).toContain("2→3 级");
    expect(quote.textContent).toContain("11/30→11/20");
    expect(shelf.contains(confirm)).toBe(false);
    shelf.scrollTop = 58;
    const city = engine.board.at(snap().players[1].position);
    const levels = q(panel, T.cityLevels(city.index));
    expect(levels !== null).toBe(true);
    click(levels!);
    expect(docQ(T.cityLevelsDialog)?.textContent).toContain(city.name);
    back.press();
    expect(docQ(T.cityLevelsDialog)).toBeNull();
    expect(shelf.scrollTop).toBe(58);
    expect(confirm.hasAttribute("disabled")).toBe(false);
    const contact = { bubbles: true, pointerType: "touch", pointerId: 1, isPrimary: true };
    act(() => hat.dispatchEvent(new PointerEvent("pointerdown", contact)));
    await clock.advance(500);
    act(() => {
      hat.dispatchEvent(new PointerEvent("pointerup", contact));
      hat.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    });
    const reading = docQ(TESTIDS.treasureTradeReading);
    expect(reading?.textContent).toContain(STRAW_HAT.name);
    back.press();
    await settle();
    expect(docQ(TESTIDS.treasureTradeReading)).toBeNull();
    expect(shelf.scrollTop).toBe(58);
    expect(item.getAttribute("aria-pressed")).toBe("true");
    expect(snap().players[0].properties.find((h) => h.propertyId === propertyId)?.level).toBe(2);
    const mapCity = handles.el.querySelector(TESTIDS.city(city.index))!;
    click(mapCity);
    expect(docQ(T.tileDetailScroll) === null).toBe(true);
    click(docQ(TESTIDS.modalMinimize)!);
    expect(panel.hasAttribute("hidden")).toBe(true);
    expect(docQ(TESTIDS.worldTrend)).not.toBeNull();
    click(docQ(TESTIDS.worldTrend)!);
    await settle();
    expectActiveDialog(docQ(TESTIDS.trendStandings)!);
    back.press();
    await settle();
    expect(docQ(TESTIDS.trendStandings)).toBeNull();
    expect(panel.hasAttribute("hidden")).toBe(true);
    click(mapCity);
    expect(docQ(T.tileDetailScroll)).not.toBeNull();
    expect(cityTrades()?.textContent).toContain("等待城主答复");
    expect(cityTrades()?.textContent).not.toMatch(/小斛|两|升级|拒售/);
    back.press();
    expect(panel.hasAttribute("hidden")).toBe(false);
    expect(shelf.scrollTop).toBe(58);
    expect(item.getAttribute("aria-pressed")).toBe("true");
    expect(snap().turnPhase).toBe("AwaitingTreasureOwner");
    click(confirm);
    const commands = engine.log
      .slice(logLenBefore)
      .filter((line) => line.category === "cmd")
      .map((line) => JSON.parse(line.detail));
    expect(commands).toEqual([
      { type: "resolveTreasureOwner", action: { type: "fair", treasureId: SMALL_HU.id } },
    ]);
    expect(snap().players[0].properties.find((h) => h.propertyId === propertyId)).toMatchObject({
      level: 3,
      defense: 11,
    });
    expect(snap().players[0].treasures.map((t) => t.id)).toEqual([
      STRAW_HAT.id,
      HU_BING.id,
      SECOND_HU.id,
    ]);
    expect(snap().players[1].treasures.some((t) => t.id === SMALL_HU.id)).toBe(true);
    await clock.advance(0);
    expect(docQ(TESTIDS.treasureTrade)).toBeNull();
  });

  it("买家先付货款才得宝，招财进宝不能在实付前虚报达标", async () => {
    const engine = seedEngine();
    engine.gainSkill(1, "delongwangshu");
    setCash(engine, 1, 14990);
    setCash(engine, 0, 14800);
    grantProperty(engine, 0, "prop-hanzhong", 2);
    applyPlant(engine, { kind: "giveTreasure", seat: 0, treasures: [HU_BING] });
    armPhase(engine, { activeIndex: 1, turnPhase: "Roll" });
    placePlayer(engine, 1, engine.tileIndexOfProperty("prop-hanzhong") - 1);
    applyPlant(engine, { kind: "pinDice", channel: "march", values: [1] });
    engine.submitCommand({ type: "rollAndMove" });
    mountScrolls(engine);
    const buyer = () => docQ(TESTIDS.seatLocate(1))!;
    click(docQ(TESTIDS.treasureTradeMode("fair"))!);
    click(docQ(TESTIDS.treasureTradeConfirm)!);
    await settle();
    expect(buyer().getAttribute("aria-label")).toContain("现金 14990 两");
    expect(buyer().getAttribute("aria-description")).not.toContain("成交");
    const handover = () => docQ(TESTIDS.treasureTransfer)?.getAttribute("aria-label");
    expect(handover()).toMatch(/汉中.*公道买卖.*100 两.*在途.*胡饼待交割/);
    expect(handover()).not.toMatch(/实收|交付|招财进宝/);
    await act(async () =>
      docQ(TESTIDS.cashFly(0))!.dispatchEvent(new Event("animationend", { bubbles: true })),
    );
    expect(handover()).toMatch(/汉中.*公道买卖.*交付胡饼.*实收.*100 两.*招财进宝/);
    expect(buyer().getAttribute("aria-label")).toContain("现金 14965 两");
    expect(docQ(TESTIDS.seat(1))!.querySelector(".game-cash-float")?.textContent).toBe("−100 两");
    const changes = buyer().getAttribute("aria-description");
    expect(changes).toMatch(
      /胡饼成交 −100 两，魏领跑，现金 14890 两。招财进宝 \+75 两，.+领跑，现金 14965 两/,
    );
    expect(changes).not.toMatch(/达标|跌回/);
  });

  it("百业兴旺清算期间仅升级，恢复后付清才在同笔成交中列出货款和补牌", async () => {
    const engine = seedPlayingEngine([
      { ...SEATS[0], guohao: "蜀" },
      { ...SEATS[1], guohao: "魏" },
      ...SEATS.slice(2),
    ]);
    engine.gainSkill(1, "delongwangshu");
    const propertyId = "prop-hanzhong";
    for (const op of [
      { kind: "grantProperty", seat: 0, propertyId, level: 2 },
      { kind: "giveTreasure", seat: 0, treasures: [HU_BING] },
      { kind: "giveTreasure", seat: 1, treasures: [SMALL_HU] },
      { kind: "setCash", seat: 1, cash: 40 },
      { kind: "armPhase", activeIndex: 1, turnPhase: "Roll", round: 8, turnNumber: 29 },
      { kind: "armFirstTrend", name: "百业兴旺" },
      { kind: "placePlayer", seat: 1, position: engine.tileIndexOfProperty(propertyId) - 1 },
      { kind: "pinDice", channel: "march", values: [1] },
    ] satisfies PlantOp[])
      applyPlant(engine, op);
    engine.submitCommand({ type: "rollAndMove" });
    const { el, snap, controller } = mountScrolls(engine, <GameScreen withBroadcast />);
    const [seller, visitor] = snap().players;
    click(docQ(TESTIDS.treasureTradeMode("fair"))!);
    click(docQ(TESTIDS.treasureTradeConfirm)!);
    await settle();
    expect(snap().turnPhase).toBe("AwaitingBankruptcySettle");
    expect(snap().players[0].cash).toBe(seller.cash);
    expect(snap().players[0].jinnangHand).toEqual(seller.jinnangHand);
    expect(snap().players[0].properties.find((p) => p.propertyId === propertyId)?.level).toBe(3);
    expect(snap().players[1].treasures).toEqual(visitor.treasures);
    expect(docQ(TESTIDS.treasureTrade)).toBeNull();
    expect(docQ(T.bankruptcyScroll)).toBeNull();
    act(() => document.dispatchEvent(new Event("visibilitychange")));
    act(() => controller.resync());
    click(q(el, TESTIDS.pileBroadcast)!);
    const waiting = docQ(TESTIDS.treasureTradeWaiting)!;
    const transfer = () => docQ(TESTIDS.treasureTransfer)?.getAttribute("aria-label");
    expect(waiting.textContent).toContain(`${visitor.guohao}待付${seller.guohao} 100 两`);
    expect(waiting.textContent).toMatch(/胡饼托管中.*汉中已升至三级/);
    expect(el.textContent).not.toContain("珍宝成交");
    const toggle = waiting.querySelector("button")!;
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    click(toggle);
    expect(waiting.textContent).toMatch(/现银 40 两.*缺口 60 两/);
    click(q(el, TESTIDS.jinnangToggle)!);
    await clock.advance(10_000);
    expect(transfer()).toMatch(
      /汉中已升至三级.*公道买卖.*胡饼托管.*魏待付蜀 100 两.*现银 40 两.*差 60 两/,
    );
    const reward = () => q(el, TESTIDS.worldTrend)!.textContent;
    expect(reward()).not.toContain("成交补牌");
    expect(docQ(TESTIDS.treasureTransfer)?.textContent).toMatch(/汉中.*2→3.*40.*100.*差 60 两/);
    click(el.querySelector(TESTIDS.city(engine.tileIndexOfProperty(propertyId)))!);
    expect(cityTrades()?.textContent).toMatch(/胡饼托管中.*待付 100 两.*汉中已升至三级/);
    expect(cityTrades()?.textContent).not.toMatch(/成交|牌堆|小斛|变卖/);
    await act(async () => {
      engine.submitCommand({
        type: "confirmBankruptcySettle",
        assets: [{ kind: "treasure", id: SMALL_HU.id }],
      });
      controller.receiveEvents();
    });
    expect(docQ(TESTIDS.treasureTradeWaiting)).toBeNull();
    expect(el.textContent).not.toContain("珍宝成交");
    const coin = docQ(TESTIDS.cashFly(0))!;
    expect(transfer()).toMatch(/魏向蜀支付 100 两.*在途.*胡饼待交割/);
    expect(transfer()).not.toMatch(/实收|交付|招财进宝|还差/);
    expect(docQ(TESTIDS.treasureTransfer)?.textContent).toContain("变卖 +200 两");
    expect(cityTrades()?.textContent).toMatch(
      /公道买卖.*魏变卖 \+200 两.*100 两.*在途.*汉中已升至三级/,
    );
    expect(cityTrades()?.textContent).not.toMatch(/成交|付清|得胡饼|退回牌堆|收货款/);
    const gains = () => {
      const { strike, progress } = useFxStore.getState();
      const { log, players } = seatSummary(engine, 0);
      const groups = controller.publicActions.getState();
      const group = groups.find(({ actions }) => actions.some((row) => row.trade))!;
      const action = visibleStrikeAction(
        group.actions.find((row) => row.trade)!,
        strike,
      );
      const payments = seatCashEntries(1, readSeatBoard(players, engine), group, action, log);
      const income = payments.filter(({ reason }) => reason === skillById("delongwangshu").name);
      const entries = warReportView(
        new WarReportReader(),
        log,
        groups,
        strike,
        progress,
        useFxStore.getState().pendingSeatChanges,
        false,
      )
        .slice(0)
        .filter(({ brief }) => brief.includes("招财进宝") && brief.includes("75 两"));
      return { income, amounts: payments.map(({ amount }) => amount), reports: entries.length };
    };
    expect(gains()).toEqual({ income: [], amounts: [200], reports: 0 });
    expect(docQ(TESTIDS.seatCash(1))?.textContent).toBe("240");
    await act(async () => coin.dispatchEvent(new Event("animationend", { bubbles: true })));
    expect(snap().players[0].cash).toBe(seller.cash + 100);
    expect(gains()).toMatchObject({
      amounts: [200, -100, 75],
      income: [
        {
          amount: 75,
          city: engine.tileIndexOfProperty(propertyId),
          receipts: [
            {
              kind: "trade",
              buyerSeat: 1,
              sellerSeat: 0,
              price: 100,
              treasure: { id: HU_BING.id },
            },
          ],
        },
      ],
      reports: 1,
    });
    expect(docQ(TESTIDS.seatCash(1))?.textContent).toBe("215");
    expect(snap().players[1].cash).toBe(215);
    expect(snap().players[1].treasures.map(({ id }) => id)).toEqual([HU_BING.id]);
    expect(transfer()).toBe(
      "汉中已升至三级，公道买卖，魏变卖所得 200 两，蜀交付胡饼给魏，实收魏 100 两，魏招财进宝 +75 两",
    );
    act(() => document.dispatchEvent(new Event("visibilitychange")));
    expect(transfer()).toBeUndefined();
    expect(cityTrades()?.textContent).toMatch(
      /第 29 回合.*魏变卖 \+200 两.*付清.*魏得胡饼.*蜀收.*100 两.*魏招财进宝 \+75 两/,
    );
    expect(cityTrades()!.children.length).toBe(1);
    click(docQ(T.scrollClose)!);
    expect(reward()).toContain("蜀成交补牌 2 张");
    click(q(el, TESTIDS.pileBroadcast)!);
    click(broadcastTrigger(el, "珍宝成交"));
    const receipt = docQ(TESTIDS.citySettlement)!.textContent;
    expect(receipt).toContain(`${visitor.guohao} −100 两`);
    expect(receipt.match(/蜀 \+100 两/g)).toHaveLength(1);
    expect(receipt).toMatch(/蜀.*百业兴旺.*2 张锦囊/);
  });

  it("汉中易主后再交涉，归座仍能区分吴的拒售与蜀的破产清算所得", async () => {
    const engine = seedPlayingEngine(
      [..."魏蜀吴晋"].map((guohao) => ({ name: guohao, guohao, isBot: false })),
    );
    const propertyId = "prop-hanzhong";
    const tile = engine.tileIndexOfProperty(propertyId);
    const visit = () => {
      armPhase(engine, { turnPhase: "Roll" });
      placePlayer(engine, engine.activeIndex, tile - 1);
      applyPlant(engine, { kind: "pinDice", channel: "march", values: [1] });
      expect(engine.submitCommand({ type: "rollAndMove" })).toBeUndefined();
    };
    grantProperty(engine, 2, propertyId, 1);
    visit();
    engine.submitCommand({ type: "resolveTreasureOwner", action: { type: "skip" } });
    applyCityDamage(engine, engine.players[2], propertyId, 40, engine.players[1]);
    grantProperty(engine, 1, propertyId, 2);
    applyPlant(engine, { kind: "giveTreasure", seat: 1, treasures: [HU_BING] });
    applyPlant(engine, { kind: "giveTreasure", seat: 0, treasures: [STRAW_HAT, SMALL_HU] });
    applyPlant(engine, { kind: "setCash", seat: 0, cash: 40 });
    visit();
    engine.submitCommand({
      type: "resolveTreasureOwner",
      action: { type: "fair", treasureId: HU_BING.id },
    });
    mountScrolls(engine);
    click(docQ(T.bankruptcyDeclare)!);
    await settle();
    const transfer = () => docQ(TESTIDS.treasureTransfer)?.getAttribute("aria-label");
    expect(transfer()).toContain("胡饼托管");
    click(docQ(T.confirmOk)!);
    await settle();
    expect(transfer()).toMatch(/胡饼归还牌堆.*蜀收余银 40 两.*珍宝 2 件/);
    screen.cleanup();
    const resumed = mountScrolls(engine);
    expect(docQ(TESTIDS.treasureTransfer)).toBeNull();
    click(resumed.el.querySelector(TESTIDS.city(tile))!);
    const records = [...cityTrades()!.children].map((entry) => entry.textContent);
    expect(records).toEqual([
      expect.stringMatching(
        /第 2 回合.*城主蜀.*访客魏.*公道买卖.*魏破产.*胡饼未成交.*退回牌堆.*蜀收余银 \+40 两.*珍宝 \+2 件.*汉中保留三级/,
      ),
      expect.stringMatching(/第 1 回合.*城主吴.*访客晋.*拒售/),
    ]);
    expect(records.join("")).not.toMatch(/货款|100 两|魏得胡饼/);
    expect(records[1]).not.toMatch(/公道买卖|坐地起价/);
  });

  it.each([1, 0])("百业兴旺满级城公道成交，余 %i 张时按报价补牌一次", async (count) => {
    const handles = startGame([
      { kind: "armPhase", round: 8, turnNumber: 29 },
      { kind: "armFirstTrend", name: "百业兴旺" },
      { kind: "setJinnangPiles", deck: count === 1 ? ["投石"] : [], discard: [] },
    ]);
    const propertyId = plantTrade(handles, "max");
    const { engine, snap } = handles;
    const maxLevel = engine.catalog.get(propertyId)!.maxLevel;

    const hand = snap().players[0].jinnangHandCount;
    const logLenBefore = engine.log.length;
    click(docQ(TESTIDS.treasureTradeItem(SMALL_HU.id))!);
    const fair = docQ(TESTIDS.treasureTradeMode("fair"))!;
    expect(fair.textContent).toContain(count === 1 ? "成交摸 1 张" : "锦囊已空");
    expect(docQ(TESTIDS.treasureTradeMode("premium"))!.textContent).not.toMatch(/摸|锦囊已空/);
    click(fair);
    const quote = docQ(TESTIDS.treasureTrade)!.querySelector("output")!;
    expect(quote.textContent).toContain("已满级");
    expect(quote.textContent).not.toContain("→");

    expect(snap().players[0].jinnangHandCount).toBe(hand);
    click(docQ(TESTIDS.treasureTradeConfirm)!);
    await settle();
    const commands = engine.log
      .slice(logLenBefore)
      .filter((line) => line.category === "cmd")
      .map((line) => JSON.parse(line.detail));
    expect(commands).toEqual([
      { type: "resolveTreasureOwner", action: { type: "fair", treasureId: SMALL_HU.id } },
    ]);
    const result = () => docQ(TESTIDS.worldTrend)?.getAttribute("aria-label");
    expect(result()).not.toContain("魏成交补牌");
    const coin = docQ(TESTIDS.cashFly(0))!;
    const rack = () => docQ(TESTIDS.jinnangRack)!.querySelectorAll("[data-hand-index]");
    const bonus = (seat: number) => docQ(TESTIDS.seatLocate(seat))!.getAttribute("aria-label");
    expect(rack()).toHaveLength(hand);
    expect(bonus(0)).not.toContain("百业兴旺");
    await act(async () => coin.dispatchEvent(new Event("animationend", { bubbles: true })));
    expect(rack()).toHaveLength(hand + count);
    if (count) expect(bonus(0)).toContain("百业兴旺成交补牌 1 张");
    else expect(bonus(0)).not.toContain("百业兴旺");
    expect(bonus(1)).not.toContain("百业兴旺");
    click(docQ(TESTIDS.pileSkills)!);
    expect(result()).toContain(`魏成交补牌 ${count} 张`);
    expect(snap().players[0].jinnangHandCount).toBe(hand + count);
    expect(snap().players[0].properties.find((h) => h.propertyId === propertyId)!.level).toBe(
      maxLevel,
    );
    expect(snap().players[1].treasures.some((t) => t.id === SMALL_HU.id)).toBe(true);
  });
});

describe("破产清算卷轴", () => {
  const assetTab = (label: "城池" | "珍宝") => {
    const tab = [...docQ(T.bankruptcyScroll)!.querySelectorAll('[role="tab"]')].find(
      (element) => element.textContent === label,
    );
    if (tab === undefined) throw new Error(`清算缺少${label}分类`);
    return tab;
  };

  it("点空白让出棋盘，查城后恢复清算预选且全程无命令", async () => {
    const { el, engine, snap, plant } = startGame([
      { kind: "armPhase", activeIndex: 0 },
      { kind: "setCash", seat: 0, cash: 0 },
      { kind: "giveTreasure", seat: 0, treasures: [SMALL_HU] },
    ]);
    const seat = docQ(TESTIDS.seatLocate(1)) as HTMLButtonElement;
    act(() => seat.focus());
    plant({ kind: "armDebt", amount: 1000, creditor: null });
    await settle();
    expect(document.activeElement === seat).toBe(true);
    click(assetTab("珍宝"));

    const commands = engine.log.filter((line) => line.category === "cmd").length;
    const asset = () => docQ(T.bankruptcyAsset("treasure", "hu"))!;
    const assetViewport = () => asset().closest<HTMLElement>('[data-slot="scroll-area-viewport"]');
    const viewport = assetViewport();
    expect(viewport !== null).toBe(true);
    viewport!.scrollTop = 32;
    expect(docQ(TESTIDS.modalBackdrop)).not.toBeNull();
    click(asset());
    click(docQ(TESTIDS.modalBackdrop)!);
    await settle();
    expect(docQ(T.bankruptcyScroll)?.closest("[hidden]") != null).toBe(true);
    expect(document.activeElement === docQ(TESTIDS.modalRestore)).toBe(true);

    click(el.querySelector(TESTIDS.city(0))!);
    await settle();
    expect(docQ(T.tileDetailScroll)).not.toBeNull();
    click(docQ(T.scrollClose)!);
    await settle();
    expect(docQ(T.tileDetailScroll)).toBeNull();
    expect(docQ(T.bankruptcyScroll)?.closest("[hidden]") == null).toBe(true);
    expect(assetViewport()?.scrollTop).toBe(32);
    expect(asset().getAttribute("aria-pressed")).toBe("true");
    click(asset());
    expect(snap().pendingDebt?.amount).toBe(1000);
    expect(engine.log.filter((line) => line.category === "cmd")).toHaveLength(commands);
  });

  it("暂收后按最新库存撤下失效的预选，保留城池，换选一件后按超额清偿", async () => {
    using back = androidBack();
    const propertyId = "prop-hanzhong";
    const [first, second] = TREASURE_DECK.filter(({ name }) => name === "胡饼");
    const edict = TREASURE_DECK.find(({ name }) => name === "带血的诏书")!;
    const { plant, snap, writeEngine, engine } = startGame(
      [
        { kind: "grantProperty", seat: 1, propertyId: "prop-changan", level: 1 },
        { kind: "giveTreasure", seat: 1, treasures: [edict] },
        { kind: "grantProperty", seat: 0, propertyId, level: 2 },
        { kind: "setCash", seat: 0, cash: 1210 },
        { kind: "giveTreasure", seat: 0, treasures: [first, second] },
        { kind: "armVisitor", propertyId: "prop-changan", ownerSeat: 1 },
        { kind: "armPhase", activeIndex: 0, turnPhase: "AwaitingTreasureOwner" },
      ],
      <GameScreen withBroadcast />,
    );
    click(docQ(TESTIDS.pileBroadcast)!);
    const creditorCash = snap().players[1].cash;
    writeEngine((engine) =>
      engine.submitCommand({
        type: "resolveTreasureOwner",
        action: { type: "premium", treasureId: edict.id },
      }),
    );
    const checkDebt = (label: string) => {
      const text = docQ(label)?.textContent;
      for (const value of ["魏", snap().players[1].guohao, edict.name, "2400", "1210", "1190"])
        expect(text).toContain(value);
    };
    checkDebt(T.bankruptcyDebt);
    const progress = () => docQ(T.bankruptcyProgress)!.textContent;
    const confirm = () => docQ(T.bankruptcyConfirm) as HTMLButtonElement;
    click(docQ(T.bankruptcyAsset("property", propertyId))!);
    expect(progress()).toContain("1150 两");
    expect(progress()).toContain("还差 40 两");
    click(assetTab("珍宝"));
    click(docQ(T.bankruptcyIncrease("hubing"))!);
    expect(progress()).toContain("清偿后余 60 两");
    expect(confirm().disabled).toBe(false);
    back.press();
    await settle();
    checkDebt(TESTIDS.treasureTradeWaiting);
    expect(snap().players[1].cash).toBe(creditorCash);
    plant({ kind: "giveTreasure", seat: 0, treasures: [second] });
    click(docQ(TESTIDS.modalRestore)!);
    await settle();
    checkDebt(T.bankruptcyDebt);
    expect(confirm().disabled).toBe(true);
    expect(progress()).toContain("失效");
    expect(progress()).toContain("还差 40 两");
    expect(snap().players[0].cash).toBe(1210);
    click(docQ(T.bankruptcyAsset("treasure", "hubing"))!);
    expect(progress()).not.toContain("失效");
    const submit = confirm();
    using hit = spyOn(document, "elementFromPoint").mockReturnValue(submit);
    point(submit, "pointerdown");
    point(submit, "pointerup");
    const skills = docQ(TESTIDS.pileSkills)!;
    hit.mockReturnValue(skills);
    point(skills, "pointerup");
    point(skills, "click");
    await settle();
    expect(snap().pendingDebt).toBeNull();
    expect(skills.getAttribute("aria-selected")).toBe("false");
    expect(engine.gameEvents.filter(({ kind }) => kind === "treasureTraded")).toHaveLength(1);
    expect(engine.gameEvents.filter(({ kind }) => kind === "bankruptcySettled")).toHaveLength(1);
    expect(snap().players[0]).toMatchObject({ cash: 60, treasures: [{ id: edict.id }] });
    expect(snap().players[1].cash).toBe(creditorCash + 2400);
  });

  it("从认破产确认框最小化整栈，恢复确认；新债务换掉已失效的抉择", async () => {
    const { plant, snap, engine } = startGame([
      { kind: "armPhase", activeIndex: 0 },
      { kind: "setCash", seat: 0, cash: 0 },
      { kind: "giveTreasure", seat: 0, treasures: [] },
      { kind: "armDebt", amount: 100, creditor: null },
    ]);
    await settle();
    const commands = engine.log.filter((line) => line.category === "cmd").length;
    const minimizeConfirmation = () => {
      const minimize = q(docQ(T.confirmDialog)!, TESTIDS.modalMinimize);
      expect(minimize).not.toBeNull();
      click(minimize!);
    };

    click(docQ(T.bankruptcyDeclare)!);
    await settle();
    minimizeConfirmation();
    await settle();
    expect(docQ(T.confirmDialog)?.closest("[hidden]") != null).toBe(true);
    expect(docQ(T.bankruptcyScroll)?.closest("[hidden]") != null).toBe(true);

    click(docQ(TESTIDS.modalRestore)!);
    await settle();
    expect(docQ(T.confirmDialog)?.closest("[hidden]") == null).toBe(true);
    minimizeConfirmation();
    await settle();

    plant({ kind: "armDebt", amount: 300, creditor: 1 });
    await settle();
    expect(docQ(TESTIDS.modalRestore)).toBeNull();
    expect(docQ(T.confirmDialog)).toBeNull();
    expect(docQ(T.bankruptcyDebt)?.textContent).toContain(formatMoney(300));
    expect(snap().players[0].isBankrupt).toBe(false);
    expect(engine.log.filter((line) => line.category === "cmd")).toHaveLength(commands);
  });

  it("有债主时预览城池归无主，二次确认才提交出局", async () => {
    const { snap } = startGame([
      { kind: "armPhase", activeIndex: 0 },
      { kind: "setCash", seat: 0, cash: 0 },
      { kind: "giveTreasure", seat: 0, treasures: [] },
      { kind: "armDebt", amount: 100, creditor: 1 },
    ]);
    await settle();

    expect(snap().players[0].isBankrupt).toBe(false);
    expect((docQ(T.bankruptcyConfirm) as HTMLButtonElement).disabled).toBe(true);
    expect(docQ(T.bankruptcyDeclare)).not.toBeNull();
    click(docQ(T.bankruptcyDeclare)!);
    await settle();
    const preview = docQ(T.confirmDialog)?.textContent;
    expect(preview).toContain("无主");
    expect(preview).toContain(snap().players[1].guohao);
    expect(preview).not.toContain("托管珍宝");
    expect(snap().players[0].isBankrupt).toBe(false);
    click(docQ(T.confirmCancel)!);
    await settle();
    expect(snap().pendingDebt?.amount).toBe(100);

    click(docQ(T.bankruptcyDeclare)!);
    await settle();
    click(docQ(T.confirmOk)!);
    await settle();
    expect(snap().players[0].isBankrupt).toBe(true);
    expect(snap().pendingDebt).toBeNull();
  });

  it("买家不能预选待交割的珍宝，撤回破产后可变卖自有珍宝恰好付清", async () => {
    const propertyId = "prop-hanzhong";
    const held = TREASURE_DECK.find(({ name }) => name === "浊酒")!;
    const { snap, writeEngine } = startGame([
      { kind: "grantProperty", seat: 1, propertyId, level: 1 },
      { kind: "giveTreasure", seat: 1, treasures: [SMALL_HU] },
      { kind: "giveTreasure", seat: 0, treasures: [held] },
      { kind: "setCash", seat: 0, cash: 100 },
      { kind: "armVisitor", propertyId, ownerSeat: 1 },
      { kind: "armPhase", activeIndex: 0, turnPhase: "AwaitingTreasureOwner" },
    ]);
    const sellerCash = snap().players[1].cash;
    writeEngine((engine) =>
      engine.submitCommand({
        type: "resolveTreasureOwner",
        action: { type: "fair", treasureId: SMALL_HU.id },
      }),
    );
    click(assetTab("珍宝"));
    expect(docQ(T.bankruptcyAsset("treasure", "hu"))).toBeNull();
    click(docQ(T.bankruptcyAsset("treasure", "zhuojiu"))!);
    click(docQ(T.bankruptcyDeclare)!);
    await settle();
    expect(docQ(T.confirmDialog)?.textContent).toContain("托管珍宝回到牌堆");
    click(docQ(T.confirmCancel)!);
    await settle();
    expect(snap().players[1].cash).toBe(sellerCash);
    expect(snap().players[0].treasures.map(({ id }) => id)).toEqual([held.id]);
    click(docQ(T.bankruptcyConfirm)!);
    await settle();
    expect(snap().players[0].cash).toBe(0);
    expect(snap().players[0].treasures.map(({ id }) => id)).toEqual([SMALL_HU.id]);
    expect(snap().players[1].cash).toBe(sellerCash + 200);
  });

  it("安卓返回逐次撤销破产确认、暂收清算和恢复原债务", async () => {
    using back = androidBack();
    const { snap } = startGame([
      { kind: "armPhase", activeIndex: 0 },
      { kind: "setCash", seat: 0, cash: 0 },
      { kind: "armDebt", amount: 100, creditor: null },
    ]);
    await settle();
    click(docQ(T.bankruptcyDeclare)!);
    await settle();
    back.press();
    await settle();
    expect(docQ(T.confirmDialog)).toBeNull();
    expect(docQ(T.bankruptcyScroll)?.closest("[hidden]") == null).toBe(true);

    back.press();
    await settle();
    expect(docQ(T.bankruptcyScroll)?.closest("[hidden]") != null).toBe(true);
    expect(docQ(TESTIDS.modalRestore)).not.toBeNull();
    back.press();
    expect(docQ(TESTIDS.modalRestore) === null).toBe(true);
    expect(docQ(T.confirmDialog) === null).toBe(true);
    expect(docQ(T.bankruptcyScroll)?.closest("[hidden]") === null).toBe(true);
    expect(snap().pendingDebt?.amount).toBe(100);
  });

  it("清算到达即接管旧行军，跨分类保留草选，按原顺序一次清偿并查阅实际收付", async () => {
    using back = androidBack();
    const { el, plant, snap, engine } = mountScrolls(seedEngine(), <GameScreen withBroadcast />);
    const propertyId = "prop-hanzhong";
    const [firstWine, secondWine] = TREASURE_DECK.filter(({ name }) => name === "浊酒");
    const [firstHu, secondHu] = TREASURE_DECK.filter(({ name }) => name === "小斛");
    const treasures = [firstWine, secondWine, firstHu, secondHu];
    plant({ kind: "grantProperty", seat: 0, propertyId, level: 1 });
    plant({ kind: "giveTreasure", seat: 0, treasures });
    plant({ kind: "setCash", seat: 0, cash: 100 });
    plant({ kind: "armPhase", activeIndex: 0 });
    const { id, position } = engine.activePlayer;
    act(() => beginMarch(id, [], { tileIndex: position, offset: { x: 0, y: 0 } }));
    plant({ kind: "armDebt", amount: 1450, creditor: null });
    const commandCount = engine.log.filter((line) => line.category === "cmd").length;
    const cityCard = () => docQ(T.bankruptcyAsset("property", propertyId))!;
    expect(cityCard()).not.toBeNull();
    expect(useFxStore.getState().marching.has(id)).toBe(false);
    click(assetTab("珍宝"));
    const wineQuantity = () => docQ(T.bankruptcyQuantity("zhuojiu"))!;
    const viewportSelector = '[data-slot="scroll-area-viewport"]';
    const viewport = wineQuantity().closest<HTMLElement>(viewportSelector);
    expect(viewport !== null).toBe(true);
    expect(docQ(T.bankruptcyDebt)!.closest(viewportSelector) === null).toBe(true);
    expect(assetTab("珍宝").closest(viewportSelector) === null).toBe(true);
    expect(docQ(T.bankruptcyConfirm)!.closest(viewportSelector) === null).toBe(true);
    click(docQ(T.bankruptcyIncrease("zhuojiu"))!);
    expect(wineQuantity().textContent).toBe("1");
    click(docQ(T.bankruptcyDecrease("zhuojiu"))!);
    expect(wineQuantity().textContent).toBe("0");
    click(docQ(T.bankruptcyIncrease("hu"))!);
    click(docQ(T.bankruptcyIncrease("zhuojiu"))!);
    click(docQ(T.bankruptcyIncrease("hu"))!);
    click(docQ(T.bankruptcyDecrease("hu"))!);
    expect((docQ(T.bankruptcyConfirm) as HTMLButtonElement).disabled).toBe(true);
    viewport!.scrollTop = 32;
    click(assetTab("城池"));
    expect(cityCard().closest<HTMLElement>(viewportSelector)?.scrollTop).toBe(0);
    click(cityCard());
    const levels = q(
      docQ(T.bankruptcyScroll)!,
      T.cityLevels(engine.tileIndexOfProperty(propertyId)),
    );
    expect(levels !== null).toBe(true);
    click(levels!);
    expect(docQ(T.cityLevelsDialog)?.textContent).toContain("汉中");
    back.press();
    expect(docQ(T.cityLevelsDialog)).toBeNull();
    expect(cityCard().getAttribute("aria-pressed")).toBe("true");
    click(assetTab("珍宝"));
    expect((docQ(T.bankruptcyIncrease("zhuojiu")) as HTMLButtonElement).disabled).toBe(true);
    expect(docQ(T.bankruptcyQuantity("hu"))!.textContent).toBe("1");
    expect(wineQuantity().textContent).toBe("1");
    click(assetTab("城池"));
    expect(cityCard().getAttribute("aria-pressed")).toBe("true");
    expect(useGameStore.getState().seatView?.bankruptcy?.selected).toEqual([
      { kind: "treasure", id: firstHu.id },
      { kind: "treasure", id: firstWine.id },
      { kind: "property", id: propertyId },
    ]);
    expect(engine.log.filter((line) => line.category === "cmd")).toHaveLength(commandCount);
    expect(snap().players[0].cash).toBe(100);
    expect(snap().players[0].treasures).toHaveLength(treasures.length);

    click(docQ(T.bankruptcyConfirm)!);
    await settle();
    const submitted = engine.log.filter((line) => line.category === "cmd").slice(commandCount);
    expect(submitted.map((line) => JSON.parse(line.detail))).toEqual([
      {
        type: "confirmBankruptcySettle",
        assets: [
          { kind: "treasure", id: firstHu.id },
          { kind: "treasure", id: firstWine.id },
          { kind: "property", id: propertyId },
        ],
      },
    ]);
    expect(snap().pendingDebt).toBeNull();
    expect(snap().players[0].cash).toBe(100);
    expect(snap().players[0].properties.some((holding) => holding.propertyId === propertyId)).toBe(
      false,
    );
    expect(snap().players[0].treasures.map(({ id }) => id)).toEqual([secondWine.id, secondHu.id]);

    click(q(el, TESTIDS.pileBroadcast)!);
    const clearance = broadcastTrigger(el, "清偿完成");
    click(clearance);
    const detail = document.getElementById(clearance.getAttribute("aria-controls")!);
    expect(detail?.textContent).toContain("清偿 1450 两");
    expect(detail?.textContent).toContain("变卖所得 1450 两");
    expect(detail?.textContent).toContain("清偿后余银 100 两");
  });
});

it("玩家详情保留仍持有的珍宝选择，失去最后一件后重获也不跳回", async () => {
  using back = androidBack();
  const [firstWine, secondWine] = TREASURE_DECK.filter(({ name }) => name === "浊酒");
  const { el, plant, snap } = startGame([
    { kind: "giveTreasure", seat: 0, treasures: [SMALL_HU, firstWine, secondWine] },
  ]);
  click(q(el, TESTIDS.topbarOverview)!);
  await settle();
  const overview = docQ(TESTIDS.warlordsOverview)!;
  click(overview.querySelector(`[aria-label="查看${snap().players[0].guohao}的详情"]`)!);
  click(docQ(TESTIDS.warlordTab("treasure"))!);
  const selected = () =>
    q(overview, TESTIDS.seatGemModal)
      ?.querySelector('button[aria-pressed="true"]')
      ?.getAttribute("aria-label");
  expect(selected()).toBe("查看浊酒，2 件");

  plant({ kind: "giveTreasure", seat: 0, treasures: [SMALL_HU, secondWine] });
  expect(selected()).toBe("查看浊酒，1 件");
  plant({ kind: "giveTreasure", seat: 0, treasures: [SMALL_HU] });
  expect(selected()).toBe("查看小斛，1 件");
  expect(overview.querySelector('[role="status"]') !== null).toBe(true);
  plant({ kind: "giveTreasure", seat: 0, treasures: [SMALL_HU, firstWine] });
  back.press();
  click(overview.querySelector(`[aria-label="查看${snap().players[0].guohao}的详情"]`)!);
  expect(selected()).toBe("查看小斛，1 件");
  plant({ kind: "giveTreasure", seat: 0, treasures: [] });
  expect(selected()).toBeUndefined();
  plant({ kind: "giveTreasure", seat: 0, treasures: [SMALL_HU, firstWine] });
  expect(selected()).toBe("查看浊酒，1 件");
});

it("设置上的战报最小化后，可逐层关闭诸侯分项和名录并恢复战报滚动", async () => {
  using back = androidBack();
  const { el, engine, plant, snap } = startGame();
  const capital = engine.board.at(snap().players[0].capitalIndex);
  plant({ kind: "grantProperty", seat: 0, propertyId: capital.propertyId, level: 2 });
  click(q(el, TESTIDS.settingsButton)!);
  await settle();
  const settings = docQ(TESTIDS.settingsDialog)!;
  const settingsOptions = settings.querySelector<HTMLElement>("[data-peek-scroll]")!;
  settingsOptions.scrollTop = 24;
  click(q(settings, TESTIDS.settingsWarReport)!);
  await settle();

  expect(docQ(TESTIDS.settingsDialog) === settings).toBe(true);
  const report = () => docQ(TESTIDS.logDrawer)!;
  const list = () => report().querySelector("ul")!;
  list().scrollTop = 72;
  click(
    docQ(TESTIDS.logDrawer)!
      .closest("[data-base-ui-portal]")!
      .querySelector('[data-slot="dialog-overlay"]')!,
  );
  await settle();
  expect(report().closest("[hidden]")).not.toBeNull();
  expect(settings.closest("[hidden]")).not.toBeNull();

  click(q(el, TESTIDS.topbarOverview)!);
  await settle();
  const overview = docQ(TESTIDS.warlordsOverview)!;
  const seat = snap().players[0];
  click(overview.querySelector(`[aria-label="查看${seat.guohao}的详情"]`)!);
  click(docQ(TESTIDS.warlordTab("city"))!);
  click(q(overview, TESTIDS.cityLedgerRow(capital.propertyId))!);
  await settle();
  const supply = Array.from(docQ(T.tileDetailScroll)!.querySelectorAll("dt")).find(
    (label) => label.textContent === "都城补给",
  );
  expect(supply?.nextElementSibling?.textContent).toBe(formatMoney(1_200));
  click(q(docQ(T.tileDetailScroll)!, T.cityLevels(capital.index))!);
  expect(docQ(T.cityLevelsDialog)?.textContent).toContain(capital.name);
  back.press();
  expect(docQ(T.cityLevelsDialog)).toBeNull();
  expect(docQ(T.tileDetailScroll)).not.toBeNull();
  click(docQ(T.scrollClose)!);
  await finishExit(() => docQ(T.tileDetailScroll), "关闭单城资料");
  click(q(overview, TESTIDS.modalClose)!);
  await settle();
  expect(docQ(TESTIDS.cityLedger)).toBeNull();
  expect(docQ(TESTIDS.warlordsOverview) === overview).toBe(true);

  click(q(overview, TESTIDS.modalClose)!);
  await finishExit(() => docQ(TESTIDS.warlordsOverview), "关闭名录回棋盘");
  click(docQ(TESTIDS.modalRestore)!);
  await settle();
  expect(report().closest("[hidden]")).toBeNull();
  expect(list().scrollTop).toBe(72);
  const returnToSettings = Array.from(report().querySelectorAll("button")).find(
    (button) => button.textContent === "返回设置",
  );
  expect(returnToSettings).toBeDefined();
  click(returnToSettings!);
  await settle();
  expect(docQ(TESTIDS.logDrawer)).toBeNull();
  expect(docQ(TESTIDS.settingsDialog) === settings).toBe(true);
  expect(settingsOptions.scrollTop).toBe(24);
});

it("菜单查单席和城池后逐层返回，保留原设置位置与未读战报", async () => {
  using back = androidBack();
  const { el, snap } = startGame();
  const seat = snap().players[1];
  const city = seat.properties[0].propertyId;
  click(q(el, TESTIDS.settingsButton)!);
  await settle();
  const settings = docQ(TESTIDS.settingsDialog)!;
  const options = settings.querySelector<HTMLElement>("[data-peek-scroll]")!;
  options.scrollTop = 45;
  expect(docQ(TESTIDS.settingsOverview) !== null).toBe(true);
  click(docQ(TESTIDS.settingsOverview)!);
  await settle();
  const overview = docQ(TESTIDS.warlordsOverview)!;
  click(overview.querySelector(`[aria-label="查看${seat.guohao}的详情"]`)!);
  click(docQ(TESTIDS.warlordTab("city"))!);
  click(q(overview, TESTIDS.cityLedgerRow(city))!);
  await settle();
  expect(docQ(T.tileDetailScroll) !== null).toBe(true);
  back.press();
  expect(docQ(T.tileDetailScroll) === null).toBe(true);
  expect(docQ(TESTIDS.cityLedger) !== null).toBe(true);
  back.press();
  expect(docQ(TESTIDS.cityLedger) === null).toBe(true);
  expect(docQ(TESTIDS.warlordsOverview) === overview).toBe(true);
  back.press();
  await settle();
  expect(docQ(TESTIDS.warlordsOverview) === null).toBe(true);
  expect(docQ(TESTIDS.settingsDialog) === settings).toBe(true);
  expect(options.scrollTop).toBe(45);
  expect(q(el, TESTIDS.settingsUnreadDot) !== null).toBe(true);
});

it("菜单只公开牌库余量和实际弃牌，单张返回后仍在原牌位，洗回撤下详情", async () => {
  using back = androidBack();
  const { el, plant, writeEngine } = startGame([
    { kind: "setJinnangPiles", deck: ["识破诡计", "随机应变"], discard: [] },
    { kind: "giveJinnang", seat: 1, cards: ["军情密探"] },
    { kind: "giveJinnang", seat: 0, cards: ["急行令", "火烧连营", "急行令"] },
    { kind: "armPhase", activeIndex: 0, turnPhase: "AwaitingJinnang" },
  ]);
  click(q(el, TESTIDS.settingsButton)!);
  await settle();
  expect(docQ(TESTIDS.settingsJinnangPiles) !== null).toBe(true);
  click(docQ(TESTIDS.settingsJinnangPiles)!);
  await settle();
  const piles = docQ(TESTIDS.jinnangPiles)!;
  expect(piles.textContent).toContain("牌库余 2 张");
  expect(piles.textContent).not.toMatch(/识破诡计|随机应变|军情密探|急行令/);
  expect(q(piles, TESTIDS.discardCard(0))).toBeNull();

  writeEngine((game) => {
    game.submitCommand({ type: "useJinnang", cardId: "急行令", handIndex: 0 });
    game.submitCommand({ type: "useJinnang", cardId: "急行令", handIndex: 1 });
  });
  expect(q(piles, TESTIDS.discardCard(0))?.textContent).toContain("急行令");
  const second = q(piles, TESTIDS.discardCard(1)) as HTMLButtonElement;
  const viewport = piles.querySelector<HTMLElement>('[data-slot="scroll-area-viewport"]')!;
  viewport.scrollTop = 48;
  second.focus();
  click(second);
  await settle();
  const detail = docQ(TESTIDS.jinnangDetail)!;
  expect(detail.textContent).toContain("急行令");
  click(q(detail, TESTIDS.modalMinimize)!);
  await settle();
  click(docQ(TESTIDS.modalRestore)!);
  await settle();
  expect(docQ(TESTIDS.jinnangDetail) === detail).toBe(true);
  expectActiveDialog(detail);
  back.press();
  await settle();
  expectActiveDialog(piles);
  expect(document.activeElement === second).toBe(true);
  expect(viewport.scrollTop).toBe(48);
  click(second);
  await settle();
  plant({ kind: "setJinnangPiles", deck: ["急行令"], discard: [] });
  expect(docQ(TESTIDS.jinnangDetail) === null).toBe(true);
  expect(piles.querySelector('[role="status"]') !== null).toBe(true);
  expect(piles.textContent).not.toContain("急行令");
  back.press();
  expect(docQ(TESTIDS.jinnangPiles) === null).toBe(true);
  expect(docQ(TESTIDS.settingsDialog) !== null).toBe(true);
});

it("从手册返回与关闭对局诊断都回到同一个设置弹层", async () => {
  using back = androidBack();
  const { el } = startGame();
  click(q(el, TESTIDS.settingsButton)!);
  await settle();
  const settings = docQ(TESTIDS.settingsDialog)!;
  click(q(settings, TESTIDS.settingsManual)!);
  await settle();
  expect(docQ(MANUAL_TID.modal)).not.toBeNull();
  back.press();
  await settle();
  expect(docQ(MANUAL_TID.modal)).toBeNull();
  expect(docQ(TESTIDS.settingsDialog)).toBe(settings);
  click(q(settings, TESTIDS.settingsDiagnostic)!);
  await settle();

  expect(docQ(TESTIDS.settingsDialog) === settings).toBe(true);
  click(docQ(GAME_DIAG_TID.dialog)!.querySelector('button[aria-label="关闭"]')!);
  await settle();
  expect(docQ(GAME_DIAG_TID.dialog)).toBeNull();
  expect(docQ(TESTIDS.settingsDialog) === settings).toBe(true);
});

it("从玩家详情的城池等级表应答不出，回到原题名和原行，系统返回只退出等级表", async () => {
  using back = androidBack();
  const { el, engine, writeEngine } = startGame([
    { kind: "armPhase", activeIndex: 1, turnPhase: "AwaitingJinnang" },
    { kind: "giveJinnang", seat: 1, cards: ["横征暴敛"] },
    { kind: "giveJinnang", seat: 0, cards: ["识破诡计"] },
  ]);
  const seat = engine.players[0];
  const capital = engine.board.at(seat.capitalIndex);
  click(q(el, TESTIDS.topbarOverview)!);
  await settle();
  click(docQ(TESTIDS.warlordsOverview)!.querySelector(`[aria-label="查看${seat.guohao}的详情"]`)!);
  click(docQ(TESTIDS.warlordTab("city"))!);
  click(docQ(TESTIDS.cityLedgerRow(capital.propertyId))!);
  click(docQ(T.cityLevels(capital.index))!);
  await settle();
  const detail = docQ(T.cityLevelsDialog)!;
  const title = detail.querySelector<HTMLElement>('[data-slot="dialog-title"]')!;
  const body = detail.querySelector<HTMLElement>('[data-slot="scroll-area-viewport"]')!;
  body.scrollTop = 63;
  title.focus();
  writeEngine((game) =>
    game.submitCommand({ type: "useJinnang", cardId: "横征暴敛", handIndex: 0 }),
  );
  expect(document.activeElement === title).toBe(true);
  click(q(detail, TESTIDS.reactionEntry)!);
  click(docQ(TESTIDS.reactionDecline)!);
  await settle();
  expect(docQ(TESTIDS.reactionEntry)).toBeNull();
  expect(document.activeElement === title).toBe(true);
  expect(body.scrollTop).toBe(63);
  back.press();
  expect(docQ(T.cityLevelsDialog)).toBeNull();
  expect(docQ(T.tileDetailScroll)).not.toBeNull();
});

it("从滚动战报进入拦检，系统返回保留计时，拦停后先完成本席珍宝报价再回战报", async () => {
  const userAgent = Object.getOwnPropertyDescriptor(navigator, "userAgent");
  Object.defineProperty(navigator, "userAgent", { configurable: true, value: "Android" });
  using _isTauri = spyOn(tauriCore, "isTauri").mockReturnValue(true);
  using register = spyOn(tauriApp, "onBackButtonPress").mockResolvedValue({
    unregister: async () => {},
  } as Awaited<ReturnType<typeof tauriApp.onBackButtonPress>>);
  try {
    const { el, engine, writeEngine, snap } = startGame([
      { kind: "armPhase", activeIndex: 1, turnPhase: "Roll" },
      { kind: "giveJinnang", seat: 0, cards: ["半路杀出"] },
      { kind: "giveTreasureFromDeck", seat: 0, count: 1 },
      { kind: "setCash", seat: 1, cash: 5000 },
    ]);
    const owned = new Set(
      engine.players.flatMap((player) => player.properties.map(({ propertyId }) => propertyId)),
    );
    const city = engine.board.tiles.find(
      ({ propertyId }) => propertyId !== null && !owned.has(propertyId),
    )!;
    const start = (city.index + engine.board.tiles.length - 1) % engine.board.tiles.length;
    writeEngine((game) => {
      applyPlant(game, { kind: "grantProperty", seat: 0, propertyId: city.propertyId!, level: 1 });
      applyPlant(game, { kind: "placePlayer", seat: 1, position: start });
      applyPlant(game, { kind: "pinDice", channel: "march", values: [2] });
      applyPlant(game, { kind: "pinDice", channel: "duel", values: [5, 3] });
    });

    click(q(el, TESTIDS.settingsButton)!);
    await settle();
    click(docQ(TESTIDS.settingsWarReport)!);
    await settle();
    const report = docQ(TESTIDS.logDrawer)!;
    const list = report.querySelector("ul")!;
    list.scrollTop = 72;
    writeEngine((game) => game.rollAndMove());
    expect(snap().turnPhase).toBe("AwaitingReaction");

    const entry = () => docQ(TESTIDS.reactionEntry);
    expect(entry()?.closest('[role="dialog"]')?.contains(list)).toBe(true);
    expect(entry()?.closest('[aria-hidden="true"]') === null).toBe(true);
    expect(docQ(TESTIDS.reactionBanner) === null).toBe(true);
    const deadline = useGameStore.getState().reactionDeadlineAt;
    const reportFocus = q(report, TESTIDS.modalClose) as HTMLButtonElement;
    reportFocus.focus();
    expect(document.activeElement === reportFocus).toBe(true);
    // 读屏先聚焦题头入口，再激活。入口本身随应答撤下。
    (entry() as HTMLButtonElement).focus();
    click(entry()!);
    expect(report.closest("[hidden]") !== null).toBe(true);
    // 系统返回直接暂收，再展开时仍可在本城出牌。
    expect(docQ(TESTIDS.reactionText)!.textContent).toContain(city.name);
    expect(docQ(TESTIDS.reactionConfirm)!.hasAttribute("disabled")).toBe(false);
    (docQ(TESTIDS.reactionDecline) as HTMLButtonElement).focus();
    const pressBack = () => act(() => register.mock.calls.at(-1)![0]({ canGoBack: false }));
    pressBack();
    expect(report.closest("[hidden]") === null).toBe(true);
    await settle();
    expect(document.activeElement === reportFocus).toBe(true);
    expect(list.scrollTop).toBe(72);
    expect(useGameStore.getState().reactionDeadlineAt).toBe(deadline);
    click(entry()!);
    expect(docQ(TESTIDS.reactionText)!.textContent).toContain(city.name);
    expect(docQ(TESTIDS.reactionConfirm)!.hasAttribute("disabled")).toBe(false);
    click(docQ(TESTIDS.reactionConfirm)!);
    await settle();

    expect(snap().players[1].position).toBe(city.index);
    expect(snap().turnPhase).toBe("AwaitingTreasureOwner");
    expect(snap().decisionOwner).toBe(0);
    expect(entry() === null).toBe(true);
    expect(report.closest("[hidden]") !== null).toBe(true);
    const [treasure] = snap().players[0].treasures;
    const item = docQ(TESTIDS.treasureTradeItem(treasure.id))!;
    const confirm = docQ(TESTIDS.treasureTradeConfirm)!;
    expect(item.getAttribute("aria-pressed")).toBe("true");
    expect(confirm.hasAttribute("disabled")).toBe(true);
    expect(docQ(TESTIDS.treasureTradeMode("fair"))?.closest("[hidden]") === null).toBe(true);
    pressBack();
    expect(docQ(TESTIDS.treasureTradeMode("fair"))?.closest("[hidden]") !== null).toBe(true);
    click(docQ(TESTIDS.modalRestore)!);
    expect(docQ(TESTIDS.treasureTradeMode("fair"))?.closest("[hidden]") === null).toBe(true);
    expect(item.getAttribute("aria-pressed")).toBe("true");
    click(docQ(TESTIDS.treasureTradeMode("fair"))!);
    expect(confirm.hasAttribute("disabled")).toBe(false);
    pressBack();
    expect(useGameStore.getState().seatView?.treasure?.mode).toBeNull();
    expect(item.getAttribute("aria-pressed")).toBe("false");
    expect(confirm.hasAttribute("disabled")).toBe(true);
    expect(docQ(TESTIDS.modalRestore) === null).toBe(true);
    pressBack();
    click(docQ(TESTIDS.modalRestore)!);
    expect(item.getAttribute("aria-pressed")).toBe("false");
    click(docQ(TESTIDS.treasureTradeMode("fair"))!);
    click(item);
    click(confirm);
    await settle();
    expect(snap().turnPhase).not.toBe("AwaitingTreasureOwner");
    expect(snap().players[1].treasures.some(({ id }) => id === treasure.id)).toBe(true);
    expect(docQ(TESTIDS.logDrawer) === report).toBe(true);
    expect(report.closest("[hidden]") === null).toBe(true);
    expect(list.scrollTop).toBe(72);
    expect(document.activeElement === reportFocus).toBe(true);
  } finally {
    if (userAgent === undefined) Reflect.deleteProperty(navigator, "userAgent");
    else Object.defineProperty(navigator, "userAgent", userAgent);
  }
});

it("从最小化的战报查图时收到本席抉择，优先打开抉择，完成后仍可恢复战报", async () => {
  const game = startGame([{ kind: "armPhase", activeIndex: 1 }]);
  click(q(game.el, TESTIDS.settingsButton)!);
  await settle();
  click(docQ(TESTIDS.settingsWarReport)!);
  await settle();
  click(
    docQ(TESTIDS.logDrawer)!
      .closest("[data-base-ui-portal]")!
      .querySelector('[data-slot="dialog-overlay"]')!,
  );
  await settle();

  const commands = () => game.engine.log.filter((line) => line.category === "cmd").length;
  const before = commands();
  plantTrade(game);
  await settle();
  expect(game.snap().turnPhase).toBe("AwaitingTreasureOwner");
  expect(docQ(TESTIDS.modalRestore) === null).toBe(true);
  expect(docQ(TESTIDS.treasureTrade)?.hasAttribute("hidden")).toBe(false);
  expect(commands()).toBe(before);

  click(docQ(TESTIDS.treasureTradeSkip)!);
  expect(docQ(TESTIDS.modalRestore) !== null).toBe(true);
  click(docQ(TESTIDS.modalRestore)!);
  await settle();
  expect(docQ(TESTIDS.logDrawer)?.closest("[hidden]") === null).toBe(true);
});

it("看局面时换到下一座位，原锦囊页和牌面详情仍可接续", async () => {
  const { el, plant, snap } = startGame([
    { kind: "armPhase", activeIndex: 1, turnPhase: "Roll" },
    { kind: "giveJinnang", seat: 0, cards: ["军情密探"] },
    { kind: "giveJinnang", seat: 2, cards: ["火烧连营"] },
  ]);
  click(q(el, TESTIDS.jinnangToggle)!);
  click(q(el, TESTIDS.jinnangCard("军情密探"))!);
  await settle();
  const detail = docQ(TESTIDS.jinnangDetail)!;
  click(q(detail, TESTIDS.modalMinimize)!);
  await settle();

  plant({ kind: "armPhase", activeIndex: 2, turnPhase: "AwaitingJinnang" });
  await settle();
  const summary = el.querySelector('[aria-label="查图摘要"]');
  expect(summary?.textContent).toContain(snap().players[2].guohao);
  expect(summary?.textContent).not.toContain("火烧连营");
  expect(q(el, TESTIDS.jinnangToggle)?.getAttribute("aria-selected")).toBe("true");
  expect(docQ(TESTIDS.modalRestore) !== null).toBe(true);

  click(docQ(TESTIDS.modalRestore)!);
  await settle();
  expect(docQ(TESTIDS.jinnangDetail) === detail).toBe(true);
  expect(detail.closest("[hidden]") === null).toBe(true);
});
