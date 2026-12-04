import type { PlayerCommand } from "@dafung/core/protocol/wire";
import { seatEventBatch, seatSummary } from "./seat-summary";
// 关键接线:真实组件与控制器验证命令/状态或私密信息通路,不验证几何和演出。
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "bun:test";
// bun 测试进程无 Vite define:GameScreen 全图经 SettingsDialog 触达 version.ts,其
// 模块求值读构建期注入的 __APP_VERSION__——按生产同一值源(package.json CalVer)先行
// 注入,晚绑 import 前生效(模板同款,#1297 波评审备案:留置不还原,无害)。
import { useFxStore } from "@app/fx/fxStore";
import { marchStartTile } from "@app/fx/useMarch";
import { waitForGameArchive } from "@app/gameLogArchive";
import { reactionQueriesSeat } from "@dafung/core/protocol/reaction-choices";
import { reactionChoicesForSeat } from "@dafung/core/room/reaction-decisions";
import { targetCandidates } from "@dafung/core/protocol/target-selection";
import { TESTIDS } from "@app/screens/game/testids";
import { SCROLL_TESTIDS } from "@app/screens/game/scroll/testids";
import { useGameStore, type GameSnapshot } from "@app/store/gameStore";
import { useNetStore } from "@app/store/netStore";
import { GameEngine, type GameCommand, type SeatConfig } from "@dafung/core/engine/authority";
import type { MapData } from "@dafung/core/engine/board-loader";
import { loadMap } from "@dafung/core/engine/board-loader";
import { createDice } from "@dafung/core/engine/dice";
import { applyPlant, type PlantOp } from "@dafung/core/engine/planter";
import { IDBFactory } from "fake-indexeddb";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import pkg from "../../package.json";
import rawGuanzhongData from "../../packages/core/maps/guanzhong.json";
import { installControlledClock } from "./controlled-clock";
import { ensureHappyDom, releaseHappyDom } from "./happy-dom-register";
(globalThis as Record<string, unknown>).__APP_VERSION__ = pkg.version;

/** 晚绑模块型(late binding,红线见头注第 0 步;type-of-import 类型面静态引用,
 *  求值面零触碰,不破晚绑)。 */
type GameScreenModule = typeof import("@app/screens/game/GameScreen");
type RegistryModule = typeof import("@app/controllers/registry");
type GameControllerClass = import("@app/controllers/controller").GameController;
let GameScreen: GameScreenModule["GameScreen"];
let setController: RegistryModule["setController"];

/** 接线控制器面(GameController 生产基类的最小子型 + resync 测试口;构造见 beforeAll)。 */
type WiringController = GameControllerClass & {
  resync(remainingMs?: number): void;
  play(command: GameCommand): void;
};
let newWiringController: (e: GameEngine) => WiringController;

const guanzhongData = rawGuanzhongData as MapData; // JSON 导入 tier 丢字面量,cast 同 map-storage-wiring #1316 形
const MAP = loadMap(guanzhongData);
const SEED = 67; // 锦囊族既定锚(react-jinnang-use 同源:开局出牌阶段停靠)

/** 座位表:与模板同(solo 口径 seat 0 = 自机)。 */
const SEATS: SeatConfig[] = [
  { name: "座 1", isBot: false, guohao: "魏" },
  { name: "座 2", isBot: true },
  { name: "座 3", isBot: true },
  { name: "座 4", isBot: true },
];

/** 种引擎到 Playing 停靠(公共命令链,模板 seedPlayingEngine 同款;非法态当场
 *  抛错不静默)。seed 67 落点:开局出牌阶段态(turnPhase=AwaitingJinnang、手各 1)。 */
