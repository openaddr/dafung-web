import type { PlayerCommand, SeatDecision } from "@dafung/core/protocol/wire";
import { recordAudio } from "./record-audio";
import { seatEventBatch, seatSummary } from "./seat-summary";
// 关键接线:真实组件与控制器验证命令/状态或私密信息通路,不验证几何和演出。
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "bun:test";
// bun 测试进程无 Vite define:GameScreen 全图经 SettingsDialog 触达 version.ts,其
// 模块求值读构建期注入的 __APP_VERSION__——按生产同一值源(package.json CalVer)先行
// 注入,晚绑 import 前生效(模板同款,#1297 波评审备案:留置不还原,无害)。
import { useFxStore } from "@app/fx/fxStore";
import { setAudio } from "@app/fx/audio";
import { setSnapPin } from "@app/fx/catchup";
import { CITY_STRIKE, FX, MARCH, nextFrame, PUBLIC_CARDS } from "@app/fx/timings";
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
import { loadMap } from "@dafung/core/engine/board-loader";
import { applyCityDamage } from "@dafung/core/engine/defense";
import { createDice } from "@dafung/core/engine/dice";
import { applyPlant, type PlantOp } from "@dafung/core/engine/planter";
import { IDBFactory } from "fake-indexeddb";
import type { Window as HappyDomWindow } from "happy-dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import pkg from "../../package.json";
import rawGuanzhongData from "../../packages/core/maps/guanzhong.json";
import { unownedRoute } from "../city-route";
import { installControlledClock } from "./controlled-clock";
import { changeMotion, ensureHappyDom, releaseHappyDom } from "./happy-dom-register";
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
  resync(remainingMs?: number, reconnect?: boolean): void;
  play(...commands: GameCommand[]): void;
};
let newWiringController: (e: GameEngine) => WiringController;

