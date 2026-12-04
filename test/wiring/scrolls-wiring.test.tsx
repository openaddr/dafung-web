import type { PlayerCommand } from "@dafung/core/protocol/wire";
import type { SeatDecision } from "@dafung/core/protocol/wire";
import { seatEventBatch, seatSummary } from "./seat-summary";
// 关键接线:真实组件与控制器验证命令/状态或私密信息通路,不验证几何和演出。
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, spyOn } from "bun:test";
import * as tauriApp from "@tauri-apps/api/app";
import * as tauriCore from "@tauri-apps/api/core";
// bun 测试进程无 Vite define:GameScreen 全图经 SettingsDialog 触达 version.ts,其
// 模块求值读构建期注入的 __APP_VERSION__——按生产同一值源(package.json CalVer)先行
// 注入,晚绑 import 前生效(模板同款,#1297 波评审备案:留置不还原,无害)。
import { useFxStore } from "@app/fx/fxStore";
import { setSnapPin } from "@app/fx/catchup";
import type { WorkerClock } from "@app/net/worker-clock";
import { setAudio } from "@app/fx/audio";
import { E2E_DEBUG_BRIDGE_KEY, FX } from "@app/fx/timings";
import { SCROLL_TESTIDS as T } from "@app/screens/game/scroll/testids";
import { TESTIDS } from "@app/screens/game/testids";
import { GAME_DIAG_TID } from "@app/screens/shared/testids";
import { useGameStore, type GameSnapshot } from "@app/store/gameStore";
import { useNetStore } from "@app/store/netStore";
import { GameEngine, type SeatConfig } from "@dafung/core/engine/authority";
import type { MapData } from "@dafung/core/engine/board-loader";
import { loadMap } from "@dafung/core/engine/board-loader";
import { createDice } from "@dafung/core/engine/dice";
import { formatMoney } from "@dafung/core/engine/money";
import type { RecruitmentInteractionView } from "@dafung/core/protocol/seat-interaction";
import {
  bankruptcyDecisionOf,
  isBankruptcyDecisionCommand,
} from "@dafung/core/room/bankruptcy-decisions";
import { applyPlant, pinDice, placePlayer, type PlantOp } from "@dafung/core/engine/planter";
import { AUTO_ROLL_DELAY_MS, BOT_STEP_MS } from "@dafung/core/engine/timings";
import { guidePriceOf, makeSkillBook } from "@dafung/core/engine/treasures";
import type { DecisionOptions } from "@dafung/core/protocol/wire";
import { recruitmentDecisionOf } from "@dafung/core/room/recruitment-decisions";
import { reactionChoicesForSeat } from "@dafung/core/room/reaction-decisions";
import { skillBookOptionsOf } from "@dafung/core/room/roster-decisions";
import { treasureDecisionOf } from "@dafung/core/room/treasure-decisions";
import { IDBFactory } from "fake-indexeddb";
import type { Window as HappyDomWindow } from "happy-dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import pkg from "../../package.json";
import rawGuanzhongData from "../../packages/core/maps/guanzhong.json";
import rawZhongyuanData from "../../packages/core/maps/zhongyuan.json";
import { installControlledClock } from "./controlled-clock";
import { ensureHappyDom, releaseHappyDom } from "./happy-dom-register";
import { recordAudio } from "./record-audio";
(globalThis as Record<string, unknown>).__APP_VERSION__ = pkg.version;

/** 晚绑模块型(late binding,红线见头注第 0 步;type-of-import 类型面静态引用,
 *  求值面零触碰,不破晚绑)。 */
type GameScreenModule = typeof import("@app/screens/game/GameScreen");
type RegistryModule = typeof import("@app/controllers/registry");
type GameControllerClass = import("@app/controllers/controller").GameController;
let GameScreen: GameScreenModule["GameScreen"];
let setController: RegistryModule["setController"];
let LocalController: typeof import("@app/controllers/local").LocalController;
let originalIndexedDb: PropertyDescriptor | undefined;

/** 接线控制器面(GameController 生产基类的最小子型 + resync 测试口;构造见 beforeAll)。 */
type WiringController = GameControllerClass & { resync(): void; receiveEvents(): void };
let newWiringController: (e: GameEngine) => WiringController;

const guanzhongData = rawGuanzhongData as MapData; // JSON 导入 tier 丢字面量,cast 同 map-storage-wiring #1316 形
const MAP = loadMap(guanzhongData);
const SEED = 1486; // 模板既定锚(e2e 卷轴族谱内种子)

/** 座位表:与模板同(solo 口径 seat 0 = 自机)。 */
const SEATS: SeatConfig[] = [
  { name: "座 1", isBot: false, guohao: "魏" },
  { name: "座 2", isBot: true },
  { name: "座 3", isBot: true },
  { name: "座 4", isBot: true },
];

/** 公共命令链开局，非法态当场抛错。 */
function seedEngine(): GameEngine {
  const e = new GameEngine(MAP.board, MAP.catalog, createDice(SEED), {
    seats: SEATS,
    targetNetWorth: MAP.targetNetWorth,
    startingCash: MAP.startingCash,
    startingTreasures: MAP.startingTreasures,
    seed: SEED,
    mapId: "guanzhong",
  });
  e.beginCapitalSelection();
  while (e.phase === "Setup") {
    if (!e.aiSetupStep()) {
      const r = e.pickCapital(e.currentSetupPlayerIndex, Math.min(...e.offeredCapitals));
      if (!r.ok) throw new Error(`种局:选都被拒(${r.reason ?? "未知"})`);
    }
  }
  if (e.phase !== "Playing") throw new Error(`种局:选都链后非 Playing(phase=${e.phase})`);
  return e;
}

let container: HTMLElement | null = null;
let root: Root | null = null;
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

/** act() 内挂 GameScreen;卸载统一走 afterEach。 */
function mount(preparing?: boolean): HTMLElement {
  container = document.createElement("div");
  document.body.appendChild(container);
  act(() => {
    root = createRoot(container!);
    root.render(<GameScreen preparing={preparing} />);
  });
  return container;
}

/** 种局→种植→注册控制器→基类 sync 灌 store→挂屏(每例开头同款一条龙)。
 *  ops = 初始布场指令(PlantOp 单源逐条落种,判词见头注「种植单源形」);
 *  writeEngine = 进程内引擎公共方法直呼缝 + 重灌 store(e2e callEngine #1302 同语义)。 */