function seedPlayingEngine(): GameEngine {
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
const indexedDb = new IDBFactory();
let originalIndexedDb: PropertyDescriptor | undefined;

/** act() 内挂 GameScreen;卸载统一走 afterEach。 */
function mount(): HTMLElement {
  container = document.createElement("div");
  document.body.appendChild(container);
  act(() => {
    root = createRoot(container!);
    root.render(<GameScreen />);
  });
  return container;
}

/** 种局→种植→注册控制器→基类 sync 灌 store→挂屏(每例开头同款一条龙)。
 *  ops = 初始布场指令(PlantOp 单源逐条落种,判词见头注「种植单源形」)。 */
function startGame(ops: PlantOp[] = []): {
  el: HTMLElement;
  engine: GameEngine;
  plant: (op: PlantOp, remainingMs?: number) => void;
  snap: () => GameSnapshot;
} {
  const e = seedPlayingEngine();
  for (const op of ops) applyPlant(e, op);
  const c = newWiringController(e);
  setController(c, guanzhongData); // 生产同款:连地图一起注册(卷轴层/棋盘挂载门卫)
  act(() => {
    c.resync();
  });
  const el = mount();
  return {
    el,
    engine: e,
    plant: (op, remainingMs) => {
      applyPlant(e, op);
      act(() => {
        c.resync(remainingMs);
      });
    },
    snap: () => useGameStore.getState().snapshot!,
  };
}

function q(scope: ParentNode, id: string): Element | null {
  return scope.querySelector(`[data-testid="${id}"]`);
}

/** 类名挂点整词判定(className 空白分词恒等比较——「sel」这类短词不吃子串误伤)。 */
function hasClass(el: Element, cls: string): boolean {
  return el.className.split(/\s+/).includes(cls);
}

/** 真点击(React 合成事件走冒泡;act 内派发,模板同款)。 */
function click(el: Element): void {
  act(() => {
    el.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

/** 异步拍收口(模板同款):弹层壳底件挂载拍有 RO 测量态更新,回调在 act 外落会刷
 *  act 警告噪声——让一拍宏任务并包进 act(断言面不依赖该拍,纯噪声治理)。 */
async function settle(): Promise<void> {
  await clock.settle();
}

/** 推进退场出口后断卸载;布尔断言避免失败时序列化 happy-dom 循环节点。 */
async function finishExit(query: () => Element | null, label: string): Promise<void> {
  await clock.advance(0);
  expect(query() == null, label).toBe(true);
}

/** 火烧连营反应窗种植，公告受击城，向本座询问。 */
function huoshaoWindow(userSeat: number, cityTile: number): PlantOp[] {
  return [
    {
      kind: "armReaction",
      view: {
        kind: "jinnang",
        cardId: "火烧连营",
        userSeat,
        targets: { kind: "city", ids: [cityTile] },
        queriedBySeat: [0],
        windowMs: 30000,
      },
      payload: { kind: "jinnang", userSeat, cardId: "火烧连营", targets: [cityTile] },
    },
  ];
}

/** 受击城选址(接线种植地形约束):取「无主且 tileIndex<4」的首座城。无主=多窗判词
 *  需要(免烧行「无主,免于火焰」);上界 4 为既有断言的城名锚稳定保留——历史约束
 *  (planter 公开面把城格当座位断言、城格须 <席位数)现已按棋盘边界校验。
 *  exclude=已入用的城(多窗不重城)。 */
function plantableCityTile(
  engine: GameEngine,
  exclude: ReadonlySet<string> = new Set(),
): { tileIndex: number; propertyId: string } {
  const owned = new Set(engine.players.flatMap((p) => p.properties.map((h) => h.propertyId)));
  const tileIndex = engine.board.tiles.findIndex(
    (t) => t.propertyId != null && !owned.has(t.propertyId) && !exclude.has(t.propertyId),
  );
  if (tileIndex < 0 || tileIndex >= 4)
    throw new Error("接线测试:可种植城格缺席(择址判词=无主且 tileIndex<4,前提失真)");
  const propertyId = engine.board.tiles[tileIndex]!.propertyId!;
  return { tileIndex, propertyId };
}

beforeAll(async () => {
  ensureHappyDom();
  originalIndexedDb = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
  Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: indexedDb });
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
  GameScreen = screenMod.GameScreen;
  setController = registryMod.setController;
  // WiringController:生产基类最小子型——submitCommand 命令腿
  // + 基类 sync 状态桥(模板同款;房间编排/传输/看门狗是层③领域不进来)。
  const Base = ctrlMod.GameController;
  class WiringControllerImpl extends Base {
    private decisionNumber = 0;
    constructor(private readonly e: GameEngine) {
      super(e);
    }
    protected override get mySeat(): number {
      return 0;
    }

    protected override submitCommand(cmd: PlayerCommand): void {
      if (cmd.type === "pickCapital" || cmd.type === "setAutoPilot")
        throw new Error(`接线场景不接受 ${cmd.type}`);
      this.e.submitCommand(cmd); // 引擎统一命令口:校验全在,违例当场抛(零兜底)
      this.resync();
    }

    play(command: GameCommand): void {
      this.e.submitCommand(command);
      this.acceptSeatEvents(seatEventBatch(this.e, this.mySeat), performance.now());
      this.sync();
    }
    // 测试侧重灌口(protected sync 的公开面;种植后调)。
    resync(remainingMs?: number): void {
      const current = this.e.pendingReaction;
      const ownReaction = current !== null && reactionQueriesSeat(current.view, this.mySeat);
      const ownJinnang =
        this.e.turnPhase === "AwaitingJinnang" && this.e.decisionOwner === this.mySeat;
      const summary = seatSummary(
        this.e,
        this.mySeat,
        {
          decisionPoint: String(++this.decisionNumber),
          decisionOptions: ownReaction
            ? reactionChoicesForSeat(this.e, this.mySeat)
            : ownJinnang
              ? {
                  kind: "playJinnang",
                  choices: this.e.choicesFor(),
                  pendingJinnang: this.e.pendingJinnang,
                  pendingSkill: this.e.pendingSkill,
                }
              : undefined,
        },
        current === null
          ? undefined
          : { seq: current.seq, remainingMs: remainingMs ?? current.view.windowMs },
      );
      this.acceptSeatSummary(summary, performance.now());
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
  await settle();
  const gameId = useGameStore.getState().snapshot?.gameId;
  if (root != null) {
    act(() => root!.unmount());
    root = null;
  }
  if (container != null) container.remove();
  container = null;
  setController(null); // registry 换局销毁契约:控制器随例释放,不留活口
  useGameStore.getState().reset();
  useNetStore.getState().reset();
  useFxStore.getState().resetFx();
  clock.restore();
  if (gameId !== undefined) await waitForGameArchive(gameId);
});

afterAll(async () => {
  // 排干 React 调度器余拍(模板同款):release 后再触发会在无 window 环境抛
  // 「window is not defined」——window 还在时让完这一拍再拆 happy-dom。
  await Bun.sleep(0);
  for (const { name } of await indexedDb.databases()) {
    if (name === undefined) throw new Error("测试归档库无名称");
    await new Promise<void>((resolve, reject) => {
      const request = indexedDb.deleteDatabase(name);
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
    });
  }
  if (originalIndexedDb) Object.defineProperty(globalThis, "indexedDB", originalIndexedDb);
  else Reflect.deleteProperty(globalThis, "indexedDB");
  await releaseHappyDom();
});

it("普通城目标公告在沙盘和反应栏都指向目标城", () => {
  const engine = seedPlayingEngine();
  const { tileIndex, propertyId } = plantableCityTile(engine);
  for (const op of [
    { kind: "armPhase", activeIndex: 1 },
    { kind: "grantProperty", seat: 0, propertyId, level: 2 },
    { kind: "giveJinnang", seat: 0, cards: ["识破诡计"] },
    { kind: "giveJinnang", seat: 1, cards: ["投石"] },
  ] satisfies PlantOp[])
    applyPlant(engine, op);
  const play = { type: "useJinnang", cardId: "投石", handIndex: 0 } as const;
  expect(engine.submitCommand(play)).toBeUndefined();
  expect(engine.submitCommand({ ...play, targets: [tileIndex] })).toBeUndefined();
  const controller = newWiringController(engine);
  setController(controller, guanzhongData);
  act(() => controller.resync());
  const el = mount();
  const cityName = engine.board.at(tileIndex).name;
  const marked = el.querySelector(`[data-tile="${tileIndex}"]`);
  expect(marked!.getAttribute("aria-description")).toContain("锦囊目标城，待结算");
  expect(marked!.getAttribute("aria-description")).not.toContain("火烧连营待结算");
  expect(q(el, TESTIDS.reactionText)!.textContent).toContain(`目标城 ${cityName}`);
});

it("从待拦检摘要入座时，右栏显示行人和停留城，放行只走余段", async () => {
  const engine = seedPlayingEngine();
  const mover = engine.players[1];
  for (const op of [
    { kind: "armPhase", activeIndex: 1, turnPhase: "Roll" },
    { kind: "placePlayer", seat: 1, position: 13 },
    { kind: "grantProperty", seat: 0, propertyId: "prop-xianyang", level: 1 },
    { kind: "giveJinnang", seat: 0, cards: ["半路杀出"] },
    { kind: "pinDice", channel: "march", values: [3] },
  ] satisfies PlantOp[])
    applyPlant(engine, op);
  engine.submitCommand({ type: "rollAndMove" });
  const controller = newWiringController(engine);
  setController(controller, guanzhongData);
  act(() => controller.resync());
  const el = mount();
  click(q(el, TESTIDS.reactionMinimize)!);
  const panel = el.querySelector('aside[aria-label="对局操作"]')!;
  expect(panel.textContent).toContain(`${mover.guohao} 暂停于咸阳`);
  expect(panel.querySelector('[aria-label="掷骰 3 点"]')).not.toBeNull();
  expect(panel.textContent).not.toContain("到达凉州");
  click(q(el, TESTIDS.topbarOverview)!);
  const overview = q(document, TESTIDS.warlordsOverview)!;
  click(overview.querySelector(`[aria-label="查看${mover.guohao}的详情"]`)!);
  expect(overview.textContent).toContain("当前位于【咸阳】");
  expect(engine.players[1].position).toBe(13);
  click(q(overview, TESTIDS.modalClose)!);

  await act(async () => {
    controller.play({ type: "respondReaction", seat: 0, use: false });
    expect(marchStartTile(mover.id)).toBe(15);
  });
  expect(engine.players[1].position).toBe(16);
});

it("目标候选只略过作罢项，缺编号或错域直接报错", () => {
  const seatChoice = { id: "t1", label: "魏", available: true, targetSeat: 1 };
  const cancel = { id: "cancel", label: "作罢", available: true };
  expect(targetCandidates([seatChoice, cancel], "seat").map((choice) => choice.id)).toEqual([1]);
  expect(() => targetCandidates([seatChoice], "city")).toThrow("t1");
  expect(() => targetCandidates([{ ...seatChoice, targetSeat: undefined }], "seat")).toThrow("t1");
});

describe("出牌窗交互链(自 react-jinnang-use 迁入,#1317 批T3)", () => {
  it("火烧开窗即展现受击城，暂收再打开仍从原牌位出牌", async () => {
    const { el, engine, plant, snap } = startGame([
      { kind: "giveJinnang", seat: 0, cards: ["识破诡计", "火烧连营", "识破诡计"] },
      { kind: "giveJinnang", seat: 1, cards: [] },
      { kind: "giveJinnang", seat: 2, cards: [] },
      { kind: "giveJinnang", seat: 3, cards: [] },
    ]);
    const { tileIndex, propertyId } = plantableCityTile(engine);
    plant({ kind: "grantProperty", seat: 0, propertyId, level: 2 });
    plant({ kind: "armPhase", activeIndex: 1 });
    for (const op of huoshaoWindow(1, tileIndex)) plant(op, 3950);
    const cityName = engine.board.at(tileIndex).name;
    const banner = () => q(el, TESTIDS.reactionBanner);
    const notice = () => q(el, TESTIDS.reactionText)!.textContent;
    const timer = () => q(el, TESTIDS.reactionTimer);
    const confirm = () => q(el, TESTIDS.reactionConfirm)!;
    const minimize = () => click(q(el, TESTIDS.reactionMinimize)!);
    const reopen = () => click(q(el, TESTIDS.reactionEntry)!);
    const counters = () =>
      q(el, TESTIDS.reactionHand)!.querySelectorAll(
        `[data-testid="${TESTIDS.jinnangCard("识破诡计")}"]`,
      );

    expect(banner() === null).toBe(false);
    expect(notice()).toContain(`${engine.players[1].guohao} 用「火烧连营」`);
    expect(notice()).toContain(`受击城 ${cityName}`);
    expect(q(q(el, TESTIDS.reactionHand)!, TESTIDS.jinnangCard("火烧连营"))).toBeNull();
    expect(q(el, TESTIDS.reactionMute)!.textContent).toBe("本回合不再询问");
    expect(q(el, TESTIDS.reactionDecline)!.textContent).toBe("不出");
    expect(confirm().textContent).toBe("出牌");
    expect(confirm().hasAttribute("disabled")).toBe(true);
    const openedSeconds = Number(timer()!.textContent);
    expect(openedSeconds).toBeGreaterThan(0);
    expect(openedSeconds).toBeLessThanOrEqual(4);
    const openedDeadline = useGameStore.getState().reactionDeadlineAt;

    click(counters()[1]);
    expect(confirm().hasAttribute("disabled")).toBe(false);
    click(counters()[1]);
    expect(confirm().hasAttribute("disabled")).toBe(true);
    click(counters()[1]);
    minimize();
    expect(q(el, TESTIDS.reactionHand)).toBeNull();
    expect(banner() === null).toBe(true);
    reopen();
    expect(counters()[0].getAttribute("aria-pressed")).toBe("false");
    expect(counters()[1].getAttribute("aria-pressed")).toBe("true");
    expect(notice()).toContain(`受击城 ${cityName}`);
    expect(Number(timer()!.textContent)).toBeLessThanOrEqual(openedSeconds);
    expect(useGameStore.getState().reactionDeadlineAt).toBe(openedDeadline);

    click(confirm());
    await finishExit(banner, "识破出牌后收窗");
    expect(snap().players[0].jinnangHand).toEqual(["识破诡计", "火烧连营"]);
    const holding = engine
      .findOwner(propertyId)!
      .properties.find((h) => h.propertyId === propertyId)!;
    expect(holding.defense).toBe(30);
  });

  it("城池快查中自动应答横征，识破后恢复快查与原珍宝页的滚动", async () => {
    const { el, engine, plant, snap } = startGame([
      { kind: "giveJinnang", seat: 0, cards: ["识破诡计"] },
      { kind: "giveJinnang", seat: 1, cards: [] },
      { kind: "giveJinnang", seat: 2, cards: [] },
      { kind: "giveJinnang", seat: 3, cards: [] },
    ]);
    const cash = engine.players.map((p) => p.cash);
    plant({ kind: "armPhase", activeIndex: 1 });
    click(q(el, TESTIDS.pileTreasures)!);
    const viewport = el.querySelector<HTMLElement>("aside [data-peek-scroll]")!;
    viewport.scrollTop = 39;
    click(el.querySelector(TESTIDS.city(plantableCityTile(engine).tileIndex))!);
    const city = q(el, SCROLL_TESTIDS.tileDetailScroll)!;
    expect(city.closest("[hidden]")).toBeNull();
    viewport.scrollTop = 23;
    plant({
      kind: "armReaction",
      view: {
        kind: "jinnang",
        cardId: "横征暴敛",
        userSeat: 1,
        targets: { kind: "seat", ids: [0, 2, 3] },
        queriedBySeat: [0],
        windowMs: 30000,
      },
      payload: { kind: "jinnang", userSeat: 1, cardId: "横征暴敛", targets: [] },
    });
    const banner = () => q(el, TESTIDS.reactionBanner);
    expect(q(el, TESTIDS.reactionText)?.textContent).toContain("影响 3 位诸侯");
    expect(city.closest("[hidden]") !== null).toBe(true);
    expect(viewport.scrollTop).toBe(0);
    click(q(q(el, TESTIDS.reactionHand)!, TESTIDS.jinnangCard("识破诡计"))!);
    expect(q(el, TESTIDS.reactionConfirm)!.hasAttribute("disabled")).toBe(false);
    click(q(el, TESTIDS.reactionConfirm)!);
    await finishExit(banner, "横征应答后收窗");
    expect(snap().players.map((p) => p.cash)).toEqual(cash);
    expect(q(el, SCROLL_TESTIDS.tileDetailScroll) === city).toBe(true);
    expect(city.closest("[hidden]")).toBeNull();
    expect(viewport.scrollTop).toBe(23);
    click(q(el, SCROLL_TESTIDS.scrollClose)!);
    expect(q(el, TESTIDS.pileTreasures)?.getAttribute("aria-pressed")).toBe("true");
    expect(viewport.scrollTop).toBe(39);
  });

  // ── ④军情密探目标段两步(react-jinnang-use 例 4 迁入)──
  // 断言面:出牌进目标段(确认钮引导态禁用+候选席位 .candidate 金圈+棋盘 token 呼吸
  // 环节点在场)→点席位选中(.picked,「出」点亮)→再点取消→三点重选→「出」确认打出
  // (目标段收+牌离架)。窥探结算与回收记账归 test/jinnang.test.ts(单测已钉)。
  // 种植:军情密探目标门槛=对方有珍宝(giveTreasure 终态替换,判词单源 planter)。
  it("军情密探:出牌进目标段,点席位选中/再点取消,#417 「出」钮打出", () => {
    const { el, snap } = startGame([
      { kind: "giveTreasure", seat: 1, treasures: [{ id: "gem-1", name: "夜明珠", level: 5 }] },
      { kind: "giveJinnang", seat: 0, cards: ["军情密探"] },
      { kind: "armPhase", activeIndex: 0, turnPhase: "AwaitingJinnang" },
    ]);
    const opt = q(el, TESTIDS.jinnangCard("军情密探"));
    if (opt == null) throw new Error("接线测试:军情密探牌钮缺席(手牌种植断)");
    click(opt);
    click(q(document, TESTIDS.actionbarPlay)!);
    // 目标段:确认钮「选择目标」引导态禁用;候选席位金圈 + 棋盘 token 呼吸环节点在场
    const confirm = () => q(document, TESTIDS.actionbarTarget)!;
    expect(confirm().hasAttribute("disabled")).toBe(true);
    expect(hasClass(q(el, TESTIDS.seat(1))!, "candidate")).toBe(true);
    expect(el.querySelectorAll(".bv-token-target-ring").length).toBeGreaterThan(0);
    // 点席位=选中(.picked 实金停持)→「出」点亮;再点=取消→回禁用
    const selfTarget = () => q(el, TESTIDS.seatTarget(1))!;
    click(selfTarget());
    expect(hasClass(q(el, TESTIDS.seat(1))!, "picked")).toBe(true);
    expect(confirm().hasAttribute("disabled")).toBe(false);
    click(selfTarget());
    expect(hasClass(q(el, TESTIDS.seat(1))!, "picked")).toBe(false);
    expect(confirm().hasAttribute("disabled")).toBe(true);
    // 三点重选 → 「出」确认打出:目标段收、牌离架
    click(selfTarget());
    click(confirm());
    expect(q(document, TESTIDS.actionbarTarget)).toBeNull();
    expect(q(el, TESTIDS.jinnangCard("军情密探"))).toBeNull();
    expect(snap().players[0].jinnangHand).not.toContain("军情密探");
  });
});