const MAP = loadMap(rawGuanzhongData);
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
function seedPlayingEngine(seats = SEATS): GameEngine {
  const e = new GameEngine(MAP.board, MAP.catalog, createDice(SEED), {
    seats,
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
  setController(c);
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
        targets: {
          kind: "city",
          ids: [cityTile],
          fireWall: { sourceTileIndex: cityTile, ownerSeats: [0], ownTiles: [] },
        },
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
  // happy-dom 不排版，提供标准横屏尺寸以同步棋盘宿主矩阵。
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

    play(...commands: GameCommand[]): void {
      const batches = commands.map((command) => {
        this.e.submitCommand(command);
        return seatEventBatch(this.e, this.mySeat);
      });
      const decision = this.decision();
      this.acceptSeatEvents(
        {
          ...batches.at(-1)!,
          ...decision,
          ...(decision.decisionOptions?.kind === "playJinnang" && {
            decisionDetails: {
              choices: [...decision.decisionOptions.choices],
              roundSkillDraft: null,
            },
          }),
          events: batches.flatMap((batch) => batch.events),
        },
        performance.now(),
      );
      this.sync();
    }
    private decision(): SeatDecision {
      const current = this.e.pendingReaction;
      if (current !== null && reactionQueriesSeat(current.view, this.mySeat))
        return {
          decisionPoint: String(++this.decisionNumber),
          decisionOptions: reactionChoicesForSeat(this.e, this.mySeat),
        };
      if (this.e.turnPhase !== "AwaitingJinnang" || this.e.decisionOwner !== this.mySeat)
        return { decisionPoint: null };
      return {
        decisionPoint: String(++this.decisionNumber),
        decisionOptions: {
          kind: "playJinnang",
          choices: this.e.choicesFor(),
          pendingJinnang: this.e.pendingJinnang,
          pendingSkill: this.e.pendingSkill,
        },
      };
    }
    // 测试侧重灌口(protected sync 的公开面;种植后调)。
    resync(remainingMs?: number, reconnect = false): void {
      if (reconnect) this.fx.resetEventFace();
      const current = this.e.pendingReaction;
      const summary = seatSummary(
        this.e,
        this.mySeat,
        this.decision(),
        current === null
          ? undefined
          : { seq: current.seq, remainingMs: remainingMs ?? current.view.windowMs },
      );
      this.acceptSeatSummary(summary, performance.now(), reconnect);
      this.sync({ reconnect });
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
  (window as unknown as HappyDomWindow).happyDOM.settings.device.prefersReducedMotion =
    "no-preference";
  const gameId = useGameStore.getState().snapshot?.gameId;
  if (root != null) {
    act(() => root!.unmount());
    root = null;
  }
  if (container != null) container.remove();
  container = null;
  setController(null); // registry 换局销毁契约:控制器随例释放,不留活口
  setAudio(null);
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

it("本席可续牌时仍看见冲车亮牌，第一次选牌立即对齐易主和实收并保留草选", async () => {
  const engine = seedPlayingEngine();
  const [start, , target] = unownedRoute(
    engine,
    3,
    ([, , city]) => engine.catalog.get(city.propertyId)!.tier === "县",
  );
  for (const op of [
    { kind: "armPhase", activeIndex: 0, turnPhase: "AwaitingJinnang" },
    { kind: "placePlayer", seat: 0, position: start.index },
    { kind: "giveJinnang", seat: 0, cards: ["冲车", "急行令"] },
    { kind: "giveJinnang", seat: 1, cards: [] },
    { kind: "grantProperty", seat: 1, propertyId: target.propertyId, level: 1 },
    { kind: "setDefense", seat: 1, propertyId: target.propertyId, defense: 1 },
  ] satisfies PlantOp[])
    applyPlant(engine, op);
  const controller = newWiringController(engine);
  setController(controller);
  act(() => controller.resync());
  const el = mount();
  click(q(el, TESTIDS.jinnangToggle)!);
  const cash = () => q(el, TESTIDS.seatCash(0))!.textContent;
  const city = () => el.querySelector(TESTIDS.city(target.index))!.getAttribute("aria-description");
  const before = cash();
  click(q(el, TESTIDS.jinnangCard("冲车"))!);
  const oldConfirm = q(el, TESTIDS.actionbarPlay)!;
  const play = { type: "useJinnang", cardId: "冲车", handIndex: 0 } as const;
  await act(async () => controller.play(play, { ...play, targets: [target.index] }));
  const paid = String(engine.players[0].cash);
  expect(paid).not.toBe(before);
  expect(controller.seatView.jinnang?.canPass).toBe(true);
  expect(cash()).toBe(before);
  await clock.advance(CITY_STRIKE.source(false));
  expect(q(el, TESTIDS.noticeBanner)!.textContent).toContain("冲车");
  expect(city()).toContain("防御 1／40");

  // 冲车已结算。旧确认钮的尾随点击不能在新的决策点变成「结束出牌」。
  click(oldConfirm);
  expect(engine.turnPhase).toBe("AwaitingJinnang");
  const card = () => q(el, TESTIDS.jinnangCard("急行令"))!;
  click(card());
  expect(card().getAttribute("aria-pressed")).toBe("true");
  expect(city()).toContain("魏持有，1 级，防御 40／40");
  expect(cash()).toBe(paid);
  await clock.advance(CITY_STRIKE.card(false));
  expect(controller.seatView.jinnang?.selectedHandIndex).toBe(0);
  expect(cash()).toBe(paid);
});

it.each([
  { cash: 101, remaining: 51, loss: "−50 两", reward: "+55 两" },
  { cash: 1, remaining: 1, loss: "失银 0 两", reward: "+5 两" },
])(
  "手牌展开并减动，静态回执区分都城原主实扣与攻城者实收（原有 $cash 两）",
  async ({ cash, remaining, loss, reward }) => {
    (window as unknown as HappyDomWindow).happyDOM.settings.device.prefersReducedMotion = "reduce";
    const engine = seedPlayingEngine([SEATS[0], { name: "座 2", guohao: "蜀", isBot: false }]);
    const tile = engine.players[1].capitalIndex;
    for (const op of [
      { kind: "armPhase", activeIndex: 0, turnPhase: "AwaitingJinnang" },
      { kind: "giveJinnang", seat: 0, cards: ["冲车", "急行令"] },
      { kind: "giveJinnang", seat: 1, cards: [] },
      { kind: "placePlayer", seat: 0, position: engine.board.at(tile - 2).index },
      { kind: "setCash", seat: 1, cash },
      { kind: "setDefense", seat: 1, propertyId: engine.board.at(tile).propertyId, defense: 1 },
    ] satisfies PlantOp[])
      applyPlant(engine, op);
    const controller = newWiringController(engine);
    setController(controller);
    act(() => controller.resync());
    const el = mount();
    click(q(el, TESTIDS.jinnangToggle)!);
    const play = { type: "useJinnang", cardId: "冲车", handIndex: 0 } as const;
    await act(async () => controller.play(play, { ...play, targets: [tile] }));
    expect(el.querySelector(TESTIDS.city(tile))!.getAttribute("aria-description")).toContain(
      "蜀都城，1 级，防御 0／40",
    );
    expect(q(el, TESTIDS.seatCash(1))!.textContent).toBe(String(remaining));
    const receipt = el.querySelector(
      '.strike-receipt[role="status"]:not([aria-hidden="true"])',
    )!.textContent;
    expect(receipt).toContain("蜀都城");
    expect(receipt).toContain(loss);
    expect(receipt).toContain(`魏 ${reward}`);
  },
);

function openRoundWithIncome() {
  const engine = seedPlayingEngine([SEATS[0], { name: "座 2", guohao: "蜀", isBot: false }]);
  // 已满五技，轮末归账后直接进入本席出牌阶段。
  for (const seat of engine.players.keys())
    for (const skill of ["jixing", "yuli", "zhijin", "delongwangshu", "shengougolei"])
      engine.gainSkill(seat, skill);
  const [start, target] = unownedRoute(engine, 2);
  for (const op of [
    { kind: "grantProperty", seat: 1, propertyId: target.propertyId, level: 1 },
    { kind: "placePlayer", seat: 0, position: start.index },
    { kind: "giveJinnang", seat: 0, cards: ["冲车"] },
    { kind: "giveJinnang", seat: 1, cards: ["识破诡计"] },
    { kind: "armPhase", activeIndex: 1, turnPhase: "AwaitingDecision" },
  ] satisfies PlantOp[])
    applyPlant(engine, op);
  const controller = newWiringController(engine);
  setController(controller);
  act(() => controller.resync());
  const el = mount();
  const sounds = recordAudio();
  act(() => controller.play({ type: "endDecision" }));
  return { controller, el, sounds, target };
}

it.each(["正常出队", "立即草选", "减少动态效果"])(
  "轮首立即可出牌，守城归账与摸牌各响一次（%s）",
  async (stage) => {
    const motion = stage === "减少动态效果" ? "reduce" : "no-preference";
    (window as unknown as HappyDomWindow).happyDOM.settings.device.prefersReducedMotion = motion;
    const { el, sounds } = openRoundWithIncome();
    const card = () => q(el, TESTIDS.jinnangCard("冲车"))!;
    expect(card()).not.toBeNull();
    if (stage === "立即草选") {
      expect(sounds).toEqual([]);
      click(card());
      expect(card().getAttribute("aria-pressed")).toBe("true");
      expect(sounds).toEqual(["coin"]);
    }
    // 出牌入口随收批同步开放，先让这一拍的表现队列出队，再推进计时器。
    await act(() => Promise.resolve());
    if (motion === "reduce") {
      expect(sounds).toEqual(["coin", "jinnangDraw"]);
      expect(useFxStore.getState().handDraw).toBeNull();
    } else {
      expect(sounds).toEqual(["coin"]);
      expect(useFxStore.getState().handDraw).not.toBeNull();
    }
    await clock.advance(MARCH.drawMs / 2);
    expect(sounds).toEqual(["coin", "jinnangDraw"]);
  },
);

it.each(["摸牌尚未出队", "牌数已亮"])(
  "%s时冲车触发其他席的响应窗，立即撤回旧提示",
  async (stage) => {
    const { controller, sounds, target } = openRoundWithIncome();
    if (stage === "牌数已亮") {
      await act(() => Promise.resolve());
      await clock.advance(50);
      expect(useFxStore.getState().handDraw).not.toBeNull();
    }
    const play = { type: "useJinnang", cardId: "冲车", handIndex: 0 } as const;
    await act(async () => controller.play(play, { ...play, targets: [target.index] }));
    expect(controller.seatView.snapshot.turnPhase).toBe("AwaitingReaction");
    expect(useFxStore.getState().handDraw).toBeNull();
    await clock.advance(MARCH.drawMs / 2);
    expect(sounds).toEqual(["coin"]);
  },
);

it.each(["起初减动", "途中减动", "重连"] as const)(
  "单城分奖%s，按同一笔结算响一次，重连和迟到的抵达保持静默",
  async (mode) => {
    if (mode === "起初减动") changeMotion("reduce");
    const engine = seedPlayingEngine();
    applyPlant(engine, { kind: "armPhase", activeIndex: 1 });
    for (const seat of engine.players.keys())
      applyPlant(engine, { kind: "giveJinnang", seat, cards: seat === 1 ? ["投石"] : [] });
    const [{ index, propertyId }] = unownedRoute(
      engine,
      1,
      ([target]) => engine.catalog.get(target.propertyId)!.tier === "县",
    );
    applyPlant(engine, { kind: "grantProperty", seat: 2, propertyId, level: 1 });
    applyCityDamage(engine, engine.players[2], propertyId, 38, engine.players[3]);
    const controller = newWiringController(engine);
    setController(controller);
    act(() => controller.resync());
    const el = mount();
    const sounds = recordAudio();
    const coins = () => sounds.filter((sound) => sound === "coin");
    const play = { type: "useJinnang", cardId: "投石", handIndex: 0 } as const;
    await act(async () => controller.play(play, { ...play, targets: [index] }));
    if (mode !== "起初减动") {
      for (const ms of [
        CITY_STRIKE.source(false),
        CITY_STRIKE.card(false),
        CITY_STRIKE.line(false),
        CITY_STRIKE.breachMs,
        CITY_STRIKE.vacateMs,
        CITY_STRIKE.takeoverMs,
      ])
        await clock.advance(ms);
      const [first, last] = [1, 3].map((seat) => q(document, TESTIDS.cashFly(seat))!);
      const arrive = (coin: Element) => {
        act(() => {
          coin.dispatchEvent(new Event("animationend", { bubbles: true }));
        });
      };
      arrive(first);
      await settle();
      expect(coins()).toHaveLength(0);
      if (mode === "重连") act(() => controller.resync(undefined, true));
      else changeMotion("reduce");
      expect(coins()).toHaveLength(mode === "重连" ? 0 : 1);
      changeMotion("no-preference");
      arrive(last);
    }
    await settle();
    for (const seat of [1, 3]) {
      expect(q(document, TESTIDS.cashFly(seat))).toBeNull();
      expect(q(el, TESTIDS.seatLocate(seat))!.getAttribute("aria-label")).toContain(
        `现金 ${engine.players[seat].cash} 两`,
      );
    }
    expect(coins()).toHaveLength(mode === "重连" ? 0 : 1);
  },
);

function fireWallBattle(leader: "陇" | "梁" | "梁先达到" | "全无主") {
  const engine = seedPlayingEngine();
  applyPlant(engine, { kind: "armPhase", activeIndex: 1 });
  const [source, first, second] = unownedRoute(engine, 3, ([, a, b]) =>
    [a, b].every(({ propertyId }) => engine.catalog.get(propertyId)!.tier === "县"),
  );
  const cards = leader === "全无主" ? ["投石", "火烧连营"] : ["火烧连营"];
  for (const seat of engine.players.keys())
    applyPlant(engine, {
      kind: "giveJinnang",
      seat,
      cards: seat === 1 ? cards : seat === 0 ? ["冲车"] : [],
    });
  for (const [propertyId, defense] of [
    [first.propertyId, 1],
    [second.propertyId, 2],
  ] as const) {
    if (leader === "全无主") continue;
    applyPlant(engine, { kind: "grantProperty", seat: 2, propertyId, level: 1 });
    if (leader === "陇") applyPlant(engine, { kind: "setDefense", seat: 2, propertyId, defense });
    else if (leader === "梁先达到" && propertyId === second.propertyId) {
      applyCityDamage(engine, engine.players[2], propertyId, 20, engine.players[3]);
      applyCityDamage(engine, engine.players[2], propertyId, 18, engine.players[1]);
    } else applyCityDamage(engine, engine.players[2], propertyId, 40 - defense, engine.players[3]);
  }
  const controller = newWiringController(engine);
  setController(controller);
  act(() => controller.resync());
  const el = mount();
  const play = { type: "useJinnang", cardId: "火烧连营", handIndex: 0 } as const;
  const cast = () =>
    act(async () => {
      controller.play(play);
      controller.play({ ...play, targets: [source.index] });
    });
  return { engine, el, cast, controller, source, first, second };
}

it.each(["reduce", "no-preference"] as const)(
  "火烧连营全范围无主仍标出火源，不沿用上次城损或奖励（%s）",
  async (motion) => {
    changeMotion(motion);
    const { engine, el, cast, controller, source, first, second } = fireWallBattle("全无主");
    const stone = { type: "useJinnang", cardId: "投石", handIndex: 0 } as const;
    await act(async () =>
      controller.play(stone, { ...stone, targets: [engine.players[2].capitalIndex] }),
    );
    const aim = async () => {
      await clock.advance(CITY_STRIKE.source(false));
      await clock.advance(CITY_STRIKE.card(false));
      await clock.advance(CITY_STRIKE.line(false));
    };
    if (motion === "no-preference") {
      await aim();
      await act(async () =>
        q(document, TESTIDS.cashFly(1))!.dispatchEvent(
          new Event("animationend", { bubbles: true }),
        ),
      );
    }
    expect(useFxStore.getState().strike.frame?.loss?.origin).toBe("jinnang");
    const cash = engine.players[1].cash;
    await cast();
    if (motion === "no-preference") await aim();
    expect(engine.gameEvents.find((event) => event.kind === "jinnangAnnounced")).toMatchObject({
      fireWall: { sourceTileIndex: source.index, ownerSeats: [] },
      targetTiles: [],
    });
    expect(engine.gameEvents.some((event) => event.kind === "propertyDamaged")).toBe(false);
    expect(useFxStore.getState().strike.frame?.loss).toBeNull();
    await clock.advance(PUBLIC_CARDS.holdMs + PUBLIC_CARDS.exitMs);
    for (const { index: tile } of [source, first, second]) {
      const city = el.querySelector(TESTIDS.city(tile))!.getAttribute("aria-description")!;
      expect(city).toContain("无主");
      expect(city.includes("火源")).toBe(tile === source.index);
      expect(city).not.toContain("火烧连营待结算");
    }
    expect(q(el, TESTIDS.noticeBanner)!.textContent).not.toMatch(/防 −|盾 −|\+\d+ 两/);
    expect(q(el, TESTIDS.seatLocate(1))!.getAttribute("aria-label")).toContain(`现金 ${cash} 两`);
    expect(q(document, TESTIDS.cashFly(1))).toBeNull();
  },
);

it("旁观火烧连营先指向无主火源，再同拍扣防，顶栏城数和定位读数随各城接手逐次更新", async () => {
  const { engine, el, cast, source, first, second } = fireWallBattle("陇");
  const expectCities = (attacker: number, defender: number) => {
    for (const [seat, count] of [
      [1, attacker],
      [2, defender],
    ]) {
      const city = q(el, TESTIDS.seatAttr(seat, "city"))!;
      expect(city.textContent).toBe(`城${count}`);
      expect(city.getAttribute("aria-label")).toBe(`城池 ${count}`);
      expect(q(el, TESTIDS.seatLocate(seat))!.getAttribute("aria-label")).toContain(
        `城池 ${count} 座`,
      );
    }
  };
  const city = (tile: number) =>
    el.querySelector(TESTIDS.city(tile))!.getAttribute("aria-description")!;
  click(q(el, TESTIDS.seatLocate(1))!);
  const located = () =>
    [first.index, second.index].filter((tile) => city(tile).includes("当前所选席位名下城池"));
  const ownership = `${engine.players[2].guohao}→${engine.players[1].guohao}`;
  const history = () => el.querySelector('[aria-label="最近回合播报"]')!.textContent;
  const cash = () => q(el, TESTIDS.seatCash(1))!.textContent;
  const before = cash();
  await cast();
  expect(engine.players[1].properties).toHaveLength(3);
  expectCities(1, 3);
  expect(located()).toEqual([]);
  expect(el.textContent).not.toContain("防 −2");
  expect(el.textContent).not.toContain("防 −1");
  await clock.advance(CITY_STRIKE.source(false));
  expect(q(el, TESTIDS.noticeBanner)!.textContent).toContain("火烧连营");
  expect(city(source.index)).not.toContain("火源");
  await clock.advance(CITY_STRIKE.card(false));
  expect(city(source.index)).toContain("火源");
  expect(city(source.index)).toContain("无主");
  expect(city(source.index)).not.toContain("火烧连营待结算");
  await clock.advance(CITY_STRIKE.line(false) - 1);
  for (const [tile, defense] of [
    [first.index, 1],
    [second.index, 2],
  ]) {
    expect(city(tile)).toContain("火烧连营待结算");
    expect(city(tile)).toContain(`防御 ${defense}／`);
    expect(el.textContent).not.toContain(`防 −${defense}`);
  }
  expect(el.textContent).not.toContain("「火烧连营」生效");
  expect(cash()).toBe(before);
  await clock.advance(1);
  expect(el.textContent).toContain("防 −2");
  expect(el.textContent).toContain("防 −1");
  expect(city(source.index)).toContain("火源");
  for (const tile of [first.index, second.index])
    expect(city(tile)).not.toContain("火烧连营待结算");
  expect(cash()).toBe(before);
  await clock.advance(CITY_STRIKE.breachMs);
  expectCities(1, 3);
  expect(located()).toEqual([]);
  expect(city(first.index)).toContain("防御 0／40");
  expect(el.textContent).not.toContain(ownership);
  await clock.advance(CITY_STRIKE.vacateMs);
  expectCities(2, 2);
  expect(located()).toEqual([first.index]);
  expect(el.textContent).toContain(`${first.name} ${ownership}`);
  expect(el.textContent).not.toContain(`${second.name} ${ownership}`);
  await clock.advance(CITY_STRIKE.takeoverMs);
  expectCities(2, 2);
  await clock.advance(CITY_STRIKE.vacateMs);
  expectCities(3, 1);
  expect(located()).toEqual([first.index, second.index]);
  expect(el.textContent).toContain(`${second.name} ${ownership}`);
  expect(history()).not.toContain("陇 +555 两");
  expect(cash()).toBe(before);
  await clock.advance(CITY_STRIKE.takeoverMs);
  expectCities(3, 1);
  expect(q(el, TESTIDS.seatLocate(1))!.getAttribute("aria-label")).toContain(
    `现金 ${engine.players[1].cash} 两`,
  );
  expect(q(el, TESTIDS.seat(1))!.textContent).toContain("+555 两");
  expect(history()).toContain("陇 +555 两");
  expect(q(el, TESTIDS.noticeBanner)!.textContent).not.toMatch(/累计伤害最高|同分先达到/);
  await act(async () => click(q(el, TESTIDS.topbarOverview)!));
  expect(cash()).toBe(String(engine.players[1].cash));
});

it.each(["减少动态效果", "中途查阅", "逐城易主"] as const)(
  "%s且手牌架展开，陇最后一击、梁接两城，逐城保留实扣与接城原因，按席归账一次",
  async (mode) => {
    if (mode === "减少动态效果")
      (window as unknown as HappyDomWindow).happyDOM.settings.device.prefersReducedMotion =
        "reduce";
    const { engine, el, cast, source, first, second } = fireWallBattle(
      mode === "中途查阅" ? "梁先达到" : "梁",
    );
    click(q(el, TESTIDS.jinnangToggle)!);
    if (mode === "中途查阅") click(el.querySelector(TESTIDS.city(engine.players[0].capitalIndex))!);
    await cast();
    if (mode !== "减少动态效果") {
      await clock.advance(CITY_STRIKE.source(false));
      await clock.advance(CITY_STRIKE.card(false));
      await clock.advance(CITY_STRIKE.line(false));
      expect(q(el, TESTIDS.noticeBanner)!.textContent).not.toContain("梁接城");
      if (mode === "中途查阅") {
        click(el.querySelector(TESTIDS.city(engine.players[1].capitalIndex))!);
        expect(
          el.querySelector(TESTIDS.city(second.index))!.getAttribute("aria-description"),
        ).not.toContain("梁持有");
        await act(async () => click(el.querySelector(TESTIDS.city(second.index))!));
        expect(q(el, SCROLL_TESTIDS.tileDetailDefense)!.textContent).toBe("40/40");
        click(q(el, SCROLL_TESTIDS.scrollClose)!);
      } else {
        await clock.advance(CITY_STRIKE.breachMs);
        for (const tile of [first.index, second.index]) {
          await clock.advance(CITY_STRIKE.vacateMs);
          expect(el.querySelector(TESTIDS.city(tile))!.getAttribute("aria-description")).toContain(
            "梁持有",
          );
          await clock.advance(CITY_STRIKE.takeoverMs);
        }
      }
    }
    expect(q(el, TESTIDS.jinnangToggle)!.getAttribute("aria-pressed")).toBe("true");
    expect(
      q(q(el, TESTIDS.handZone)!, TESTIDS.jinnangCard("冲车"))!.closest("[hidden]"),
    ).toBeNull();
    const receipt = q(el, TESTIDS.noticeBanner)!.textContent!;
    expect(receipt).toContain("陇 · 火烧连营");
    expect(receipt).toContain(`火源${source.name}`);
    expect(receipt).not.toContain(`${source.name} 防`);
    expect(
      el.querySelector(TESTIDS.city(source.index))!.getAttribute("aria-description"),
    ).toContain("无主");
    expect(receipt).toContain(`${first.name} 防 −1 · 梁接城 · 累计伤害最高`);
    if (mode === "中途查阅") {
      expect(receipt).toContain(`${second.name} 防 −2 · 梁接城 · 同分先达到`);
      expect(receipt.match(/. \+\d+ 两/g)).toEqual(["陇 +290 两", "梁 +265 两"]);
    } else {
      expect(receipt).toContain(`${second.name} 防 −2 · 梁接城 · 累计伤害最高`);
      expect(receipt.match(/. \+\d+ 两/g)).toEqual(["陇 +209 两", "梁 +346 两"]);
    }
    expect(useFxStore.getState().cashFlies).toEqual([]);
    for (const tile of [first.index, second.index]) {
      expect(el.querySelector(TESTIDS.city(tile))!.getAttribute("aria-description")).toContain(
        "梁持有，1 级，防御 40／40",
      );
    }
  },
);

it("识破入叠中开启减动直接显示终判，关闭后新行动不等旧牌", async () => {
  const engine = seedPlayingEngine();
  applyPlant(engine, { kind: "armPhase", activeIndex: 1 });
  applyPlant(engine, { kind: "setBot", seat: 2, bot: false });
  for (const seat of engine.players.keys())
    applyPlant(engine, {
      kind: "giveJinnang",
      seat,
      cards: seat === 1 ? ["横征暴敛", "急行令"] : seat === 2 ? ["识破诡计"] : [],
    });
  const controller = newWiringController(engine);
  setController(controller);
  act(() => controller.resync());
  mount();
  await act(async () => {
    controller.play(
      { type: "useJinnang", cardId: "横征暴敛" },
      { type: "respondReaction", seat: 2, use: true, cardId: "识破诡计" },
    );
  });
  expect(engine.pendingReaction).toBeNull();
  expect(controller.fxBusy).toBe(true);
  changeMotion("reduce");
  await settle();
  expect(controller.fxBusy).toBe(false);
  expect(useFxStore.getState().publicCards?.table).toMatchObject({
    root: { seat: 1, cardId: "横征暴敛" },
    responses: [{ seat: 2, cardId: "识破诡计" }],
    stage: "voided",
  });
  changeMotion("no-preference");
  await act(async () => controller.play({ type: "useJinnang", cardId: "急行令" }));
  expect(useFxStore.getState().publicCards?.table).toMatchObject({
    root: { seat: 1, cardId: "急行令" },
  });
});

it.each(["减动分批", "减动合批", "轮末吸附"])(
  "冲车被识破，%s掷骰后收起整叠和终判",
  async (delivery) => {
    const snap = delivery === "轮末吸附";
    if (!snap)
      (window as unknown as HappyDomWindow).happyDOM.settings.device.prefersReducedMotion =
        "reduce";
    const engine = seedPlayingEngine();
    const { tileIndex, propertyId } = plantableCityTile(engine);
    const actor = snap
      ? (engine.roundAnchor + engine.players.length - 1) % engine.players.length
      : 1;
    const arrival = snap ? 3 : tileIndex + 2;
    applyPlant(engine, { kind: "armPhase", activeIndex: actor });
    applyPlant(engine, { kind: "placePlayer", seat: actor, position: arrival - 1 });
    applyPlant(engine, { kind: "pinDice", channel: "march", values: [1] });
    applyPlant(engine, { kind: "grantProperty", seat: 2, propertyId, level: 1 });
    applyPlant(engine, { kind: "setBot", seat: 2, bot: false });
    for (const seat of engine.players.keys())
      applyPlant(engine, {
        kind: "giveJinnang",
        seat,
        cards: seat === actor ? ["冲车"] : seat === 2 ? ["识破诡计"] : [],
      });
    const controller = newWiringController(engine);
    setController(controller);
    act(() => controller.resync());
    const el = mount();
    click(q(el, TESTIDS.jinnangToggle)!);
    const play = { type: "useJinnang", cardId: "冲车", handIndex: 0 } as const;
    const chain: GameCommand[] = [
      play,
      { ...play, targets: [tileIndex] },
      { type: "respondReaction", seat: 2, use: true, cardId: "识破诡计" },
    ];
    const roll = { type: "rollAndMove" } as const;
    const banner = q(el, TESTIDS.noticeBanner)!;
    if (snap) {
      const initial = engine.players[2].cash;
      setSnapPin(true);
      try {
        await act(async () => controller.play(...chain, roll, { type: "endDecision" }));
      } finally {
        setSnapPin(false);
      }
      expect(engine.players[2].cash).toBeGreaterThan(initial);
      expect(q(el, TESTIDS.seatCash(2))!.textContent).toBe(String(engine.players[2].cash));
    } else if (delivery === "减动分批") {
      await act(async () => controller.play(...chain));
      await clock.advance(4200);
      expect(banner.textContent).toContain(engine.board.at(tileIndex).name);
      expect(banner.querySelector(".public-card-table")?.getAttribute("aria-label")).toBe(
        `${engine.players[1].guohao}打出冲车，${engine.players[2].guohao}打出识破诡计，原计作废`,
      );
      await act(async () => controller.play(roll));
    } else {
      await act(async () => controller.play(...chain, roll));
    }
    expect(q(el, TESTIDS.jinnangToggle)?.getAttribute("aria-pressed")).toBe("true");
    expect(useFxStore.getState().marchArrival?.tileIndex).toBe(arrival);
    expect(banner.textContent).not.toMatch(/冲车|识破诡计|作废/);
    await clock.advance(4200);
    expect(banner.textContent).not.toMatch(/冲车|识破诡计|作废/);
  },
);

it.each(["no-preference", "reduce"] as const)(
  "旁观席手牌架展开，寻宝和行军合批仍能读到珍宝品级、原骰和得失（%s）",
  async (motion) => {
    (window as unknown as HappyDomWindow).happyDOM.settings.device.prefersReducedMotion = motion;
    const engine = seedPlayingEngine();
    applyPlant(engine, { kind: "armPhase", activeIndex: 1 });
    applyPlant(engine, { kind: "giveJinnang", seat: 1, cards: ["寻宝"] });
    applyPlant(engine, { kind: "pinDice", channel: "march", values: [1] });
    engine.dice.setRngState(45);
    const controller = newWiringController(engine);
    setController(controller);
    act(() => controller.resync());
    const el = mount();
    click(q(el, TESTIDS.jinnangToggle)!);
    await act(async () => {
      controller.play(
        { type: "useJinnang", cardId: "寻宝", handIndex: 0 },
        { type: "rollAndMove" },
      );
    });
    expect(q(el, TESTIDS.jinnangToggle)?.getAttribute("aria-pressed")).toBe("true");
    const result = () => q(el, TESTIDS.treasureExploration)?.textContent;
    expect(result()).toContain("原骰 6 点");
    expect(result()).toContain("6 级");
    expect(result()).toContain("获得珍宝");
    expect(document.querySelector(".exploration-flight") !== null).toBe(motion === "no-preference");
    await clock.advance(FX.treasureExplorationMs);
    expect(result()).toBeUndefined();
  },
);

it.each(["合批", "分批"])(
  "六席手牌架展开时连续两次得宝，按次揭晓牌面、件数和得印（%s）",
  async (mode) => {
    const engine = seedPlayingEngine([
      ...SEATS,
      { name: "座 5", isBot: true },
      { name: "座 6", isBot: true },
    ]);
    applyPlant(engine, { kind: "armPhase", activeIndex: 1, turnPhase: "AwaitingJinnang" });
    applyPlant(engine, { kind: "giveJinnang", seat: 1, cards: ["寻宝", "寻宝", "急行令"] });
    engine.dice.setRngState(28);
    const controller = newWiringController(engine);
    setController(controller);
    act(() => controller.resync());
    const el = mount();
    click(q(el, TESTIDS.jinnangToggle)!);
    const sounds = recordAudio();
    const land = () =>
      act(() => {
        q(document, TESTIDS.fxSeal("得"))!.dispatchEvent(
          new AnimationEvent("animationend", { animationName: "fx-seal-slam", bubbles: true }),
        );
      });
    const play = { type: "useJinnang", cardId: "寻宝", handIndex: 0 } as const;
    if (mode === "合批") await act(async () => controller.play(play, play));
    else {
      await act(async () => controller.play(play));
      await act(async () => controller.play(play));
    }
    const result = () => q(el, TESTIDS.treasureExploration)?.textContent;
    expect(result()).toContain("青囊书残卷");
    expect(result()).toContain("4 级");
    expect(result()).toContain("原骰 5 点");
    expect(result()).toContain("共 3 件");
    const firstFlight = q(document, TESTIDS.treasureFlight(1))!;
    land();
    expect(sounds.filter((sound) => sound === "stamp")).toHaveLength(1);
    await clock.advance(FX.treasureExplorationMs);
    expect(result()).toContain("蒲扇");
    expect(result()).toContain("共 4 件");
    expect(firstFlight.isConnected).toBe(false);
    expect(q(document, TESTIDS.treasureFlight(1)) !== null).toBe(true);
    land();
    await clock.advance(FX.treasureExplorationMs);
    expect(q(document, TESTIDS.treasureFlight(1)) === null).toBe(true);
    expect(sounds.filter((sound) => sound === "stamp")).toHaveLength(2);
  },
);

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
  setController(controller);
  act(() => controller.resync());
  const el = mount();
  const cityName = engine.board.at(tileIndex).name;
  const marked = el.querySelector(`[data-tile="${tileIndex}"]`);
  expect(marked!.getAttribute("aria-description")).toContain("锦囊目标城，待结算");
  expect(marked!.getAttribute("aria-description")).not.toContain("火烧连营待结算");
  expect(q(el, TESTIDS.reactionText)!.textContent).toContain(`目标城 ${cityName}`);
});

it("本席展开手牌架行军，离开己城前不显示已收到的锦囊", async () => {
  const engine = seedPlayingEngine();
  const [start, own, checkpoint] = unownedRoute(engine, 4);
  for (const op of [
    { kind: "armPhase", activeIndex: 0, turnPhase: "Roll" },
    { kind: "placePlayer", seat: 0, position: start.index },
    { kind: "grantProperty", seat: 0, propertyId: own.propertyId, level: 1 },
    { kind: "grantProperty", seat: 1, propertyId: checkpoint.propertyId, level: 1 },
    { kind: "setBot", seat: 1, bot: false },
    { kind: "giveJinnang", seat: 0, cards: [] },
    { kind: "giveJinnang", seat: 1, cards: ["半路杀出"] },
    { kind: "setJinnangPiles", deck: ["横征暴敛"], discard: [] },
    { kind: "pinDice", channel: "march", values: [3] },
  ] satisfies PlantOp[])
    applyPlant(engine, op);
  const controller = newWiringController(engine);
  setController(controller);
  act(() => controller.resync());
  const el = mount();
  click(q(el, TESTIDS.jinnangToggle)!);
  await act(async () => controller.play({ type: "rollAndMove" }));
  expect(controller.seatView.snapshot.players[0].jinnangHand).toEqual(["横征暴敛"]);
  const count = () => q(el, TESTIDS.jinnangToggle)?.getAttribute("aria-label");
  const card = () => q(el, TESTIDS.jinnangCard("横征暴敛"));
  expect(count()).toContain("0 张");
  expect(card() === null).toBe(true);
  await act(async () => nextFrame());
  await clock.advance(MARCH.maxSegMs);
  expect(count()).toContain("1 张");
  expect(card()).not.toBeNull();
});

it("从待拦检摘要入座时，右栏显示行人和停留城，放行只走余段", async () => {
  const engine = seedPlayingEngine();
  const mover = engine.players[1];
  const [start, , checkpoint, landing] = unownedRoute(engine, 4);
  for (const op of [
    { kind: "armPhase", activeIndex: 1, turnPhase: "Roll" },
    { kind: "placePlayer", seat: 1, position: start.index },
    { kind: "grantProperty", seat: 0, propertyId: checkpoint.propertyId, level: 1 },
    { kind: "giveJinnang", seat: 0, cards: ["半路杀出"] },
    { kind: "pinDice", channel: "march", values: [3] },
  ] satisfies PlantOp[])
    applyPlant(engine, op);
  engine.submitCommand({ type: "rollAndMove" });
  const controller = newWiringController(engine);
  setController(controller);
  act(() => controller.resync());
  const el = mount();
  click(q(el, TESTIDS.reactionMinimize)!);
  const panel = el.querySelector('aside[aria-label="对局操作"]')!;
  const current = panel.querySelector('[aria-label="事件播报"][role="status"]');
  expect(current?.textContent).toContain(mover.guohao);
  expect(current?.textContent).toContain(`暂停于${checkpoint.name}`);
  expect(current?.querySelector('[aria-label="掷骰 3 点"]')).not.toBeNull();
  expect(panel.textContent).not.toContain(`到达${landing.name}`);
  click(q(el, TESTIDS.topbarOverview)!);
  const overview = q(document, TESTIDS.warlordsOverview)!;
  click(overview.querySelector(`[aria-label="查看${mover.guohao}的详情"]`)!);
  expect(overview.textContent).toContain(`当前位于【${checkpoint.name}】`);
  expect(engine.players[1].position).toBe(start.index);
  click(q(overview, TESTIDS.modalClose)!);

  await act(async () => {
    controller.play({ type: "respondReaction", seat: 0, use: false });
    expect(marchStartTile(mover.id)).toBe(checkpoint.index);
  });
  expect(engine.players[1].position).toBe(landing.index);
});

it("目标候选只略过作罢项，缺编号或错域直接报错", () => {
  const seatChoice = { id: "t1", label: "魏", available: true, targetSeat: 1 };
  const cancel = { id: "cancel", label: "作罢", available: true };
  expect(targetCandidates([seatChoice, cancel], "seat").map((choice) => choice.id)).toEqual([1]);
  expect(() => targetCandidates([seatChoice], "city")).toThrow("t1");
  expect(() => targetCandidates([{ ...seatChoice, targetSeat: undefined }], "seat")).toThrow("t1");
});

describe("出牌窗交互链(自 react-jinnang-use 迁入,#1317 批T3)", () => {
  it("响应火烧时按首标签陈列手牌，暂收再打开恢复滚动和焦点，从所选牌位出牌", async () => {
    const hand = ["识破诡计", "火烧连营", "识破诡计"];
    const { el, engine, plant, snap } = startGame([
      { kind: "giveJinnang", seat: 0, cards: hand },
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
    const rack = () => q(el, TESTIDS.reactionHand)!;
    const counters = () =>
      rack().querySelectorAll(`[data-testid="${TESTIDS.jinnangCard("识破诡计")}"]`);

    expect(banner() === null).toBe(false);
    expect(notice()).toContain(`${engine.players[1].guohao} 用「火烧连营」`);
    expect(notice()).toContain(`受击城 ${cityName}`);
    const cards = [...rack().querySelectorAll<HTMLElement>("[data-hand-index]")];
    expect(cards.map((card) => card.dataset.handIndex)).toEqual(["1", "0", "2"]);
    click(q(rack(), TESTIDS.jinnangCard("火烧连营"))!);
    const reading = q(document, TESTIDS.jinnangDetail)!;
    expect(reading.textContent).toContain("本次响应不可用");
    expect(confirm().hasAttribute("disabled")).toBe(true);
    const backToAnswer = q(reading, TESTIDS.reactionEntry);
    if (backToAnswer === null) throw new Error("应答时查阅牌面缺少题头返回入口");
    click(backToAnswer);
    expect(q(document, TESTIDS.jinnangDetail)).toBeNull();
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
    const viewport = rack().closest<HTMLElement>("[data-peek-scroll]")!;
    (counters()[1] as HTMLButtonElement).focus();
    viewport.scrollTop = 63;
    (q(el, TESTIDS.reactionMinimize) as HTMLButtonElement).focus();
    minimize();
    expect(q(el, TESTIDS.reactionHand)).toBeNull();
    expect(banner() === null).toBe(true);
    reopen();
    expect(viewport.scrollTop).toBe(63);
    expect(document.activeElement === counters()[1]).toBe(true);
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
    expect(q(el, TESTIDS.reactionText)?.textContent).toContain("影响 3 位玩家");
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

  it("军情密探从席位草选和撤销时同步沙盘，点确定才出牌", () => {
    const { el, snap } = startGame([
      { kind: "giveTreasure", seat: 1, treasures: [{ id: "gem-1", name: "夜明珠", level: 5 }] },
      { kind: "giveJinnang", seat: 0, cards: ["军情密探"] },
      { kind: "armPhase", activeIndex: 0, turnPhase: "AwaitingJinnang" },
    ]);
    click(q(el, TESTIDS.jinnangToggle)!);
    const opt = q(el, TESTIDS.jinnangCard("军情密探"));
    if (opt == null) throw new Error("接线测试:军情密探牌钮缺席(手牌种植断)");
    click(opt);
    click(q(document, TESTIDS.actionbarPlay)!);
    const confirm = () => q(document, TESTIDS.actionbarTarget)!;
    const seatTarget = q(el, TESTIDS.seatTarget(1))!;
    const pawnTarget = () => q(el, TESTIDS.pawnTarget(snap().players[1].id))!;
    expect(confirm().hasAttribute("disabled")).toBe(true);
    expect(pawnTarget().getAttribute("aria-pressed")).toBe("false");
    click(seatTarget);
    expect(pawnTarget().getAttribute("aria-pressed")).toBe("true");
    expect(confirm().hasAttribute("disabled")).toBe(false);
    click(seatTarget);
    expect(pawnTarget().getAttribute("aria-pressed")).toBe("false");
    expect(confirm().hasAttribute("disabled")).toBe(true);
    click(seatTarget);
    click(confirm());
    expect(q(document, TESTIDS.actionbarTarget)).toBeNull();
    expect(q(el, TESTIDS.jinnangCard("军情密探"))).toBeNull();
    expect(snap().players[0].jinnangHand).not.toContain("军情密探");
  });
});