function startGame(ops: PlantOp[] = []): {
  el: HTMLElement;
  engine: GameEngine;
  plant: (op: PlantOp) => void;
  writeEngine: (write: (e: GameEngine) => void) => void;
  snap: () => GameSnapshot;
} {
  const e = seedEngine();
  for (const op of ops) applyPlant(e, op);
  const c = newWiringController(e);
  setController(c, guanzhongData); // 生产同款:连地图一起注册(卷轴层挂载门卫)
  act(() => {
    c.resync();
  });
  const el = mount();
  return {
    el,
    engine: e,
    plant: (op) => {
      applyPlant(e, op);
      act(() => {
        c.resync();
      });
    },
    writeEngine: (write) => {
      write(e);
      act(() => {
        c.resync();
      });
    },
    snap: () => useGameStore.getState().snapshot!,
  };
}

function q(scope: ParentNode, id: string): Element | null {
  return scope.querySelector(`[data-testid="${id}"]`);
}

function patchSeatView(patch: {
  snapshot?: GameSnapshot;
  interactive?: boolean;
  decisionOptions?: DecisionOptions;
  recruitment?: RecruitmentInteractionView;
}): void {
  act(() => {
    const seatView = { ...useGameStore.getState().seatView!, ...patch };
    useGameStore.setState({
      seatView,
      snapshot: seatView.snapshot,
      interactive: seatView.interactive,
    });
  });
}

/** 真点击(React 合成事件走冒泡;act 内派发,模板同款)。 */
function click(el: Element): void {
  act(() => {
    el.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

/** 宏任务让步与业务延时分开:本拍只排零延时任务,不跨越退场/钤印节拍。 */
const settle = () => clock.settle();

/** 明确走完退场协议后断卸载,不轮询真实业务时钟。布尔断言避免失败时序列化
 *  happy-dom 节点的循环引用;时间取生产单源,不缩短玩家节拍。 */
async function finishExit(query: () => Element | null, label: string): Promise<void> {
  await clock.advance(0);
  expect(query() === null, label).toBe(true);
}

/** 弹层/卷轴查询口:选宝弹层/技能全览经 Portal 在 body;卷轴族在 GameScreen 卷轴层
 *  内——一律 document 级查询,不受挂载点漂移影响。 */
const docQ = (id: string): Element | null => q(document, id);

/** 交涉现场种植(react-scrolls plantTrade 的接线层直译,城主=人类 0,访客=bot 1):
 *  城主持宝(giveTreasure 终态替换保起手全集,判词单源 planter)+ 访客垫足现金
 *  (setCash,防 payOrLiquidate 清算自救支线劫持交涉结算)+ 被访城授产(grantProperty,
 *  #413 判词:必须无人持有,定都产出会撞车)+ 交涉挂起载荷(armVisitor)+ 停交涉相位
 *  (armPhase,decisionOwner=城主天然成立)。返回被访城 propertyId 与种子城 def 供价签
 *  期望核算。 */
function plantTrade(handles: ReturnType<typeof startGame>, level: number | "max" = 1): string {
  const { engine, plant, snap } = handles;
  plant({
    kind: "giveTreasure",
    seat: 0,
    treasures: [
      ...snap().players[0].treasures,
      { id: "seal", name: "传国玉玺", level: 3, desc: "天命所归" },
    ],
  });
  plant({ kind: "setCash", seat: 1, cash: Math.max(snap().players[1].cash, 5000) });
  const owned = new Set(engine.players.flatMap((p) => p.properties.map((h) => h.propertyId)));
  const tile = engine.board.tiles.find((t) => t.propertyId != null && !owned.has(t.propertyId));
  if (tile?.propertyId == null) throw new Error("接线测试:无主城缺席(种植前提失真)");
  plant({
    kind: "grantProperty",
    seat: 0,
    propertyId: tile.propertyId,
    level: level === "max" ? engine.catalog.get(tile.propertyId)!.maxLevel : level,
  });
  plant({ kind: "placePlayer", seat: 1, position: tile.index });
  plant({ kind: "armVisitor", propertyId: tile.propertyId, ownerSeat: 0 });
  plant({
    kind: "armPhase",
    phase: "Playing",
    activeIndex: 1,
    turnPhase: "AwaitingTreasureOwner",
  });
  return tile.propertyId;
}

beforeAll(async () => {
  ensureHappyDom();
  originalIndexedDb = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
  Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: new IDBFactory() });
  // 环境缝(matchMedia stub 同族,#1284 配方):happy-dom 无排版引擎,底板 svg
  // clientWidth/Height 恒 0——boardHost 的 commit 拍真值断言(ensureBoardPxPerUnit,
  // 零兜底设计)当场炸;document.fonts.ready 同缺席。给中性真值(844×390 标准档)
  // 让生产代码走通挂载,断言面不碰任何几何(断言宪法)。happy-dom 注册生命周期内
  // 生效,release 后随注册体整体丢弃,零跨文件泄漏(模板同款)。
  Object.defineProperty(SVGSVGElement.prototype, "clientWidth", {
    get: () => 844,
    configurable: true,
  });
  Object.defineProperty(SVGSVGElement.prototype, "clientHeight", {
    get: () => 390,
    configurable: true,
  });
  // 晚绑红线(头注第 0 步):document 在场后再求值 Base UI 消费链与 controller 图。
  const screenMod = await import("@app/screens/game/GameScreen");
  const registryMod = await import("@app/controllers/registry");
  const ctrlMod = await import("@app/controllers/controller");
  ({ LocalController } = await import("@app/controllers/local"));
  GameScreen = screenMod.GameScreen;
  setController = registryMod.setController;
  // 注册带地图(生产 setController(controller, map) 同款):DecisionScrollLayer/
  // BoardView 的挂载门卫要 registry 静态上下文(getControllerMap),缺图整层不渲染。
  // WiringController:生产基类最小子型——submitCommand 命令腿
  // + 基类 sync 状态桥(模板同款;房间编排/传输/看门狗是层③领域不进来)。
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
        (cmd.type === "resolveHeroPick" ||
          cmd.type === "resolveTreasureOwner" ||
          isBankruptcyDecisionCommand(cmd)) &&
        decisionPoint !== this.seatView.decisionPoint
      )
        throw new Error("卷轴未提交原决策点");
      this.e.submitCommand(cmd); // 引擎统一命令口:校验全在,违例当场抛(零兜底)
      if (cmd.type === "resolveTreasureOwner") this.receiveEvents();
      else this.resync();
    }
    private readDecision(): SeatDecision {
      let decision: SeatDecision = { decisionPoint: null };
      const reaction = this.e.pendingReaction;
      if (reaction?.view.kind === "march" && reaction.view.ownerSeat === this.mySeat) {
        decision = {
          decisionPoint: `反应-${reaction.seq}`,
          decisionOptions: reactionChoicesForSeat(this.e, this.mySeat),
        };
      } else if (this.e.decisionOwner === this.mySeat && this.e.turnPhase === "AwaitingJinnang") {
        decision = {
          decisionPoint: `出牌-${this.e.turnNumber}`,
          decisionOptions: {
            kind: "playJinnang",
            choices: this.e.choicesFor(),
            pendingJinnang: this.e.pendingJinnang,
            pendingSkill: this.e.pendingSkill,
            skillBooks: skillBookOptionsOf(this.e),
          },
        };
      } else if (this.e.decisionOwner === this.mySeat && this.e.turnPhase === "AwaitingHeroPick") {
        decision = {
          decisionPoint: `招募-${this.e.turnNumber}`,
          decisionOptions: recruitmentDecisionOf(this.e),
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
      const reaction = this.e.pendingReaction;
      this.acceptSeatSummary(
        seatSummary(
          this.e,
          this.mySeat,
          this.readDecision(),
          reaction === null
            ? undefined
            : { seq: reaction.seq, remainingMs: reaction.view.windowMs },
        ),
        performance.now(),
      );
      this.sync();
    }

    receiveEvents(): void {
      const frame = seatEventBatch(this.e, this.mySeat);
      this.acceptSeatEvents({ ...frame, ...this.readDecision() }, performance.now());
      this.sync();
    }
  }
  newWiringController = (e) => new WiringControllerImpl(e);
});

beforeEach(() => {
  useGameStore.getState().reset();
  useNetStore.getState().reset();
  useFxStore.getState().resetFx();
  clock = installControlledClock();
});

afterEach(async () => {
  await settle(); // 原生异步测量余拍也包进 act,再卸组件执行各自的定时器清理
  if (root != null) {
    act(() => root!.unmount());
    root = null;
  }
  if (container != null) container.remove();
  container = null;
  setAudio(null);
  setController(null); // registry 换局销毁契约:控制器随例释放,不留活口
  useGameStore.getState().reset();
  useNetStore.getState().reset();
  useFxStore.getState().resetFx();
  clock.restore();
});

afterAll(async () => {
  // 排干 React 调度器余拍(模板同款):release 后再触发会在无 window 环境抛
  // 「window is not defined」——window 还在时让完这一拍再拆 happy-dom。
  await new Promise((r) => setTimeout(r, 0));
  if (originalIndexedDb) Object.defineProperty(globalThis, "indexedDB", originalIndexedDb);
  else Reflect.deleteProperty(globalThis, "indexedDB");
  await releaseHappyDom();
});

it.each(["no-preference", "reduce"] as const)(
  "按权威顺序开签，右栏草选可恢复和取消，确认才迁入并钤一次筑章（%s）",
  async (motion) => {
    const device = (window as unknown as HappyDomWindow).happyDOM.settings.device;
    device.prefersReducedMotion = motion;
    try {
      const controller = new LocalController(
        MAP,
        { seats: SEATS.slice(0, 2), seed: SEED, mapId: "guanzhong", botStepMs: BOT_STEP_MS },
        roomClock,
      );
      setController(controller, guanzhongData);
      const el = mount(true);
      const { capital, snapshot } = controller.seatView;
      const option = capital!.options.find((candidate) => candidate.available)!;
      const city = el.querySelector(TESTIDS.city(option.tileIndex))!;
      const sounds = recordAudio();
      const panel = el.querySelector('aside[aria-label="对局操作"]')!;
      const title = () => panel.querySelector("h2")?.textContent;
      const shownOrder = () =>
        Array.from(
          panel.querySelectorAll('ol[aria-label="选都顺序"] > li'),
          (entry) => entry.textContent,
        );
      const order = snapshot.draftOrder.map((seat) => snapshot.players[seat].guohao);

      act(() => root!.render(<GameScreen preparing={false} />));
      if (motion === "no-preference") {
        expect(title()).toBe("抽签");
        expect(shownOrder()).toEqual(order);
        click(city);
        expect(controller.seatView.capital?.selectedOption).toBeNull();
        await clock.advance(1300);
      }
      expect(title()).toBe("选择都城");
      expect(shownOrder()).toEqual(order);

      click(city);
      expect(sounds).toEqual(["scrollOpen"]);
      expect(city.getAttribute("aria-pressed")).toBe("true");
      expect(panel.textContent).toContain(formatMoney(option.cost));
      expect(panel.textContent).toContain(formatMoney(snapshot.players[0].cash - option.cost));
      expect(panel.textContent).toContain(
        formatMoney(MAP.catalog.get(option.propertyId)!.resupply),
      );
      expect(docQ(T.tileDetailScroll) === null).toBe(true);
      click(q(panel, TESTIDS.modalMinimize)!);
      await settle();
      expect(controller.seatView.capital?.selectedOption).toEqual(option);
      expect(q(panel, TESTIDS.confirmCapitalOk)?.closest("[hidden]") != null).toBe(true);
      click(docQ(TESTIDS.modalRestore)!);
      await settle();
      click(docQ(TESTIDS.confirmCapitalCancel)!);
      await settle();
      expect(controller.seatView.capital?.selectedOption).toBeNull();
      expect(city.getAttribute("aria-pressed")).toBe("false");
      expect(controller.seatView.snapshot.players[0]).toMatchObject({
        capitalIndex: -1,
        cash: snapshot.players[0].cash,
      });
      click(city);
      expect(sounds).toEqual(["scrollOpen"]);
      click(docQ(TESTIDS.confirmCapitalOk)!);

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

it("中原争霸八席从旁观选都推进到本席唯一候选，建城后八枚棋子各自入都", async () => {
  const mapData = rawZhongyuanData as MapData;
  const map = loadMap(mapData);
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
  setController(controller, mapData);
  const el = mount();
  const panel = el.querySelector('aside[aria-label="对局操作"]')!;
  const observing = controller.seatView.snapshot;
  const actor = observing.players[observing.currentSetupPlayerIndex];
  expect(observing.draftOrder.at(-1)).toBe(0);
  expect(panel.querySelector("h2")?.textContent).toBe(`「${actor.guohao}」正在选择都城`);
  expect(panel.querySelector('[aria-current="step"]')?.textContent).toBe(actor.guohao);
  expect(q(panel, TESTIDS.confirmCapitalOk) === null).toBe(true);

  for (let i = observing.currentDraftIndex; i < 7; i++) await clock.advance(BOT_STEP_MS);
  await settle();
  const { capital, snapshot } = controller.seatView;
  expect(snapshot.currentSetupPlayerIndex).toBe(0);
  expect(panel.querySelector('[aria-current="step"]')?.textContent).toBe("魏");
  expect(capital?.options).toHaveLength(1);
  const [option] = capital!.options;
  click(el.querySelector(TESTIDS.city(option.tileIndex))!);
  click(q(panel, TESTIDS.confirmCapitalOk)!);
  await settle();

  const settled = controller.seatView.snapshot;
  expect(settled.phase).toBe("Playing");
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

it("安卓系统返回最小化选都，未选时可恢复，已选时保留原候选", async () => {
  using _native = spyOn(tauriCore, "isTauri").mockReturnValue(true);
  const listener = new tauriCore.PluginListener("app", "back-button", 0);
  using _unregister = spyOn(listener, "unregister").mockResolvedValue(undefined);
  using register = spyOn(tauriApp, "onBackButtonPress").mockResolvedValue(listener);
  const userAgent = Object.getOwnPropertyDescriptor(navigator, "userAgent");
  Object.defineProperty(navigator, "userAgent", { configurable: true, value: "Android" });
  try {
    const controller = new LocalController(
      MAP,
      { seats: SEATS.slice(0, 2), seed: SEED, mapId: "guanzhong", botStepMs: BOT_STEP_MS },
      roomClock,
    );
    setController(controller, guanzhongData);
    const el = mount();
    await settle();
    expect(register).toHaveBeenCalledTimes(1);
    act(() => register.mock.calls.at(-1)![0]({ canGoBack: false }));
    expect(docQ(TESTIDS.modalRestore)).not.toBeNull();
    click(docQ(TESTIDS.modalRestore)!);
    const option = controller.seatView.capital?.options.find(({ available }) => available);
    if (option === undefined) throw new Error("选都场景缺少合资格候选");
    click(el.querySelector(TESTIDS.city(option.tileIndex))!);
    await settle();
    act(() => register.mock.calls.at(-1)![0]({ canGoBack: false }));
    expect(docQ(TESTIDS.modalRestore)).not.toBeNull();
    expect(controller.seatView.capital?.selectedOption).toEqual(option);
    click(docQ(TESTIDS.modalRestore)!);
    expect(docQ(TESTIDS.confirmCapitalOk)?.closest("[hidden]")).toBeNull();
    expect(controller.seatView.capital?.selectedOption).toEqual(option);
  } finally {
    if (userAgent === undefined) Reflect.deleteProperty(navigator, "userAgent");
    else Object.defineProperty(navigator, "userAgent", userAgent);
  }
});

it("右栏购地恢复同一权威抉择，点击后经单机房间扣款进驻", async () => {
  setSnapPin(true);
  localStorage.setItem(E2E_DEBUG_BRIDGE_KEY, "1");
  try {
    const controller = new LocalController(
      MAP,
      { seats: SEATS.slice(0, 2), seed: 2, mapId: "guanzhong", botStepMs: BOT_STEP_MS },
      roomClock,
    );
    controller.plantForDebug({ kind: "pinDice", channel: "march", values: [6] });
    setController(controller, guanzhongData);
    const el = mount();
    click(el.querySelector(TESTIDS.city(3))!);
    click(docQ(TESTIDS.confirmCapitalOk)!);
    await clock.advance(BOT_STEP_MS);
    const sidebar = el.querySelector('aside[aria-label="对局操作"]')!;
    const viewport = sidebar.querySelector<HTMLElement>("[data-peek-scroll]")!;
    viewport.scrollTop = 72;
    if (controller.seatView.snapshot.turnPhase === "AwaitingJinnang")
      click(q(el, TESTIDS.actionbarPass)!);
    await settle();
    expect(controller.seatView.snapshot.turnPhase).toBe("Roll");
    await clock.advance(AUTO_ROLL_DELAY_MS + 1);
    const { snapshot, decisionOptions } = controller.seatView;
    expect(snapshot.players[0].position).toBe(9);
    expect(decisionOptions).toMatchObject({
      kind: "landDecision",
      landing: { propertyId: "prop-lushui", tileIndex: 9 },
      options: [
        { command: "buyProperty", cost: 1800 },
        { command: "endDecision", cost: 0 },
      ],
    });
    patchSeatView({
      snapshot: {
        ...snapshot,
        choices: [],
        lastLandOutcome: null,
      },
    });
    const decision = q(sidebar, TESTIDS.landDecision) as HTMLElement;
    expect(decision.textContent).toContain(formatMoney(1800));
    const point = controller.seatView.decisionPoint;
    const mapCity = el.querySelector(TESTIDS.city(10))!;
    click(mapCity);
    expect(docQ(T.tileDetailScroll) === null).toBe(true);
    click(q(decision, TESTIDS.modalMinimize)!);
    expect(decision.hidden).toBe(true);
    click(mapCity);
    expect(docQ(T.tileDetailScroll)).not.toBeNull();
    click(docQ(T.scrollClose)!);
    expect(decision.hidden).toBe(false);
    expect(controller.seatView.decisionPoint).toBe(point);
    click(q(decision, TESTIDS.actionButton("buy"))!);
    await settle();
    const settled = controller.seatView.snapshot;
    expect(settled.players[0].cash).toBe(snapshot.players[0].cash - 1800);
    expect(settled.players[0].properties).toContainEqual(
      expect.objectContaining({ propertyId: "prop-lushui", level: 1, defense: 40 }),
    );
    expect(settled.activeIndex).toBe(1);
    expect(q(sidebar, TESTIDS.landDecision)).toBeNull();
    expect(q(sidebar, TESTIDS.citySettlement)?.textContent).toContain("购地完成");
    expect(viewport.scrollTop).toBe(72);
  } finally {
    localStorage.removeItem(E2E_DEBUG_BRIDGE_KEY);
    setSnapPin(false);
  }
});

describe("招募", () => {
  it("点卡预览，确认后才收为麾下并保留预掷授技", async () => {
    const { el, engine, writeEngine, snap } = startGame([
      { kind: "armPhase", activeIndex: 0, turnPhase: "Roll" },
    ]);
    const recruitCity = MAP.board.tiles.find(({ event }) => event === "hero")!;
    writeEngine((e) => {
      placePlayer(e, 0, recruitCity.index - 1);
      pinDice(e, "march", [1]);
      e.submitCommand({ type: "rollAndMove" });
    });
    const scroll = () => docQ(T.heroPickScroll);
    expect(scroll()).not.toBeNull();
    expect(docQ(T.heroPickDecline)?.textContent).toBe("跳过");
    const seekBookButton = () => docQ(TESTIDS.actionButton("seek-book"));
    expect(seekBookButton()?.textContent).toBe("求书");
    const { recruitment } = useGameStore.getState().seatView!;
    if (recruitment === null) throw new Error("接线测试缺少本席招募选项");
    patchSeatView({
      recruitment: {
        ...recruitment,
        options: recruitment.options.map((option) =>
          option.id === "seekBook"
            ? { ...option, label: "暂歇求书", available: false, reason: "本次不可求书" }
            : option,
        ),
      },
    });
    expect(seekBookButton()?.hasAttribute("disabled")).toBe(true);
    expect(seekBookButton()?.textContent).toBe("暂歇求书");
    patchSeatView({ recruitment });
    const rows = snap().offeredHeroes;
    expect(rows).toHaveLength(3);
    const mid = rows[1]!;
    const candidate = q(el, T.heroPickOption(1))!;
    const confirm = () => docQ(TESTIDS.actionButton("recruit"));
    expect(confirm()?.hasAttribute("disabled")).toBe(true);
    expect(
      Array.from(candidate.querySelectorAll("[data-skill]"), (skill) =>
        skill.getAttribute("data-skill"),
      ),
    ).toEqual(mid.skillIds);
    click(candidate);
    expect(candidate.getAttribute("aria-pressed")).toBe("true");
    expect(snap().offeredHeroes).toHaveLength(3);
    expect(engine.players[0].heroes.find((hero) => hero.heroId === mid.id)).toBeUndefined();
    click(confirm()!);
    await finishExit(scroll, "招募卷轴应随权威拍板收场");
    expect(snap().offeredHeroes).toEqual([]);
    expect(engine.players[0].heroes.find((hero) => hero.heroId === mid.id)?.skillIds).toEqual(
      mid.skillIds,
    );
  });
});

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

describe("右栏珍宝交易", () => {
  it("访客在函谷关直接拦停，城主读完探宝结果后可交易", async () => {
    clock.restore();
    clock = installControlledClock({ monotonic: true });
    const engine = seedEngine();
    for (const op of [
      { kind: "armPhase", activeIndex: 1, turnPhase: "Roll" },
      { kind: "placePlayer", seat: 1, position: 16 },
      { kind: "setCash", seat: 1, cash: 5000 },
      { kind: "grantProperty", seat: 0, propertyId: "prop-hangu", level: 1 },
      { kind: "giveJinnang", seat: 0, cards: ["半路杀出"] },
      { kind: "giveTreasure", seat: 0, treasures: [makeSkillBook("jixing")] },
      { kind: "pinDice", channel: "march", values: [2] },
    ] satisfies PlantOp[])
      applyPlant(engine, op);
    engine.submitCommand({ type: "rollAndMove" });
    expect(engine.turnPhase).toBe("AwaitingReaction");
    const controller = newWiringController(engine);
    setController(controller, guanzhongData);
    act(() => controller.resync());
    const el = mount();
    const inspection = controller.seatView.snapshot.pendingReaction?.view;
    if (inspection?.kind !== "march") throw new Error("函谷关缺少拦检窗");
    const checkpoint = el.querySelector(TESTIDS.city(inspection.tileIndex))!;
    expect(checkpoint.getAttribute("data-city-reaction-target")).toBe("march");

    act(() => {
      engine.submitCommand({
        type: "respondReaction",
        seat: 0,
        use: true,
        cardId: "半路杀出",
        handIndex: 0,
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
    expect(checkpoint.hasAttribute("data-city-reaction-target")).toBe(false);
    expect(docQ(TESTIDS.duelOverlay)).toBeNull();
    const arrival = el.querySelector(".match-event-line");
    expect(arrival?.textContent).toContain(`${mover.guohao} 止步函谷关`);
    expect(arrival?.textContent).toContain(`${owner.guohao} 打出「半路杀出」`);
    expect(docQ(TESTIDS.treasureExploration)?.textContent).toContain("函谷关");
    expect(docQ(TESTIDS.treasureTrade)?.hasAttribute("hidden")).toBe(true);
    click(el.querySelector(TESTIDS.city(10))!);
    expect(docQ(T.tileDetailScroll) === null).toBe(true);

    await clock.advance(FX.treasureExplorationMs);
    expect(docQ(TESTIDS.treasureExploration) === null).toBe(true);
    expect(docQ(TESTIDS.treasureTrade)?.hasAttribute("hidden")).toBe(false);
    expect(docQ(TESTIDS.treasureTradeSkip)?.hasAttribute("disabled")).toBe(false);
    expect(docQ(TESTIDS.citySettlement)?.textContent).toContain(
      `${owner.guohao} 打出半路杀出，${mover.guohao} 止步函谷关`,
    );

    click(docQ(TESTIDS.treasureTradeItem(makeSkillBook("jixing").id))!);
    click(docQ(TESTIDS.treasureTradeMode("fair"))!);
    click(docQ(TESTIDS.treasureTradeConfirm)!);
    await settle();
    const receipt = docQ(TESTIDS.citySettlement);
    expect(
      Array.from(
        receipt?.querySelectorAll("ol > li:not(.city-settlement-notice)") ?? [],
        (row) => row.textContent,
      ),
    ).toEqual([
      expect.stringContaining("函谷关 · 升至 2 级"),
      expect.stringContaining("珍宝成交 · 函谷关"),
    ]);
    expect(receipt?.textContent).toContain(`${owner.guohao} +200 两`);
    expect(receipt?.textContent).toContain(`${mover.guohao} −200 两`);
  });

  it("先选珍宝，切换方式、查看沙盘并恢复后只提交一次成交", async () => {
    const handles = startGame();
    const sounds = recordAudio();
    const propertyId = plantTrade(handles);
    const { engine, snap } = handles;
    const cityName = engine.board.tiles.find((tile) => tile.propertyId === propertyId)!.name;
    const cityOutcome = `成交后 · [${cityName}]升至 2 级`;
    const panel = docQ(TESTIDS.treasureTrade)!;
    const shelf = panel.querySelector<HTMLElement>('[data-slot="scroll-area-viewport"]')!;
    const item = docQ(TESTIDS.treasureTradeItem("seal"))!;
    const confirm = docQ(TESTIDS.treasureTradeConfirm)!;
    const quote = panel.querySelector("output")!;
    expect(confirm.hasAttribute("disabled")).toBe(true);
    click(item);
    expect(confirm.hasAttribute("disabled")).toBe(true);
    click(docQ(TESTIDS.treasureTradeMode("premium"))!);
    expect(quote.textContent).not.toContain("升至");
    click(docQ(TESTIDS.treasureTradeMode("fair"))!);
    expect(item.getAttribute("aria-pressed")).toBe("true");
    expect(sounds).toEqual(["scrollOpen", "jinnangSelect"]);
    expect(quote.textContent).toContain(cityOutcome);
    expect(quote.textContent).toContain(`+${formatMoney(guidePriceOf(3))}`);
    expect(shelf.contains(confirm)).toBe(false);
    shelf.scrollTop = 58;
    const mapCity = handles.el.querySelector(TESTIDS.city(10))!;
    click(mapCity);
    expect(docQ(T.tileDetailScroll) === null).toBe(true);
    click(docQ(TESTIDS.modalMinimize)!);
    expect(panel.hasAttribute("hidden")).toBe(true);
    click(mapCity);
    expect(docQ(T.tileDetailScroll)).not.toBeNull();
    click(docQ(T.scrollClose)!);
    expect(panel.hasAttribute("hidden")).toBe(false);
    expect(shelf.scrollTop).toBe(58);
    expect(item.getAttribute("aria-pressed")).toBe("true");
    expect(snap().turnPhase).toBe("AwaitingTreasureOwner");
    const logLenBefore = engine.log.length;
    click(confirm);
    const cmdLine = engine.log
      .slice(logLenBefore)
      .find((l) => l.category === "cmd" && l.detail.includes("resolveTreasureOwner"));
    if (cmdLine == null) throw new Error("接线测试:resolveTreasureOwner 命令留痕缺席");
    expect(JSON.parse(cmdLine.detail)).toEqual({
      type: "resolveTreasureOwner",
      action: { type: "fair", treasureId: "seal" },
    });
    expect(snap().players[0].properties.find((h) => h.propertyId === propertyId)!.level).toBe(2);
    expect(snap().players[1].treasures.some((t) => t.id === "seal")).toBe(true);
    await clock.advance(0);
    expect(docQ(TESTIDS.treasureTrade)).toBeNull();
    const receipt = docQ(TESTIDS.citySettlement)?.textContent;
    expect(receipt).toContain("珍宝成交");
    expect(receipt).toContain("传国玉玺");
    expect(receipt).toContain(`${snap().players[0].guohao} +${formatMoney(guidePriceOf(3))}`);
    expect(receipt).toContain(`${snap().players[1].guohao} −${formatMoney(guidePriceOf(3))}`);
  });

  it("满级城公道交易仅预览入账，成交后维持满级", async () => {
    const handles = startGame();
    const propertyId = plantTrade(handles, "max");
    const { engine, snap } = handles;
    const maxLevel = engine.catalog.get(propertyId)!.maxLevel;

    click(docQ(TESTIDS.treasureTradeItem("seal"))!);
    click(docQ(TESTIDS.treasureTradeMode("fair"))!);
    const quote = docQ(TESTIDS.treasureTrade)!.querySelector("output")!;
    expect(quote.textContent).toContain(`+${formatMoney(guidePriceOf(3))}`);
    expect(quote.textContent).not.toContain("升至");

    const logLenBefore = engine.log.length;
    click(docQ(TESTIDS.treasureTradeConfirm)!);
    await settle();
    const cmdLine = engine.log.slice(logLenBefore).find((line) => line.category === "cmd");
    expect(JSON.parse(cmdLine!.detail)).toEqual({
      type: "resolveTreasureOwner",
      action: { type: "fair", treasureId: "seal" },
    });
    expect(snap().players[0].properties.find((h) => h.propertyId === propertyId)!.level).toBe(
      maxLevel,
    );
    expect(snap().players[1].treasures.some((t) => t.id === "seal")).toBe(true);
  });
});

describe("破产清算卷轴(自 react-scrolls 迁入,#1317 批T3)", () => {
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
      { kind: "giveTreasure", seat: 0, treasures: [makeSkillBook("jixing")] },
    ]);
    const sounds = recordAudio();
    plant({ kind: "armDebt", amount: 1000, creditor: null });
    await settle();
    expect(sounds).toEqual(["scrollOpen"]);
    click(assetTab("珍宝"));

    const commands = engine.log.filter((line) => line.category === "cmd").length;
    const asset = () => docQ(T.bankruptcyAsset("treasure", "skillbook-jixing"))!;
    const assetViewport = () => asset().closest<HTMLElement>('[data-slot="scroll-area-viewport"]');
    const viewport = assetViewport();
    expect(viewport !== null).toBe(true);
    viewport!.scrollTop = 32;
    expect(docQ(TESTIDS.modalBackdrop)).not.toBeNull();
    click(asset());
    expect(sounds).toEqual(["scrollOpen", "jinnangSelect"]);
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
    expect(sounds).toEqual(["scrollOpen", "jinnangSelect"]);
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

  it("零资产清算先展示说明,取消认破产保留对局,二次确认才提交出局", async () => {
    const { snap } = startGame([
      { kind: "armPhase", activeIndex: 0 },
      { kind: "setCash", seat: 0, cash: 0 },
      { kind: "giveTreasure", seat: 0, treasures: [] },
      { kind: "armDebt", amount: 100, creditor: null },
    ]);
    await settle();

    expect(snap().players[0].isBankrupt).toBe(false);
    expect((docQ(T.bankruptcyConfirm) as HTMLButtonElement).disabled).toBe(true);
    expect(docQ(T.bankruptcyDeclare)).not.toBeNull();
    click(docQ(T.bankruptcyDeclare)!);
    await settle();
    expect(docQ(T.confirmDialog)).not.toBeNull();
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

  it("安卓返回先退出破产确认，再最小化清算", async () => {
    using _native = spyOn(tauriCore, "isTauri").mockReturnValue(true);
    const listener = new tauriCore.PluginListener("app", "back-button", 0);
    using unregister = spyOn(listener, "unregister").mockResolvedValue(undefined);
    using register = spyOn(tauriApp, "onBackButtonPress").mockResolvedValue(listener);
    const userAgent = Object.getOwnPropertyDescriptor(navigator, "userAgent");
    Object.defineProperty(navigator, "userAgent", { configurable: true, value: "Android" });
    try {
      const { snap } = startGame([
        { kind: "armPhase", activeIndex: 0 },
        { kind: "setCash", seat: 0, cash: 0 },
        { kind: "armDebt", amount: 100, creditor: null },
      ]);
      await settle();
      click(docQ(T.bankruptcyDeclare)!);
      await settle();
      const pressBack = register.mock.calls[0][0];
      act(() => pressBack({ canGoBack: false }));
      await settle();
      expect(docQ(T.confirmDialog)).toBeNull();
      expect(docQ(T.bankruptcyScroll)?.closest("[hidden]") == null).toBe(true);
      expect(unregister).not.toHaveBeenCalled();

      act(() => pressBack({ canGoBack: false }));
      await settle();
      expect(docQ(T.bankruptcyScroll)?.closest("[hidden]") != null).toBe(true);
      expect(docQ(TESTIDS.modalRestore)).not.toBeNull();
      expect(snap().pendingDebt?.amount).toBe(100);
    } finally {
      if (userAgent === undefined) Reflect.deleteProperty(navigator, "userAgent");
      else Object.defineProperty(navigator, "userAgent", userAgent);
    }
  });

  it("切换清算分类保留实物草选，按原顺序提交一次清偿", async () => {
    const { plant, snap, engine } = startGame();
    const propertyId = "prop-hanzhong";
    const treasures = [
      makeSkillBook("jixing"),
      makeSkillBook("jixing"),
      { id: "qingnang-10", name: "青囊书残卷", level: 5 },
      { id: "qingnang-11", name: "青囊书残卷", level: 5 },
    ];
    plant({ kind: "grantProperty", seat: 0, propertyId, level: 1 });
    plant({ kind: "giveTreasure", seat: 0, treasures });
    plant({ kind: "setCash", seat: 0, cash: 100 });
    plant({ kind: "armPhase", activeIndex: 0 });
    plant({ kind: "armDebt", amount: 2200, creditor: null });
    const commandCount = engine.log.filter((line) => line.category === "cmd").length;
    const cityCard = () => docQ(T.bankruptcyAsset("property", propertyId))!;
    expect(cityCard()).not.toBeNull();
    click(assetTab("珍宝"));
    const bookQuantity = () => docQ(T.bankruptcyQuantity("skillbook-jixing"))!;
    const viewportSelector = '[data-slot="scroll-area-viewport"]';
    const viewport = bookQuantity().closest<HTMLElement>(viewportSelector);
    expect(viewport !== null).toBe(true);
    expect(docQ(T.bankruptcyDebt)!.closest(viewportSelector) === null).toBe(true);
    expect(assetTab("珍宝").closest(viewportSelector) === null).toBe(true);
    expect(docQ(T.bankruptcyConfirm)!.closest(viewportSelector) === null).toBe(true);
    click(docQ(T.bankruptcyIncrease("skillbook-jixing"))!);
    expect(bookQuantity().textContent).toBe("1");
    click(docQ(T.bankruptcyDecrease("skillbook-jixing"))!);
    expect(bookQuantity().textContent).toBe("0");
    click(docQ(T.bankruptcyIncrease("qingnang"))!);
    click(docQ(T.bankruptcyIncrease("skillbook-jixing"))!);
    click(docQ(T.bankruptcyIncrease("qingnang"))!);
    click(docQ(T.bankruptcyDecrease("qingnang"))!);
    expect((docQ(T.bankruptcyConfirm) as HTMLButtonElement).disabled).toBe(true);
    viewport!.scrollTop = 32;
    click(assetTab("城池"));
    expect(cityCard().closest<HTMLElement>(viewportSelector)?.scrollTop).toBe(0);
    click(cityCard());
    click(assetTab("珍宝"));
    expect((docQ(T.bankruptcyIncrease("skillbook-jixing")) as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect(docQ(T.bankruptcyQuantity("qingnang"))!.textContent).toBe("1");
    expect(bookQuantity().textContent).toBe("1");
    click(assetTab("城池"));
    expect(cityCard().getAttribute("aria-pressed")).toBe("true");
    expect(useGameStore.getState().seatView?.bankruptcy?.selected).toEqual([
      { kind: "treasure", id: "qingnang-10" },
      { kind: "treasure", id: "skillbook-jixing" },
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
          { kind: "treasure", id: "qingnang-10" },
          { kind: "treasure", id: "skillbook-jixing" },
          { kind: "property", id: propertyId },
        ],
      },
    ]);
    expect(snap().pendingDebt).toBeNull();
    expect(snap().players[0].cash).toBe(200);
    expect(snap().players[0].properties.some((holding) => holding.propertyId === propertyId)).toBe(
      false,
    );
    expect(snap().players[0].treasures.map((t) => t.id)).toContain("qingnang-11");
    expect(snap().players[0].treasures.filter((t) => t.id === "skillbook-jixing")).toHaveLength(1);
  });
});

it("设置上的战报最小化后，可逐层关闭诸侯分项和名录并恢复战报滚动", async () => {
  const { el, snap } = startGame();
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
  click(q(overview, TESTIDS.cityLedgerRow(seat.properties[0].propertyId))!);
  await settle();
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

it("对局诊断关闭后回到同一个设置弹层", async () => {
  const { el } = startGame();
  click(q(el, TESTIDS.settingsButton)!);
  await settle();
  const settings = docQ(TESTIDS.settingsDialog)!;
  click(q(settings, TESTIDS.settingsDiagnostic)!);
  await settle();

  expect(docQ(TESTIDS.settingsDialog) === settings).toBe(true);
  click(docQ(GAME_DIAG_TID.dialog)!.querySelector('button[aria-label="关闭"]')!);
  await settle();
  expect(docQ(GAME_DIAG_TID.dialog)).toBeNull();
  expect(docQ(TESTIDS.settingsDialog) === settings).toBe(true);
});

it("从滚动战报进入拦检，系统返回保留计时，胜出后先完成本席珍宝报价再回战报", async () => {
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
    click(entry()!);
    expect(report.closest("[hidden]") !== null).toBe(true);
    expect(docQ(TESTIDS.reactionDecline) !== null).toBe(true);
    const pressBack = () => act(() => register.mock.calls.at(-1)![0]({ canGoBack: false }));
    pressBack();
    expect(report.closest("[hidden]") === null).toBe(true);
    expect(list.scrollTop).toBe(72);
    expect(useGameStore.getState().reactionDeadlineAt).toBe(deadline);
    click(entry()!);
    click(q(el, TESTIDS.jinnangCard("半路杀出"))!);
    click(docQ(TESTIDS.reactionConfirm)!);
    await settle();

    expect(snap().players[1].position).toBe(city.index);
    expect(snap().turnPhase).toBe("AwaitingTreasureOwner");
    expect(snap().decisionOwner).toBe(0);
    expect(entry() === null).toBe(true);
    expect(report.closest("[hidden]") !== null).toBe(true);
    expect(docQ(TESTIDS.treasureTradeMode("fair"))?.closest("[hidden]") === null).toBe(true);
    pressBack();
    expect(docQ(TESTIDS.treasureTradeMode("fair"))?.closest("[hidden]") !== null).toBe(true);
    click(docQ(TESTIDS.modalRestore)!);
    expect(docQ(TESTIDS.treasureTradeMode("fair"))?.closest("[hidden]") === null).toBe(true);
    click(docQ(TESTIDS.treasureTradeMode("fair"))!);
    const [treasure] = snap().players[0].treasures;
    click(docQ(TESTIDS.treasureTradeItem(treasure.id))!);
    click(docQ(TESTIDS.treasureTradeConfirm)!);
    await settle();
    expect(snap().turnPhase).not.toBe("AwaitingTreasureOwner");
    expect(snap().players[1].treasures.some(({ id }) => id === treasure.id)).toBe(true);
    expect(docQ(TESTIDS.logDrawer) === report).toBe(true);
    expect(report.closest("[hidden]") === null).toBe(true);
    expect(list.scrollTop).toBe(72);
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

it("看局面时换到下一座位，手牌架自动收起后仍能返回牌面详情", async () => {
  const { el, plant } = startGame([
    { kind: "armPhase", activeIndex: 1, turnPhase: "Roll" },
    { kind: "giveJinnang", seat: 0, cards: ["军情密探"] },
  ]);
  click(q(el, TESTIDS.jinnangToggle)!);
  click(q(el, TESTIDS.jinnangCard("军情密探"))!);
  await settle();
  const detail = docQ(TESTIDS.jinnangDetail)!;
  click(q(detail, TESTIDS.modalMinimize)!);
  await settle();

  plant({ kind: "armPhase", activeIndex: 2 });
  await settle();
  expect(q(el, TESTIDS.jinnangRack) === null).toBe(true);
  expect(docQ(TESTIDS.modalRestore) !== null).toBe(true);

  click(docQ(TESTIDS.modalRestore)!);
  await settle();
  expect(docQ(TESTIDS.jinnangDetail) === detail).toBe(true);
  expect(detail.closest("[hidden]") === null).toBe(true);
});

it("珍宝页的学习选将保留临时锁定前的草选，结束出牌后不可提交", async () => {
  const book = makeSkillBook("huogong");
  const { el, engine, plant } = startGame([
    { kind: "armHero", seat: 0, heroId: "zhouyu", skillIds: ["yingzi"] },
    { kind: "armHero", seat: 0, heroId: "zhugeliang", skillIds: ["yuli"] },
    { kind: "giveTreasure", seat: 0, treasures: [book] },
    { kind: "armPhase", activeIndex: 0, turnPhase: "AwaitingJinnang" },
  ]);
  click(q(el, TESTIDS.pileTreasures)!);
  click(q(el, TESTIDS.bookUse(book.id))!);
  await settle();
  const learn = () => q(el, TESTIDS.bookLearnPanel);
  const panel = learn()!;
  const pick = q(panel, TESTIDS.bookLearnItem("zhouyu")) as HTMLButtonElement;
  const confirm = q(el, TESTIDS.bookLearnConfirm) as HTMLButtonElement;
  click(pick);
  expect(confirm.disabled).toBe(false);
  patchSeatView({ interactive: false });
  await settle();
  expect(learn()).toBe(panel);
  expect(pick.disabled).toBe(true);
  expect(pick.getAttribute("aria-pressed")).toBe("true");
  expect(confirm.disabled).toBe(true);
  click(confirm);
  expect(engine.players[0].heroes[0].skillIds).toEqual(["yingzi"]);

  patchSeatView({ interactive: true });
  await settle();
  expect(confirm.disabled).toBe(false);

  plant({ kind: "armPhase", activeIndex: 1, turnPhase: "Roll" });
  await settle();
  expect(q(panel, TESTIDS.bookLearnItem("zhouyu"))).toBeNull();
  expect(confirm.disabled).toBe(true);
  click(q(el, TESTIDS.bookLearnCancel)!);
  expect(learn()).toBeNull();
  expect(engine.players[0].treasures.map((treasure) => treasure.id)).toContain(book.id);
});
