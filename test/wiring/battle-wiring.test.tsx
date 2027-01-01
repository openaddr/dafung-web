import type { PlayerCommand, SeatDecision } from "@dafung/core/protocol/wire";
import { recordAudio } from "./record-audio";
import { compactStrike, measureStrikeBoard } from "./city-plaque";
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
import { useFxStore } from "@app/fx/fxStore";
import { setAudio } from "@app/fx/audio";
import { setSnapPin } from "@app/fx/catchup";
import {
  CITY_STRIKE,
  FX,
  LAG,
  MARCH,
  nextFrame,
  PUBLIC_CARDS,
  setCatchupScale,
} from "@app/fx/timings";
import { marchStartTile } from "@app/fx/useMarch";
import { targetCandidates } from "@dafung/core/protocol/target-selection";
import { TESTIDS } from "@app/screens/game/testids";
import { SCROLL_TESTIDS } from "@app/screens/game/scroll/testids";
import { useGameStore } from "@app/store/gameStore";
import { useNetStore } from "@app/store/netStore";
import type { GameEngine, GameCommand } from "@dafung/core/engine/authority";
import { applyCityDamage } from "@dafung/core/engine/defense";
import {
  applyPlant,
  armFirstTrend,
  armLanding,
  armNextTrend,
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
  type PlantOp,
} from "@dafung/core/engine/planter";
import type { Window as HappyDomWindow } from "happy-dom";
import { act } from "react";
import { MAP } from "../../scripts/engine-helpers";
import { click, matchScreenHost, q, SEATS, seedPlayingEngine } from "./match-screen";
import { takeTreasures } from "../treasure-deck";
import { grantIncomeCity, landActiveAt, unownedRoute } from "../city-route";
import { finishRound, finishTurnAndDraft } from "../turn-end";
import { answerRoundSkillDraft } from "../round-skill-answers";
import { installControlledClock } from "./controlled-clock";
import { changeMotion, ensureGameDom, releaseHappyDom } from "./happy-dom-register";
import { withIndexedDb } from "../infra/indexed-db";

aroundEach(withIndexedDb);

// 这里只引用模块类型，实际加载推迟到测试 DOM 就绪后。
type GameScreenModule = typeof import("@app/screens/game/GameScreen");
type GameControllerClass = import("@app/controllers/controller").GameController;
let GameScreen: GameScreenModule["GameScreen"];

/** 接线控制器面(GameController 生产基类的最小子型 + resync 测试口;构造见 beforeAll)。 */
type WiringController = GameControllerClass & {
  resync(remainingMs?: number, reconnect?: boolean): void;
  play(...commands: GameCommand[]): void;
};
let newWiringController: (e: GameEngine) => WiringController;

const screen = matchScreenHost();
let clock: ReturnType<typeof installControlledClock>;

function mountBattle(engine: GameEngine, content = <GameScreen />) {
  return screen.mountPlaying(engine, newWiringController(engine), content);
}

function strikeReadings(el: ParentNode, tile: number) {
  return [...el.querySelectorAll(`[data-strike-tile="${tile}"]`)].map((mark) => mark.textContent);
}

function siegeTargets(el: ParentNode) {
  return [...el.querySelectorAll("[data-siege-target]")].map((mark) =>
    Number(mark.getAttribute("data-siege-target")),
  );
}

function startGame(ops: PlantOp[] = [], seats = SEATS) {
  const engine = seedPlayingEngine(seats);
  for (const op of ops) applyPlant(engine, op);
  return mountBattle(engine);
}

/** 异步更新:弹层壳底件挂载拍有 RO 测量态更新,回调在 act 外落会刷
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
  ensureGameDom();
  // 安装 document 后再加载 Base UI 消费链与 controller 图。
  const screenMod = await import("@app/screens/game/GameScreen");
  const ctrlMod = await import("@app/controllers/controller");
  GameScreen = screenMod.GameScreen;
  // 接线测试通过进程内引擎执行命令，再同步本席视图。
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
      this.acceptSeatEvents(
        {
          ...batches.at(-1)!,
          ...this.decision(),
          events: batches.flatMap((batch) => batch.events),
        },
        performance.now(),
      );
      this.sync();
    }
    private decision(remainingMs?: number): SeatDecision {
      if (this.e.turnPhase !== "AwaitingJinnang" || this.e.decisionOwner !== this.mySeat)
        return reactionFrame(this.e, this.mySeat, remainingMs);
      return {
        decisionPoint: String(++this.decisionNumber),
        decisionOptions: { kind: "playJinnang" },
      };
    }
    // 测试侧重灌口(protected sync 的公开面;种植后调)。
    resync(remainingMs?: number, reconnect = false): void {
      if (reconnect) this.fx.resetEventFace();
      const summary = seatSummary(this.e, this.mySeat, this.decision(remainingMs));
      this.acceptSeatSummary(summary, performance.now(), reconnect);
      this.sync({ reconnect });
    }
  }
  newWiringController = (e) => new WiringControllerImpl(e);
});

beforeEach(() => {
  screen.resetStores();
  // 离开己城时按棋子动画的实际进度揭牌，文档时间线要和定时器一起推进。
  clock = installControlledClock({ monotonic: true });
});

afterEach(async () => {
  await settle();
  (window as unknown as HappyDomWindow).happyDOM.settings.device.prefersReducedMotion =
    "no-preference";
  screen.cleanup();
  setCatchupScale(1);
  setAudio(null);
  clock.restore();
});

afterAll(async () => {
  // 排干 React 调度器余拍:release 后再触发会在无 window 环境抛
  // 「window is not defined」——window 还在时让完这一拍再拆 happy-dom。
  await Bun.sleep(0);
  await releaseHappyDom();
});

it.each([6, 8])("%d 席换到末席才跟随，手动回看首席后到账和翻页不抢位置", async (count) => {
  const seats = Array.from({ length: count }, (_, i) => ({ name: `座 ${i + 1}`, isBot: i !== 0 }));
  const { el, plant } = startGame([{ kind: "armPhase", activeIndex: 0, turnPhase: "Roll" }], seats);
  const rail = q(el, TESTIDS.seatRail)!;
  // happy-dom 不排版，提供恰有一席在屏外的滚动范围。
  Object.defineProperties(rail, {
    clientHeight: { value: count === 8 ? 288 : 200 },
    scrollHeight: { value: count === 8 ? 329 : 240 },
  });
  plant({ kind: "armPhase", activeIndex: count - 1 });
  expect(rail.scrollTop).toBeGreaterThan(0);
  rail.scrollTop = 0;
  click(q(el, TESTIDS.seatLocate(0))!);
  plant({ kind: "setCash", seat: count - 1, cash: 123456 });
  expect(q(el, TESTIDS.seatLocate(count - 1))!.getAttribute("aria-label")).toContain("123456");
  expect(rail.scrollTop).toBe(0);
  click(q(el, TESTIDS.pileTreasures)!);
  await settle();
  expect(rail.scrollTop).toBe(0);
  // 首席在手势回弹途中仍露出大半，切到它时也应带入完整一行。
  rail.scrollTop = count === 8 ? 12 : rail.scrollHeight - rail.clientHeight;
  plant({ kind: "armPhase", activeIndex: 0 });
  expect(rail.scrollTop).toBe(0);
  await settle();
});

/** happy-dom 只给出两行可见范围，沙盘没有可用空位。 */
function twoRowRail(el: Element) {
  const rail = q(el, TESTIDS.seatRail)!;
  Object.defineProperties(rail, {
    clientHeight: { value: 80 },
    scrollHeight: { value: 40 * rail.childElementCount },
  });
  const scroll = (top: number) =>
    act(() => {
      rail.scrollTop = top;
      rail.dispatchEvent(new Event("scroll"));
    });
  const signs = (edge: string) =>
    [...rail.parentElement!.querySelectorAll<HTMLElement>(`[data-seat-edge="${edge}"]`)]
      .filter((sign) => !sign.closest("[hidden]"))
      .map((sign) => [sign.dataset.role, sign.textContent]);
  return { rail, scroll, signs };
}

it("八席只露两行，拦检城主与行军者同端时待答在前，分处两端时随原席交接", () => {
  const engine = seedPlayingEngine(
    Array.from({ length: 8 }, (_, i) => ({ name: `座 ${i + 1}`, isBot: i !== 0 && i !== 6 })),
  );
  const [start, city] = unownedRoute(engine, 3);
  armPhase(engine, { activeIndex: 2, turnPhase: "Roll" });
  placePlayer(engine, 2, start.index);
  grantProperty(engine, 6, city.propertyId, 1);
  giveJinnang(engine, 6, ["半路杀出"]);
  pinDice(engine, "march", [2]);
  expect(engine.submitCommand({ type: "rollAndMove" })).toBeUndefined();
  expect(engine.pendingReaction?.view.kind).toBe("march");
  const { el, controller } = mountBattle(engine);
  const { rail, scroll, signs } = twoRowRail(el);
  const inspection = ["inspection", engine.players[6].guohao];
  const visitor = ["turn", engine.players[2].guohao];
  scroll(0);
  expect(signs("below")).toEqual([inspection, visitor]);
  scroll(180);
  expect(signs("above")).toEqual([visitor]);
  expect(signs("below")).toEqual([inspection]);
  scroll(200);
  expect(signs("below")).toEqual([]);
  expect(q(el, TESTIDS.seatLocate(6))!.getAttribute("aria-current")).toBe("true");
  scroll(180);
  expect(engine.submitCommand({ type: "respondReaction", seat: 6, use: false })).toBeUndefined();
  act(() => controller.resync(undefined, true));
  expect(rail.scrollTop).toBe(180);
  expect(signs("below")).toEqual([]);
  expect(signs("above")).toEqual([["action", engine.players[2].guohao]]);
  // 断线间已经交棒，摘要和连接恢复同拍到达。只换上沿的国号。
  act(() => useNetStore.getState().setConnection("calibrating"));
  expect(engine.submitCommand({ type: "endDecision" })).toBeUndefined();
  act(() => {
    controller.resync(undefined, true);
    useNetStore.getState().setConnection("open");
  });
  expect(rail.scrollTop).toBe(180);
  expect(signs("above")).toEqual([["action", engine.players[3].guohao]]);
});

it("六席识破同时问首末两席，暂收仅本席保留待答，截止未收窗也撤下", async () => {
  const { el, engine, writeEngine } = startGame(
    [
      { kind: "armPhase", activeIndex: 4, turnPhase: "AwaitingJinnang" },
      { kind: "giveJinnang", seat: 4, cards: ["横征暴敛"] },
      { kind: "giveJinnang", seat: 0, cards: ["识破诡计"] },
      { kind: "giveJinnang", seat: 5, cards: ["识破诡计"] },
    ],
    [...SEATS, { name: "座 5", isBot: false }, { name: "座 6", isBot: false }],
  );
  const { rail, scroll, signs } = twoRowRail(el);
  scroll(80);
  writeEngine((g) => {
    expect(g.submitCommand({ type: "useJinnang", cardId: "横征暴敛" })).toBeUndefined();
  }, 100);
  click(q(el, TESTIDS.reactionMinimize)!);
  expect(signs("above")).toEqual([["reply", engine.players[0].guohao]]);
  expect(signs("below")).toEqual([["turn", engine.players[4].guohao]]);
  await clock.advance(100);
  expect(engine.pendingReaction).not.toBeNull();
  expect(signs("above")).toEqual([]);
  expect(rail.scrollTop).toBe(80);
});

it.each(["急行令", "净化"])("冲车后续选%s，按原牌或妙计草选时立即对齐易主和实收", async (next) => {
  const engine = seedPlayingEngine();
  const [start, , target] = unownedRoute(
    engine,
    3,
    ([, , city]) => engine.catalog.get(city.propertyId)!.tier === "县",
  );
  for (const op of [
    { kind: "armPhase", activeIndex: 0, turnPhase: "AwaitingJinnang", round: 13 },
    { kind: "armStratagem", cardId: "急行令" },
    { kind: "placePlayer", seat: 0, position: start.index },
    { kind: "giveJinnang", seat: 0, cards: ["冲车", next] },
    { kind: "giveJinnang", seat: 1, cards: [] },
    { kind: "grantProperty", seat: 1, propertyId: target.propertyId, level: 1 },
    { kind: "setDefense", seat: 1, propertyId: target.propertyId, defense: 1 },
  ] satisfies PlantOp[])
    applyPlant(engine, op);
  const { controller, el } = mountBattle(engine);
  click(q(el, TESTIDS.jinnangToggle)!);
  const cash = () => q(el, TESTIDS.seatCash(0))!.textContent;
  const city = () => el.querySelector(TESTIDS.city(target.index))!.getAttribute("aria-description");
  const handover = `刚由${engine.players[1].guohao}转交魏`;
  const before = cash();
  click(q(el, TESTIDS.jinnangCard("冲车"))!);
  const oldConfirm = q(el, TESTIDS.actionbarPlay)!;
  const play = { type: "useJinnang", cardId: "冲车", handIndex: 0 } as const;
  await act(async () => controller.play(play, { ...play, targets: [target.index] }));
  const paid = String(engine.players[0].cash);
  expect(paid).not.toBe(before);
  expect(controller.seatView.jinnang?.canPass).toBe(true);
  expect(cash()).toBe(before);
  await clock.advance(CITY_STRIKE.source(false, "冲车"));
  expect(q(el, TESTIDS.noticeBanner)!.textContent).toContain("冲车");
  expect(city()).toContain("防御 1／40");
  expect(city()).not.toContain(handover);

  // 冲车已结算。旧确认钮的尾随点击不能在新的决策点变成「结束出牌」。
  click(oldConfirm);
  expect(engine.turnPhase).toBe("AwaitingJinnang");
  const card = () => q(el, TESTIDS.jinnangCard(next))!;
  click(card());
  if (next === "净化") {
    expect(cash()).toBe(before);
    click(q(el, TESTIDS.stratagemToggle)!);
  }
  expect(card().getAttribute("aria-pressed")).toBe("true");
  expect(city()).toContain("魏持有，1 级，防御 40／40");
  expect(city()).toContain(handover);
  expect(q(el, TESTIDS.jinnangToggle)!.getAttribute("aria-selected")).toBe("true");
  expect(cash()).toBe(paid);
  await clock.advance(CITY_STRIKE.card(false, "冲车"));
  expect(controller.seatView.jinnang?.selectedHandIndex).toBe(0);
  expect(cash()).toBe(paid);
  if (next === "急行令") act(() => controller.resync(undefined, true));
  else await clock.advance(CITY_STRIKE.readoutMs);
  expect(city()).not.toContain(handover);
  expect(city()).toContain("魏持有，1 级，防御 40／40");
});

it("同城连打布防，续选和切换减动提前揭晓的两次实增各响一次", async () => {
  const { controller, engine, el } = startGame([
    { kind: "armPhase", activeIndex: 0, turnPhase: "AwaitingJinnang" },
    { kind: "giveJinnang", seat: 0, cards: ["布防", "布防", "投石"] },
  ]);
  const sounds = recordAudio();
  const card = { type: "useJinnang", cardId: "布防", handIndex: 0 } as const;
  const targets = [engine.players[0].capitalIndex];
  const fortify = () => act(async () => controller.play(card, { ...card, targets }));
  click(q(el, TESTIDS.jinnangToggle)!);
  click(q(el, TESTIDS.jinnangCard("布防"))!);
  await fortify();
  expect(sounds).toEqual([]);
  click(q(el, TESTIDS.jinnangCard("布防"))!);
  expect(sounds).toEqual(["fortify"]);
  await fortify();
  changeMotion("reduce");
  expect(sounds).toEqual(["fortify", "fortify"]);
  changeMotion("no-preference");
  await clock.advance(CITY_STRIKE.readoutMs);
  expect(sounds).toEqual(["fortify", "fortify"]);
});

it("坚壁清野下增援他城只补最后一点，减动与归座快查都保留出牌席和原城主", async () => {
  using _size = measureStrikeBoard();
  changeMotion("reduce");
  const engine = seedPlayingEngine(SEATS, 85);
  const { index, propertyId } = engine.board.at(1);
  for (const op of [
    { kind: "armPhase", round: 8 },
    { kind: "armFirstTrend", name: "坚壁清野" },
    { kind: "giveJinnang", seat: 1, cards: [] },
    { kind: "grantProperty", seat: 1, propertyId, level: 3 },
    { kind: "setDefense", seat: 1, propertyId, defense: 19 },
  ] satisfies PlantOp[])
    applyPlant(engine, op);
  engine.endTurn();
  applyPlant(engine, { kind: "giveJinnang", seat: 2, cards: ["增援", "急行令"] });
  const { controller, el } = mountBattle(engine);
  click(q(el, TESTIDS.pileSkills)!);
  const card = { type: "useJinnang", cardId: "增援", handIndex: 0 } as const;
  await act(async () => controller.play(card, { ...card, targets: [index] }));
  const [owner, actor] = engine.players.slice(1, 3).map((player) => player.guohao);
  expect(strikeReadings(el, index)).toEqual([`${owner}防 20（+1）`]);
  const history = () => q(el, SCROLL_TESTIDS.tileDetailScroll)!.textContent;
  click(el.querySelector(TESTIDS.city(index))!);
  expect(history()).toContain(`${actor} · 增援${owner} · 防 19→20`);
  act(() => controller.resync(undefined, true));
  expect(history()).toContain(`${actor} · 增援${owner} · 防 19→20`);
  expect(strikeReadings(el, index)).toEqual([]);
});

it("冲车耗尽咸阳的盾再击穿，原主降级后仍损失一点防御，接着攻击残防晋阳只计实扣", async () => {
  using _size = measureStrikeBoard();
  const engine = seedPlayingEngine(SEATS, 85);
  const { index, propertyId } = engine.board.at(1);
  const jinyang = engine.board.at(2);
  for (const op of [
    { kind: "armPhase", activeIndex: 1, turnPhase: "AwaitingJinnang" },
    { kind: "grantProperty", seat: 1, propertyId, level: 3 },
    { kind: "setDefense", seat: 1, propertyId, defense: 2 },
    { kind: "grantProperty", seat: 1, propertyId: jinyang.propertyId, level: 1 },
    { kind: "giveJinnang", seat: 1, cards: ["布防"] },
  ] satisfies PlantOp[])
    applyPlant(engine, op);
  applyCityDamage(engine, engine.players[1], jinyang.propertyId, 24, engine.players[2]);
  applyCityDamage(engine, engine.players[1], jinyang.propertyId, 14, engine.players[0]);
  const shield = { type: "useJinnang", cardId: "布防", handIndex: 0 } as const;
  engine.submitCommand(shield);
  engine.submitCommand({ ...shield, targets: [index] });
  applyPlant(engine, { kind: "armPhase", activeIndex: 0, turnPhase: "AwaitingJinnang" });
  applyPlant(engine, { kind: "placePlayer", seat: 0, position: index + 2 });
  applyPlant(engine, { kind: "placePlayer", seat: 2, position: index + 2 });
  applyPlant(engine, { kind: "giveJinnang", seat: 0, cards: ["冲车", "冲车", "急行令"] });
  const { controller, el } = mountBattle(engine);
  const play = { type: "useJinnang", cardId: "冲车", handIndex: 0 } as const;
  const city = () => el.querySelector(TESTIDS.city(index))!.getAttribute("aria-description");
  const owner = engine.players[1].guohao;
  const source = () =>
    [...el.querySelectorAll("[data-token-player][data-card-source]")].map((pawn) =>
      pawn.getAttribute("data-token-player"),
    );
  await act(async () => controller.play(play, { ...play, targets: [index] }));
  expect(city()).toContain(`${owner}持有，3 级，防御 2／20，护盾 6`);
  expect(city()).not.toContain("扣盾");
  expect(source()).toEqual([engine.players[0].id]);
  await clock.advance(CITY_STRIKE.source(false, "冲车"));
  expect(q(el, TESTIDS.noticeBanner)!.textContent).toContain("冲车");
  expect(source()).toEqual([]);
  expect(siegeTargets(el)).toEqual([]);
  await clock.advance(CITY_STRIKE.card(false, "冲车"));
  expect(siegeTargets(el)).toEqual([index]);
  await clock.advance(CITY_STRIKE.line(false, "冲车") - 1);
  expect(city()).toContain("防御 2／20，护盾 6");
  expect(el.querySelector(".fx-city-shield")).toBeNull();
  await clock.advance(1);
  expect(siegeTargets(el)).toEqual([]);
  expect(strikeReadings(el, index)).toEqual(["−6"]);
  expect(compactStrike(el, index)).toContain("−6");
  expect(city()).toContain("防御 2／20，护盾 0");
  expect(city()).toContain("扣盾 6 点");
  expect(city()).not.toContain("扣防");
  const ram = el.querySelector(".fx-city-ram");
  expect(ram).not.toBeNull();
  expect(el.querySelector(".fx-city-shield")).not.toBeNull();
  await clock.advance(CITY_STRIKE.barMs);
  expect(el.querySelector(".fx-city-ram") === ram).toBe(true);
  expect(el.querySelectorAll(".fx-city-gate")).toHaveLength(1);
  expect(city()).toContain("3 级，防御 0／20");
  expect(strikeReadings(el, index)).toEqual(["−6−3"]);
  await clock.advance(CITY_STRIKE.breachMs);
  expect(city()).toContain(`${owner}持有，2 级，防御 0／30`);
  await clock.advance(CITY_STRIKE.levelMs);
  expect(city()).toContain(`${owner}持有，2 级，防御 29／30`);
  expect(city()).toContain("扣盾 6 点，扣防 3 点");
  expect(strikeReadings(el, index)).toEqual(["−6−3"]);
  await act(async () => click(q(el, TESTIDS.jinnangToggle)!));
  await act(async () => click(q(el, TESTIDS.jinnangCard("冲车"))!));
  expect(controller.seatView.jinnang?.selectedHandIndex).toBe(0);
  expect(city()).not.toContain("扣盾");
  expect(strikeReadings(el, index)).toEqual([]);
  await act(async () => controller.play(play, { ...play, targets: [jinyang.index] }));
  await clock.advance(CITY_STRIKE.source(true, "冲车"));
  await clock.advance(CITY_STRIKE.card(true, "冲车"));
  expect(siegeTargets(el)).toEqual([jinyang.index]);
  await clock.advance(CITY_STRIKE.line(true, "冲车"));
  expect(strikeReadings(el, jinyang.index)).toEqual(["魏→−2"]);
  await clock.advance(CITY_STRIKE.breachMs);
  expect(compactStrike(el, jinyang.index)).toContain(owner);
  expect(compactStrike(el, jinyang.index)).not.toMatch(/24|16/);
  expect(strikeReadings(el, jinyang.index)).toEqual([owner]);
  await clock.advance(CITY_STRIKE.vacateMs);
  const comparison = `${engine.players[2].guohao}24魏16`;
  expect(compactStrike(el, jinyang.index)).toContain(comparison);
  expect(strikeReadings(el, jinyang.index)).toEqual([`${owner}→${comparison}`]);
});

function attackYouzhou(
  cardId: "冲车" | "投石",
  prepare: (engine: GameEngine, propertyId: string, index: number) => void,
) {
  const seats = ["赵", "幽", "益", "吴", "蜀", "魏"].map((guohao, i) => ({
    name: `座 ${i + 1}`,
    guohao,
    isBot: i !== 0,
  }));
  const engine = seedPlayingEngine(seats, 173);
  const { index, propertyId } = engine.board.at(3);
  applyPlant(engine, { kind: "grantProperty", seat: 1, propertyId, level: 3 });
  prepare(engine, propertyId, index);
  applyPlant(engine, { kind: "armPhase", activeIndex: 0, turnPhase: "AwaitingJinnang" });
  applyPlant(engine, { kind: "placePlayer", seat: 0, position: index - 1 });
  applyPlant(engine, { kind: "giveJinnang", seat: 0, cards: [cardId, "急行令"] });
  applyPlant(engine, { kind: "giveJinnang", seat: 1, cards: [] });
  const { controller, el } = mountBattle(engine);
  click(q(el, TESTIDS.jinnangToggle)!);
  const before = engine.players[0].cash;
  const cash = () => q(el, TESTIDS.seatLocate(0))!.getAttribute("aria-label");
  const city = () => el.querySelector(TESTIDS.city(index))!.getAttribute("aria-description")!;
  const play = { type: "useJinnang", cardId, handIndex: 0 } as const;
  const launch = async () => {
    await act(async () => controller.play(play, { ...play, targets: [index] }));
    await clock.advance(CITY_STRIKE.source(true, cardId));
    await clock.advance(CITY_STRIKE.card(true, cardId));
  };
  return { el, index, cash, city, before, launch };
}

it.each([
  { cardId: "冲车", left: 3, lost: 9 },
  { cardId: "投石", left: 9, lost: 3 },
] as const)("$cardId 在途接选，只退盾不发奖", async ({ cardId, left, lost }) => {
  using _size = measureStrikeBoard();
  const { el, index, cash, city, before, launch } = attackYouzhou(cardId, (engine, _, tile) => {
    applyPlant(engine, { kind: "armPhase", activeIndex: 1, turnPhase: "AwaitingJinnang" });
    applyPlant(engine, { kind: "giveJinnang", seat: 1, cards: ["布防", "布防"] });
    const shield = { type: "useJinnang", cardId: "布防", handIndex: 0 } as const;
    for (let i = 0; i < 2; i++) {
      engine.submitCommand(shield);
      engine.submitCommand({ ...shield, targets: [tile] });
    }
  });
  const sounds = recordAudio();
  await launch();
  const approach = cardId === "冲车" ? "ramRoll" : "stoneFlight";
  expect(sounds).toEqual([approach]);
  expect(siegeTargets(el)).toEqual([index]);
  await act(async () => click(q(el, TESTIDS.jinnangCard("急行令"))!));
  expect(q(el, TESTIDS.jinnangCard("急行令"))!.getAttribute("aria-pressed")).toBe("true");
  expect(siegeTargets(el)).toEqual([]);
  await clock.advance(CITY_STRIKE.line(true, cardId));
  expect(city()).toContain(`防御 20／20，护盾 ${left}`);
  expect(sounds).toEqual([approach, "shieldHit"]);
  expect(el.querySelectorAll(".fx-city-shield")).toHaveLength(1);
  expect(el.querySelectorAll(".fx-city-gate")).toHaveLength(0);
  expect(q(document, TESTIDS.cashFly(0))).toBeNull();
  expect(cash()).toContain(`现金 ${before} 两`);
  click(el.querySelector(TESTIDS.city(index))!);
  expect(q(el, SCROLL_TESTIDS.tileDetailScroll)!.textContent).toContain(
    `盾 12→${left} · 扣盾 ${lost} 点`,
  );
});

it.each([
  { defense: 8, saved: true, reward: 35 },
  { defense: 10, saved: false, reward: 45 },
  { defense: 1, saved: true, reward: 0 },
])(
  "冲车命中 $defense 防的幽州，按本击揭晓空城计和实收，旧火仍在",
  async ({ defense, saved, reward }) => {
    using _size = measureStrikeBoard();
    let capital: number;
    const { el, index, cash, city, before, launch } = attackYouzhou("冲车", (engine, id, tile) => {
      applyPlant(engine, { kind: "armPhase", activeIndex: 2, turnPhase: "AwaitingJinnang" });
      applyPlant(engine, { kind: "placePlayer", seat: 2, position: tile });
      engine.gainSkill(2, "huogong");
      const fire = { type: "useSkill", skillId: "huogong" } as const;
      engine.submitCommand(fire);
      engine.submitCommand({ ...fire, targets: [tile] });
      applyPlant(engine, { kind: "setDefense", seat: 1, propertyId: id, defense });
      // 都城也有同拍到期的旧火。冲车尚在途中，不能从另一城先看出空城计是否消耗。
      capital = engine.players[1].capitalIndex;
      armPhase(engine, { activeIndex: 3, turnPhase: "AwaitingJinnang" });
      placePlayer(engine, 3, capital);
      engine.gainSkill(3, "huogong");
      engine.submitCommand(fire);
      engine.submitCommand({ ...fire, targets: [capital] });
      applyPlant(engine, {
        kind: "setDefense",
        seat: 1,
        propertyId: engine.board.at(capital).propertyId,
        defense: 1,
      });
      engine.gainSkill(1, "kongchengji");
      if (defense === 1) engine.gainSkill(1, "caochuanjiejian");
    });
    const other = () => el.querySelector(TESTIDS.city(capital))!.getAttribute("aria-description");
    const beforeImpact = defense === 1 ? "下次燃烧可能破防" : "下次燃烧仍有空城计保城机会";
    const sounds = recordAudio();
    expect(other()).toContain(beforeImpact);
    if (defense === 1) expect(city()).toContain("下次燃烧仍有空城计保城机会");
    await launch();
    await clock.advance(CITY_STRIKE.line(true, "冲车") - 1);
    expect(sounds).toEqual(reward === 0 ? [] : ["ramRoll"]);
    expect(city()).toContain(`防御 ${defense}／20`);
    expect(city()).not.toContain("空城计");
    expect(city()).not.toContain("下次燃烧可能破防");
    expect(other()).toContain(beforeImpact);
    expect(el.querySelectorAll(".fx-city-gate")).toHaveLength(0);
    await clock.advance(1);
    expect(city()).toContain("幽持有，3 级，防御 1／20");
    expect(city()).toContain("燃烧剩余 3 次");
    expect(city().includes("空城计")).toBe(saved);
    const seal = el.querySelector(".fx-city-plaque [data-city-protection]");
    expect(seal?.textContent).toBe(saved ? "幽" : undefined);
    expect(cash()).toContain(`现金 ${before} 两`);
    if (reward === 0) {
      expect(strikeReadings(el, index)).toEqual(["0"]);
      expect(q(document, TESTIDS.cashFly(0))).toBeNull();
      expect(city()).toContain("扣防 0 点");
      await act(async () => click(el.querySelector(TESTIDS.city(index))!));
      const history = q(el, SCROLL_TESTIDS.tileDetailScroll)!.textContent;
      expect(history).toContain("空城计保城");
      expect(history).not.toContain("草船借箭");
    } else {
      expect(strikeReadings(el, index)).toEqual([`−${defense - 1}`]);
      await act(async () =>
        q(document, TESTIDS.cashFly(0))!.dispatchEvent(
          new Event("animationend", { bubbles: true }),
        ),
      );
      expect(cash()).toContain(`现金 ${before + reward} 两`);
    }
    // 同样只剩一点，空城计已发动和自然余一点面对旧火的风险不同。
    await clock.advance(CITY_STRIKE.readoutMs);
    expect(city()).toContain(saved ? "下次燃烧可能破防" : "下次燃烧仍有空城计保城机会");
    expect(city()).not.toContain("发动空城计");
    expect(other()).toContain("下次燃烧可能破防");
  },
);

function threatenedCapital() {
  const game = seedPlayingEngine(
    [..."魏蜀吴晋"].map((guohao) => ({ guohao, name: guohao, isBot: false })),
  );
  const capital = game.board.at(game.players[1].capitalIndex);
  const weak = grantIncomeCity(game, 2, "县");
  game.players.forEach((_, seat) => giveJinnang(game, seat, seat === 0 ? ["急行令"] : []));
  armPhase(game, { activeIndex: 3, turnPhase: "AwaitingJinnang" });
  placePlayer(game, 3, capital.index);
  game.gainSkill(3, "huogong");
  const fire = { type: "useSkill", skillId: "huogong" } as const;
  game.submitCommand(fire);
  game.submitCommand({ ...fire, targets: [capital.index] });
  setDefense(game, 1, capital.propertyId, 1);
  setDefense(game, 2, weak.propertyId, 2);
  setCash(game, 1, 8000);
  setCash(game, 2, 7900);
  armPhase(game, { activeIndex: 0, turnPhase: "AwaitingJinnang", turnNumber: 4 });
  return { game, capital, weak };
}

function highlightedRisk(el: ParentNode) {
  return [...el.querySelectorAll('[data-city-readout="risk"]')].map((city) =>
    city.getAttribute("aria-label"),
  );
}

it("领跑都城有旧火时只突出一城，选牌让位，补防后转看追赶席的低防城", async () => {
  const { game, capital, weak } = threatenedCapital();
  const { el, controller } = mountBattle(game);
  const read = (tile: number) =>
    el.querySelector(TESTIDS.city(tile))!.getAttribute("aria-description");
  expect(highlightedRisk(el)).toEqual([capital.name]);
  expect(read(capital.index)).toContain("晋施加燃烧");
  expect(read(capital.index)).toContain("下次燃烧可能破防");
  click(q(el, TESTIDS.jinnangCard("急行令"))!);
  expect(highlightedRisk(el)).toEqual([]);
  expect(read(capital.index)).toContain("下次燃烧可能破防");
  click(q(el, TESTIDS.jinnangCard("急行令"))!);
  changeMotion("reduce");
  await act(async () => controller.resync(undefined, true));
  expect(highlightedRisk(el)).toEqual([capital.name]);
  setDefense(game, 1, capital.propertyId, 10);
  await act(async () => controller.resync());
  expect(highlightedRisk(el)).toEqual([weak.name]);
  expect(read(weak.index)).toContain("最近追赶者");
  setDefense(game, 2, weak.propertyId, 10);
  await act(async () => controller.resync());
  expect(highlightedRisk(el)).toEqual([]);
});

it("旁观席到托管才在交易城看见欠款缺口，清偿后归座只剩领跑都城的旧火", async () => {
  const { game, capital, weak } = threatenedCapital();
  const shop = grantIncomeCity(game, 3, "县");
  const [bread] = takeTreasures(game, "胡饼");
  giveTreasure(game, 3, [bread]);
  setCash(game, 2, 40);
  armPhase(game, { activeIndex: 2 });
  landActiveAt(game, shop.index);
  const { el, controller } = mountBattle(game);
  const read = () => el.querySelector(TESTIDS.city(shop.index))!.getAttribute("aria-description");
  expect(highlightedRisk(el)).toEqual([]);
  expect(read()).not.toContain("待付");
  game.submitCommand({
    type: "resolveTreasureOwner",
    action: { type: "fair", treasureId: bread.id },
  });
  await act(async () => controller.resync(undefined, true));
  expect(highlightedRisk(el)).toEqual([shop.name]);
  expect(read()).toContain("吴待付晋 100 两，还差 60 两");
  expect(read()).not.toContain(weak.name);
  game.submitCommand({
    type: "confirmBankruptcySettle",
    assets: [{ kind: "property", id: weak.propertyId }],
  });
  await act(async () => controller.resync(undefined, true));
  expect(read()).not.toContain("待付");
  expect(highlightedRisk(el)).toEqual([]);
  answerRoundSkillDraft(game);
  await act(async () => controller.resync(undefined, true));
  expect(highlightedRisk(el)).toEqual([capital.name]);
});

it("赵回合末才结算东风，隋续的火多扣辽东的盾，益的旧火击穿幽州后再扣一点防御", async () => {
  using _size = measureStrikeBoard();
  const game = seedPlayingEngine(
    [..."幽隋赵益"].map((guohao) => ({ name: guohao, guohao, isBot: false })),
    3039,
  );
  const youzhou = game.tileIndexOfProperty("prop-youzhou");
  const liaodong = game.tileIndexOfProperty("prop-liaodong");
  applyPlant(game, { kind: "armPhase", round: 7 });
  armFirstTrend(game, "东风已至");
  for (const propertyId of ["prop-youzhou", "prop-liaodong"])
    applyPlant(game, { kind: "grantProperty", seat: 0, propertyId, level: 3 });
  applyPlant(game, { kind: "setDefense", seat: 0, propertyId: "prop-youzhou", defense: 4 });
  game.players.forEach((_, seat) =>
    applyPlant(game, { kind: "giveJinnang", seat, cards: seat === 3 ? ["火烧连营"] : [] }),
  );
  const play = (cardId: string, target: number) => {
    const card = { type: "useJinnang", cardId, handIndex: 0 } as const;
    expect(game.submitCommand(card)).toBeUndefined();
    expect(game.submitCommand({ ...card, targets: [target] })).toBeUndefined();
  };
  play("火烧连营", youzhou);
  game.endTurn();
  applyPlant(game, { kind: "giveJinnang", seat: 0, cards: ["布防"] });
  play("布防", liaodong);
  game.endTurn();
  placePlayer(game, 1, liaodong);
  applyPlant(game, { kind: "giveJinnang", seat: 1, cards: ["火烧连营"] });
  play("火烧连营", liaodong);
  // 赵的回合开始与收尾属于同一轮，避免中途改轮次把旧火记入轮首。
  applyPlant(game, { kind: "armPhase", round: 8 });
  game.endTurn();
  // 两地施火后才起东风。辽东能多扣一点盾，幽州只剩一点防。
  landActiveAt(game, unownedRoute(game, 1)[0].index);
  armFirstTrend(game, "东风已至");
  const { controller, el } = mountBattle(game);
  const city = (tile: number) =>
    el.querySelector(TESTIDS.city(tile))!.getAttribute("aria-description")!;
  click(q(el, TESTIDS.pileSkills)!);
  expect(city(youzhou)).toContain("益施加燃烧");
  expect(city(liaodong)).toContain("隋施加燃烧");
  expect(city(youzhou)).toContain("燃烧剩余 3 次，距下次燃烧结算 1 个实际回合");
  expect(city(youzhou)).toContain("下次燃烧可能破防");
  expect(city(liaodong)).toContain("下次燃烧只耗护盾");
  const zhaoTurn = game.turnNumber;
  await act(async () => controller.play({ type: "endDecision" }));
  const acting = () =>
    q(el, TESTIDS.seatRail)!.querySelector('[aria-current="true"]')?.getAttribute("aria-label");
  const label = (seat: number) => q(el, TESTIDS.seatLocate(seat))!.getAttribute("aria-label");
  expect(acting()).toBeUndefined();
  expect(label(1)).toContain("燃烧来源");
  expect(label(3)).not.toContain("燃烧来源");
  expect(city(liaodong)).toContain("扣盾 2 点，扣防 0 点，含东风已至加伤 1 点");
  expect(strikeReadings(el, liaodong)).toEqual(["隋−2+1"]);
  expect(city(liaodong)).toContain("燃烧剩余 5 次，距下次燃烧结算 3 个实际回合");
  expect(city(liaodong)).not.toContain("下次燃烧只耗护盾");
  expect(city(youzhou)).toContain("燃烧剩余 3 次");
  await clock.advance(CITY_STRIKE.barMs);
  expect(city(youzhou)).toContain("益施加的燃烧到期");
  expect(city(youzhou)).toContain("含东风已至加伤 1 点");
  expect(city(youzhou)).toContain("幽持有，3 级，防御 0／20");
  expect(strikeReadings(el, youzhou)).toEqual(["益−2+1"]);
  expect(compactStrike(el, youzhou)).toContain("益−2");
  expect(acting()).toBeUndefined();
  expect(label(2)).toContain(`当前回合 ${zhaoTurn}`);
  expect(label(3)).toContain("燃烧来源");
  await clock.advance(CITY_STRIKE.breachMs);
  expect(city(youzhou)).toContain("幽持有，2 级，防御 0／30");
  expect(compactStrike(el, youzhou)).not.toContain("幽");
  await clock.advance(CITY_STRIKE.levelMs);
  expect(city(youzhou)).toContain("幽持有，2 级，防御 29／30");
  expect(compactStrike(el, youzhou)).toContain("29幽");
  expect(city(youzhou)).not.toContain("燃烧剩余");
  expect(city(youzhou)).not.toContain("下次燃烧");
  act(() => controller.resync(undefined, true));
  expect(city(youzhou)).toContain("幽持有，2 级，防御 29／30");
  // 余盾只剩一点，按当前东风下次还能扣防。归座只读风险，不重报这次实扣。
  expect(city(liaodong)).toContain("下次燃烧可能扣防");
  expect(city(liaodong)).not.toContain("燃烧到期");
  expect(strikeReadings(el, youzhou)).toEqual([]);
  // 轮到城主幽时，两座城都能回查赵收尾时的旧火。
  game.endTurn();
  act(() => controller.resync());
  const history = () => q(el, SCROLL_TESTIDS.tileDetailScroll)!.textContent;
  click(el.querySelector(TESTIDS.city(liaodong))!);
  expect(history()).toMatch(/隋 · 燃烧到期.*扣盾 2 点.*扣防 0 点.*含东风 1 点/);
  expect(history().match(/含东风/g)).toHaveLength(1);
  click(el.querySelector(TESTIDS.city(youzhou))!);
  expect(history()).toMatch(/益 · 燃烧到期.*防 1→0.*扣防 2 点.*含东风 1 点.*降至 2 级.*余防 29/);
});

it("减动时火攻直指零防敌都，留在资源页能见零实扣，不点火也不报东风", async () => {
  using _size = measureStrikeBoard();
  changeMotion("reduce");
  const engine = seedPlayingEngine();
  const { index, propertyId } = engine.board.at(engine.players[1].capitalIndex);
  applyPlant(engine, { kind: "armPhase", activeIndex: 0, round: 8, turnPhase: "AwaitingJinnang" });
  armFirstTrend(engine, "东风已至");
  applyPlant(engine, { kind: "setDefense", seat: 1, propertyId, defense: 0 });
  applyPlant(engine, { kind: "placePlayer", seat: 0, position: index });
  engine.gainSkill(0, "huogong");
  const { controller, el } = mountBattle(engine);
  click(q(el, TESTIDS.pileSkills)!);
  const fire = { type: "useSkill", skillId: "huogong" } as const;
  await act(async () => controller.play(fire, { ...fire, targets: [index] }));
  expect(strikeReadings(el, index)).toEqual(["0"]);
  const city = el.querySelector(TESTIDS.city(index))!.getAttribute("aria-description")!;
  expect(city).toContain("魏火攻，扣盾 0 点，扣防 0 点");
  expect(city).not.toMatch(/燃烧|东风/);
});

it("八席火攻确认即亮来源，护盾全挡仍交代未扣防与零实收", async () => {
  using _size = measureStrikeBoard();
  const engine = seedPlayingEngine([
    SEATS[0],
    ...Array.from({ length: 7 }, (_, i) => ({ name: `座 ${i + 2}`, isBot: true })),
  ]);
  const { index, propertyId } = engine.board.at(engine.players[1].capitalIndex);
  applyPlant(engine, { kind: "armPhase", activeIndex: 1, turnPhase: "AwaitingJinnang" });
  applyPlant(engine, { kind: "setDefense", seat: 1, propertyId, defense: 18 });
  applyPlant(engine, { kind: "giveJinnang", seat: 1, cards: ["布防", "布防", "识破诡计"] });
  const shield = { type: "useJinnang", cardId: "布防", handIndex: 0 } as const;
  for (let i = 0; i < 2; i++) {
    engine.submitCommand(shield);
    engine.submitCommand({ ...shield, targets: [index] });
  }
  applyPlant(engine, { kind: "armPhase", activeIndex: 0, turnPhase: "AwaitingJinnang" });
  applyPlant(engine, { kind: "placePlayer", seat: 0, position: engine.board.at(index - 2).index });
  engine.gainSkill(0, "huogong");
  const { controller, el } = mountBattle(engine);
  click(q(el, TESTIDS.pileSkills)!);
  click(q(el, TESTIDS.skillCard("huogong"))!);
  click(q(el, TESTIDS.actionbarPlay)!);
  click(el.querySelector(TESTIDS.city(index))!);
  const target = el.querySelector(TESTIDS.cityTargetPicked(index))!;
  expect(target.hasAttribute("data-city-readout")).toBe(true);
  expect(target.getAttribute("aria-description")).toMatch(/防御 18／\d+，护盾 12/);
  await act(async () =>
    controller.play({ type: "useSkill", skillId: "huogong", targets: [index] }),
  );
  expect(engine.pendingReaction).toBeNull();
  expect(useFxStore.getState().strike.frame?.stage).toBe("source");
  await clock.advance(CITY_STRIKE.source(false));
  await clock.advance(CITY_STRIKE.card(false));
  await clock.advance(CITY_STRIKE.line(false));
  expect(q(el, TESTIDS.pileSkills)!.getAttribute("aria-selected")).toBe("true");
  const city = el.querySelector(TESTIDS.city(index))!.getAttribute("aria-description")!;
  expect(city).toContain("扣盾 10 点，扣防 0 点");
  expect(city).toContain("防御 18／40，护盾 2");
  expect(compactStrike(el, index)).not.toContain("+");
  expect(q(document, TESTIDS.cashFly(0))).toBeNull();
  expect(strikeReadings(el, index)).toEqual(["−10"]);
  await clock.advance(CITY_STRIKE.readoutMs);
  expect(strikeReadings(el, index)).toEqual([]);
});

it.each([
  { cash: 101, remaining: 51, loss: "−50 两", reward: "+55 两" },
  { cash: 1, remaining: 1, loss: "失去 0 两", reward: "+5 两" },
])(
  "手牌展开并减动，在原城核对都城原主实扣与攻城者实收（原有 $cash 两）",
  async ({ cash, remaining, loss, reward }) => {
    (window as unknown as HappyDomWindow).happyDOM.settings.device.prefersReducedMotion = "reduce";
    const engine = seedPlayingEngine([SEATS[0], { name: "座 2", guohao: "蜀", isBot: false }]);
    const tile = engine.players[1].capitalIndex;
    engine.gainSkill(0, "yuli");
    for (const op of [
      { kind: "armPhase", activeIndex: 0, turnPhase: "AwaitingJinnang" },
      { kind: "giveJinnang", seat: 0, cards: ["冲车", "急行令"] },
      { kind: "giveJinnang", seat: 1, cards: [] },
      { kind: "placePlayer", seat: 0, position: engine.board.at(tile - 2).index },
      { kind: "setCash", seat: 0, cash: 14990 },
      { kind: "setCash", seat: 1, cash },
      { kind: "setDefense", seat: 1, propertyId: engine.board.at(tile).propertyId, defense: 1 },
    ] satisfies PlantOp[])
      applyPlant(engine, op);
    // 模拟城旁能放下整笔扣银，检查席位只更新余额并保留读屏。
    using _mark = spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (
      this: Element,
    ) {
      if (this.id === "board") return new DOMRect(0, 0, this.clientWidth, this.clientHeight);
      if (this.id === "board-wrap") return new DOMRect(0, 0, 420, 340);
      if (this.matches(TESTIDS.city(tile))) return new DOMRect(140, 120, 56, 56);
      return this.hasAttribute("data-strike-tile") ? new DOMRect(0, 0, 70, 18) : new DOMRect();
    });
    const { controller, el } = mountBattle(engine);
    click(q(el, TESTIDS.jinnangToggle)!);
    const play = { type: "useJinnang", cardId: "冲车", handIndex: 0 } as const;
    await act(async () => controller.play(play, { ...play, targets: [tile] }));
    expect(el.querySelector(TESTIDS.city(tile))!.getAttribute("aria-description")).toContain(
      "蜀都城，1 级，防御 0／40",
    );
    expect(q(el, TESTIDS.seatCash(1))!.textContent).toBe(String(remaining));
    // 都城只分实扣，扣防的即时奖励另列，不能拿魏的合计或渔翁得利来填分池。
    expect(strikeReadings(el, tile)).toEqual([
      cash === 101 ? "蜀−50 两魏+50 两魏+5 两" : "蜀失去 0 两魏+5 两",
    ]);
    expect(el.querySelector<HTMLElement>("[data-strike-tile]")!.style.visibility).toBe("visible");
    const seat = q(el, TESTIDS.seat(1))!;
    expect(seat.querySelectorAll(".seat-income, .game-cash-float")).toHaveLength(0);
    if (cash === 101) expect(seat.querySelector('[role="status"]')!.textContent).toContain(loss);
    const attacker = q(el, TESTIDS.seatSelf)!;
    expect(attacker.textContent).toContain(reward);
    if (cash === 101) {
      expect(q(el, TESTIDS.seatLocate(0))!.getAttribute("aria-description")).toContain(
        "渔翁得利 +15 两，达标待结算，现金 15005 两",
      );
      expect(attacker.textContent).toContain("渔翁得利+15");
      // 刚滚出视口时，先达标的是技能，随后才收到分池和扣防奖励。
      const rail = q(el, TESTIDS.seatRail)!;
      Object.defineProperties(rail, { clientHeight: { value: 40 }, scrollHeight: { value: 80 } });
      const scroll = (top: number) =>
        act(() => {
          rail.scrollTop = top;
          rail.dispatchEvent(new Event("scroll"));
        });
      const skill = attacker.querySelector('[role="status"].seat-skill');
      scroll(40);
      const edge = q(el, TESTIDS.seatEdgeReceipt(0))!;
      expect(edge.querySelector('[data-crossing="up"]')?.textContent).toBe("+15");
      expect(edge.textContent).toBe("魏+15+55");
      expect(edge.closest("[aria-hidden]")).not.toBeNull();
      scroll(0);
      expect(q(el, TESTIDS.seatEdgeReceipt(0))).toBeNull();
      expect(attacker.querySelector('[role="status"].seat-skill') === skill).toBe(true);
      expect(q(el, TESTIDS.seatCash(0))!.textContent).toBe("15060");
      await clock.advance(CITY_STRIKE.feedbackMs / 2);
      expect(attacker.textContent).toContain("辽东失守");
      expect(attacker.textContent).not.toContain("蜀−50");
    } else expect(attacker.textContent).not.toContain("渔翁得利");
    expect(q(el, TESTIDS.jinnangToggle)!.getAttribute("aria-selected")).toBe("true");
    click(el.querySelector(TESTIDS.city(tile))!);
    const history = () => q(el, SCROLL_TESTIDS.tileDetailScroll)!.textContent;
    expect(history()).toContain("都城失守 · 蜀保旗");
    expect(history()).toContain(loss);
    expect(history()).toContain("即时奖励 · 魏 +5 两");
    if (cash === 101) expect(history()).toContain("结算奖励 · 魏 +50 两");
    act(() => controller.resync(undefined, true));
    expect(history()).toContain(loss);
    expect(strikeReadings(el, tile)).toEqual([]);
  },
);

it("停留在零防都城快查，城主抵达才清榜，补给随后归账，归座不再演出", async () => {
  using _size = measureStrikeBoard();
  const engine = seedPlayingEngine();
  const home = engine.board.at(engine.players[0].capitalIndex);
  applyPlant(engine, { kind: "setDefense", seat: 0, propertyId: home.propertyId, defense: 1 });
  giveJinnang(engine, 0, []);
  giveJinnang(engine, 1, ["投石"]);
  const play = { type: "useJinnang", cardId: "投石", handIndex: 0 } as const;
  engine.submitCommand(play);
  engine.submitCommand({ ...play, targets: [home.index] });
  armPhase(engine, { activeIndex: 0, turnPhase: "Roll" });
  placePlayer(engine, 0, engine.board.at(home.index - 2).index);
  applyPlant(engine, { kind: "pinDice", channel: "march", values: [3] });
  const { controller, el } = mountBattle(engine);
  const sounds = recordAudio();
  click(q(el, TESTIDS.pileSkills)!);
  click(el.querySelector(TESTIDS.city(home.index))!);
  const history = () => q(el, SCROLL_TESTIDS.tileDetailScroll)!.textContent;
  const defense = () => q(el, SCROLL_TESTIDS.tileDetailDefense)!.textContent;
  await act(async () => controller.play({ type: "rollAndMove" }));
  await act(async () => nextFrame());
  await clock.frames(MARCH.maxSegMs);
  expect(defense()).toBe("0/40");
  expect(history()).toContain("当前伤害排行榜");
  expect(history()).not.toContain("清空");
  await clock.frames(MARCH.maxSegMs);
  expect(defense()).toBe("40/40");
  expect(history()).not.toContain("当前伤害排行榜");
  expect(history()).toContain("伤害榜已清空");
  expect(history()).not.toContain("+1000 两");
  click(q(el, SCROLL_TESTIDS.scrollClose)!);
  const march = () => el.querySelector('[aria-label="行军进度"]')!.textContent;
  expect(march()).toContain("补给在途");
  await act(async () =>
    q(document, TESTIDS.cashFly(0))!.dispatchEvent(new Event("animationend", { bubbles: true })),
  );
  expect(march()).toContain("补给");
  expect(march()).not.toContain("在途");
  click(el.querySelector(TESTIDS.city(home.index))!);
  expect(history()).toMatch(/回都.*防 0→40.*补给.*\+1000 两/);
  act(() => controller.resync(undefined, true));
  expect(history()).toMatch(/回都.*防 0→40.*补给.*\+1000 两/);
  expect(strikeReadings(el, home.index)).toEqual([]);
  expect(sounds.filter((sound) => sound === "coin")).toHaveLength(1);
});

function openRoundWithIncome(ops: PlantOp[] = []) {
  const engine = seedPlayingEngine([SEATS[0], { name: "座 2", guohao: "蜀", isBot: false }]);
  // 已满五技，轮末归账后直接进入本席出牌阶段。
  for (const seat of engine.players.keys())
    for (const skill of ["yingzi", "yuli", "zhijin", "delongwangshu", "shengougolei"])
      engine.gainSkill(seat, skill);
  const [start, target] = unownedRoute(engine, 2);
  for (const op of [
    { kind: "grantProperty", seat: 1, propertyId: target.propertyId, level: 1 },
    { kind: "placePlayer", seat: 0, position: start.index },
    { kind: "giveJinnang", seat: 0, cards: ["冲车"] },
    { kind: "giveJinnang", seat: 1, cards: ["识破诡计"] },
    { kind: "armPhase", activeIndex: 1 },
    ...ops,
  ] satisfies PlantOp[])
    applyPlant(engine, op);
  landActiveAt(engine, target.index);
  const { controller, el } = mountBattle(engine);
  const sounds = recordAudio();
  act(() => controller.play({ type: "endDecision" }));
  return { controller, el, sounds, target };
}

it("矮屏活动下新锦囊滚入视口才亮一次，切页和取消目标各回原位", async () => {
  // happy-dom 不排版。题头与四签之间剩 82px，足以看见活动和第一排的一部分。
  const style = document.head.appendChild(document.createElement("style"));
  style.textContent = `[data-testid="${TESTIDS.jinnangHand}"] { width: 155px; }
    [data-hand-index] { width: 40px; }`;
  const width = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth")!;
  const height = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight")!;
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, value: 155 });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, value: 127 });
  try {
    const { el } = openRoundWithIncome([
      { kind: "armPhase", round: 7 },
      { kind: "armFirstTrend", name: "猛攻时刻" },
      { kind: "giveJinnang", seat: 0, cards: Array(4).fill("投石") },
      { kind: "setJinnangPiles", deck: ["投石"], discard: [] },
    ]);
    const viewport = el.querySelector<HTMLElement>(".match-panel-body")!;
    const rack = el.querySelector<HTMLElement>(".match-panel-content")!;
    const card = el.querySelector<HTMLElement>('[data-hand-index="4"]')!;
    viewport.getBoundingClientRect = () => new DOMRect(0, 44, 171, 82);
    rack.getBoundingClientRect = () => new DOMRect(0, 84 - viewport.scrollTop, 171, 120);
    card.getBoundingClientRect = () => new DOMRect(0, 146 - viewport.scrollTop, 40, 53);
    using glow = spyOn(card, "animate");
    await act(() => Promise.resolve());
    await clock.advance(FX.drawAfterCoinMs);
    await act(nextFrame);
    expect(glow).not.toHaveBeenCalled();
    viewport.scrollTop = 76;
    viewport.dispatchEvent(new Event("scroll"));
    await act(nextFrame);
    expect(glow).toHaveBeenCalledTimes(1);
    click(card);
    click(q(el, TESTIDS.actionbarPlay)!);
    viewport.scrollTop = 30;
    click(q(el, TESTIDS.pileTreasures)!);
    viewport.scrollTop = 0;
    click(q(el, TESTIDS.jinnangToggle)!);
    expect(viewport.scrollTop).toBe(30);
    click(q(el, TESTIDS.actionbarCancel)!);
    expect(viewport.scrollTop).toBe(76);
  } finally {
    style.remove();
    Object.defineProperty(HTMLElement.prototype, "clientWidth", width);
    Object.defineProperty(HTMLElement.prototype, "clientHeight", height);
  }
});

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
    expect(sounds).toEqual(motion === "reduce" ? ["coin", "jinnangDraw"] : ["coin"]);
    await clock.advance(FX.drawAfterCoinMs);
    expect(sounds).toEqual(["coin", "jinnangDraw"]);
  },
);

it.each(["摸牌尚未出队", "纸声等待中"])(
  "%s时冲车触发其他席的响应窗，立即撤回旧提示",
  async (stage) => {
    const { controller, sounds, target } = openRoundWithIncome();
    if (stage === "纸声等待中") {
      await act(() => Promise.resolve());
      await clock.advance(50);
      expect(sounds).toEqual(["coin"]);
    }
    const play = { type: "useJinnang", cardId: "冲车", handIndex: 0 } as const;
    await act(async () => controller.play(play, { ...play, targets: [target.index] }));
    expect(controller.seatView.snapshot.turnPhase).toBe("AwaitingReaction");
    await clock.advance(FX.drawAfterCoinMs);
    expect(sounds).toEqual(["coin"]);
  },
);

it.each([
  { cardId: "投石", next: "选牌", hit: ".fx-city-gate", defenseLeft: 37, sound: "cityHit" },
  { cardId: "冲车", next: "选牌", hit: ".fx-city-gate", defenseLeft: 31, sound: "ramHit" },
  {
    cardId: "火烧连营",
    next: "结束出牌",
    hit: ".fx-roof-flames",
    defenseLeft: 37,
    sound: "cityHit",
  },
] as const)(
  "$cardId 确认后立即$next，操作生效且原城仍收到一次命中",
  async ({ cardId, next, hit, defenseLeft, sound }) => {
    using _size = measureStrikeBoard();
    const engine = seedPlayingEngine();
    const [start, target] = unownedRoute(engine, 2);
    for (const op of [
      { kind: "armPhase", activeIndex: 0, turnPhase: "AwaitingJinnang" },
      { kind: "placePlayer", seat: 0, position: start.index },
      { kind: "grantProperty", seat: 1, propertyId: target.propertyId, level: 1 },
      { kind: "giveJinnang", seat: 0, cards: [cardId, "急行令"] },
      { kind: "giveJinnang", seat: 1, cards: [] },
    ] satisfies PlantOp[])
      applyPlant(engine, op);
    const { controller, el } = mountBattle(engine);
    const sounds = recordAudio();
    click(q(el, TESTIDS.jinnangToggle)!);
    click(q(el, TESTIDS.jinnangCard(cardId))!);
    const play = { type: "useJinnang", cardId, handIndex: 0 } as const;
    await act(async () => controller.play(play, { ...play, targets: [target.index] }));
    await clock.advance(CITY_STRIKE.source(true, cardId));
    await act(async () =>
      click(q(el, next === "选牌" ? TESTIDS.jinnangCard("急行令") : TESTIDS.actionbarPass)!),
    );
    if (next === "选牌") expect(controller.seatView.jinnang?.selectedHandIndex).toBe(0);
    else expect(engine.turnPhase).not.toBe("AwaitingJinnang");
    const defense = () =>
      el.querySelector(TESTIDS.city(target.index))!.getAttribute("aria-description");
    expect(defense()).toContain(`防御 ${defenseLeft}／40`);
    await clock.advance(CITY_STRIKE.line(true, cardId));
    expect(useFxStore.getState().attack).toMatchObject({
      stage: "hit",
      tiles: expect.arrayContaining([target.index]),
    });
    expect(el.querySelector(hit)).not.toBeNull();
    await clock.advance(CITY_STRIKE.readoutMs);
    expect(el.querySelectorAll(hit)).toHaveLength(0);
    if (next === "选牌")
      expect(sounds).toEqual([cardId === "冲车" ? "ramRoll" : "stoneFlight", sound]);
    else
      expect(sounds.filter((event) => event === "fireSweep" || event === sound)).toEqual([
        "fireSweep",
        sound,
      ]);
    expect(defense()).toContain(`防御 ${defenseLeft}／40`);
  },
);

it.each(["同批", "跨批"])("%s换席连击，投石与冲车同伤，先达到者接城", async (delivery) => {
  using _size = measureStrikeBoard();
  changeMotion("reduce");
  const game = seedPlayingEngine();
  const [city] = unownedRoute(
    game,
    2,
    ([tile]) => game.catalog.get(tile.propertyId)!.tier === "县",
  );
  grantProperty(game, 3, city.propertyId, 1);
  // 原榜首已出局，不能把 34 点拿来解释两名在场玩家 3 点同分的交接。
  applyCityDamage(game, game.players[3], city.propertyId, 34, game.players[0]);
  applyPlant(game, { kind: "armBankrupt", seat: 0 });
  for (const seat of game.players.keys()) giveJinnang(game, seat, seat === 1 ? ["投石"] : []);
  for (const seat of [1, 2]) placePlayer(game, seat, city.index);
  setJinnangPiles(game, ["冲车", "急行令"], []);
  pinDice(game, "march", [1]);
  const { el, controller } = mountBattle(game);
  const hit = (cardId: string): GameCommand[] => {
    const play = { type: "useJinnang", cardId } as const;
    return [play, { ...play, targets: [city.index] }];
  };
  const read = () => el.querySelector(TESTIDS.city(city.index))!.getAttribute("aria-description");
  const first = hit("投石");
  const next: GameCommand[] = [{ type: "rollAndMove" }, { type: "endDecision" }, ...hit("冲车")];
  if (delivery === "同批") await act(async () => controller.play(...first, ...next));
  else {
    await act(async () => controller.play(...first));
    expect(read()).toContain("梁持有，1 级，防御 3／40");
    await act(async () => controller.play(...next));
  }
  expect(read()).toMatch(/前一击陇投石.*扣防 3 点.*本击滇冲车.*扣防 3 点.*转交陇/);
  expect(compactStrike(el, city.index)).toContain("陇−3→滇−3");
  expect(strikeReadings(el, city.index)[0]).toContain("陇3先达滇3");
  expect(read()).toMatch(
    /滇最后一击.*陇同分先达到.*滇.*即时奖励 15 两.*攻陷奖励 75 两.*结算奖励 75 两.*陇.*结算奖励 75 两/,
  );
  expect(strikeReadings(el, city.index)[0]).toContain("滇+15 两+75 两+75 两陇+75 两");
  expect(compactStrike(el, city.index)).toContain("滇+15 两陇");
});

it.each(["草选", "吸附"])("换席%s让出城匾，同城再击仍能对照上一席的实扣", async (mode) => {
  changeMotion("reduce");
  const game = seedPlayingEngine();
  const [city] = unownedRoute(game, 2);
  armPhase(game, { activeIndex: 3, turnPhase: "AwaitingJinnang" });
  grantProperty(game, 1, city.propertyId, 1);
  for (const seat of game.players.keys()) giveJinnang(game, seat, seat === 3 ? ["投石"] : []);
  for (const seat of [0, 3]) placePlayer(game, seat, city.index);
  setJinnangPiles(game, ["冲车", "急行令"], []);
  pinDice(game, "march", [1]);
  const { el, controller } = mountBattle(game);
  const read = () => el.querySelector(TESTIDS.city(city.index))!.getAttribute("aria-description");
  const hit = (cardId: string) => {
    const play = { type: "useJinnang", cardId } as const;
    return act(async () => controller.play(play, { ...play, targets: [city.index] }));
  };
  await hit("投石");
  expect(read()).toContain("梁投石，扣盾 0 点，扣防 3 点");
  await clock.advance(CITY_STRIKE.barMs);
  setSnapPin(mode === "吸附");
  try {
    await act(async () => controller.play({ type: "rollAndMove" }, { type: "endDecision" }));
  } finally {
    setSnapPin(false);
  }
  if (mode === "草选") {
    click(q(el, TESTIDS.jinnangCard("冲车"))!);
    expect(read()).toContain("攻城预览");
  }
  expect(read()).not.toContain("扣防");
  await hit("冲车");
  expect(read()).toMatch(/前一击梁投石.*扣防 3 点.*本击魏冲车.*扣防 9 点/);
  await clock.advance(CITY_STRIKE.readoutMs - CITY_STRIKE.barMs);
  expect(read()).not.toContain("前一击");
  expect(read()).toContain("扣防 9 点");
});

it("电脑火烧连营后立刻冲车，末城起火后才交给冲车，两个实扣各响一次", async () => {
  const engine = seedPlayingEngine();
  const [first, middle, last] = unownedRoute(engine, 3);
  for (const city of [first, middle, last])
    applyPlant(engine, { kind: "grantProperty", seat: 0, propertyId: city.propertyId, level: 1 });
  applyPlant(engine, { kind: "armPhase", activeIndex: 1, turnPhase: "AwaitingJinnang" });
  applyPlant(engine, { kind: "placePlayer", seat: 1, position: middle.index });
  for (const seat of engine.players.keys())
    applyPlant(engine, {
      kind: "giveJinnang",
      seat,
      cards: seat === 1 ? ["火烧连营", "冲车"] : [],
    });
  const { controller, el } = mountBattle(engine);
  const sounds = recordAudio();
  for (const cardId of ["火烧连营", "冲车"] as const) {
    const play = { type: "useJinnang", cardId, handIndex: 0 } as const;
    await act(async () => controller.play(play, { ...play, targets: [first.index] }));
  }
  const attack = () => useFxStore.getState().attack;
  for (const ms of [CITY_STRIKE.source(true), CITY_STRIKE.card(true), CITY_STRIKE.line(true)])
    await clock.advance(ms);
  expect(attack()).toMatchObject({ stage: "hit" });
  expect(el.querySelectorAll(".fx-roof-flames")).toHaveLength(1);
  expect(sounds).toEqual(["fireSweep"]);
  // 约 400ms 时末城仍有火焰，至 600ms 已能看到冲车赶到。
  await clock.frames(CITY_STRIKE.breachMs);
  expect(el.querySelectorAll(".fx-roof-flames")).toHaveLength(3);
  await clock.frames(400 - CITY_STRIKE.breachMs);
  expect(attack()?.strike.fireSource).toBeDefined();
  await clock.frames(200);
  expect(attack()).toMatchObject({ stage: "flight", strike: { cardId: "冲车" } });
  await clock.advance(CITY_STRIKE.line(true, "冲车"));
  expect(
    sounds.filter((event) => event === "fireSweep" || event === "cityHit" || event === "ramHit"),
  ).toEqual(["fireSweep", "cityHit", "ramHit"]);
});

it.each(["首城", "后城"])("连续投石只对齐快查的%s，另一城保留命中和收付", async (choice) => {
  const engine = seedPlayingEngine();
  applyPlant(engine, { kind: "armPhase", activeIndex: 1 });
  for (const seat of engine.players.keys())
    applyPlant(engine, { kind: "giveJinnang", seat, cards: seat === 1 ? ["投石", "投石"] : [] });
  const [first, second] = unownedRoute(engine, 2);
  for (const { propertyId } of [first, second])
    applyPlant(engine, { kind: "grantProperty", seat: 2, propertyId, level: 1 });
  const { controller, el } = mountBattle(engine);
  const sounds = recordAudio();
  const play = { type: "useJinnang", cardId: "投石", handIndex: 0 } as const;
  const cash = () => engine.players[1].cash;
  const starting = cash();
  const received: number[] = [];
  for (const { index } of [first, second]) {
    const before = cash();
    await act(async () => controller.play(play, { ...play, targets: [index] }));
    received.push(cash() - before);
  }
  const [read, other] = choice === "首城" ? [first, second] : [second, first];
  const city = (tile: number) => el.querySelector(TESTIDS.city(tile))!;
  const defense = (tile: number) => city(tile).getAttribute("aria-description");
  await act(async () => click(city(read.index)));
  expect(defense(read.index)).toContain("防御 37／40");
  expect(defense(other.index)).toContain("防御 40／40");
  expect(q(el, TESTIDS.seatCash(1))!.textContent).toBe(
    String(starting + received[choice === "首城" ? 0 : 1]),
  );
  for (const ms of [
    CITY_STRIKE.source(false, "投石"),
    CITY_STRIKE.card(false, "投石"),
    CITY_STRIKE.line(false, "投石"),
  ])
    await clock.advance(ms);
  expect(defense(other.index)).toContain("防御 37／40");
  expect(sounds.filter((sound) => sound === "cityHit")).toHaveLength(1);
  await act(async () =>
    q(document, TESTIDS.cashFly(1))!.dispatchEvent(new Event("animationend", { bubbles: true })),
  );
  expect(sounds.filter((sound) => sound === "coin")).toHaveLength(1);
});

it.each(["首击前", "首笔飞钱中"])(
  "中间隔着另城投石，%s展开当前一击后快查同城，旧任务不能回滚城匾",
  async (stage) => {
    const engine = seedPlayingEngine();
    applyPlant(engine, { kind: "armPhase", activeIndex: 1 });
    for (const seat of engine.players.keys())
      applyPlant(engine, {
        kind: "giveJinnang",
        seat,
        cards: seat === 1 ? ["投石", "投石", "投石"] : [],
      });
    const [same, other] = unownedRoute(engine, 2);
    for (const { propertyId } of [same, other])
      applyPlant(engine, { kind: "grantProperty", seat: 2, propertyId, level: 1 });
    const { controller, el } = mountBattle(engine, <GameScreen withBroadcast />);
    click(q(el, TESTIDS.pileBroadcast)!);
    const sounds = recordAudio();
    const play = { type: "useJinnang", cardId: "投石", handIndex: 0 } as const;
    const cash = () => engine.players[1].cash;
    let shown = cash();
    for (const tile of [same, other, same]) {
      const before = cash();
      await act(async () => controller.play(play, { ...play, targets: [tile.index] }));
      if (tile === same) shown += cash() - before;
    }
    const beats = [
      CITY_STRIKE.source(false, "投石"),
      CITY_STRIKE.card(false, "投石"),
      CITY_STRIKE.line(false, "投石"),
    ];
    const flying = stage === "首笔飞钱中";
    if (flying) for (const ms of beats) await clock.advance(ms);
    const oldFlight = flying ? useFxStore.getState().cashFlies[0].onArrival : undefined;
    const rows = [
      ...el.querySelectorAll<HTMLButtonElement>(
        '[aria-label="最近回合播报"] button[aria-expanded]',
      ),
    ].filter((button) => button.textContent.includes("投石"));
    expect(rows).toHaveLength(1);
    await act(async () => rows[0].click());
    expect(useFxStore.getState().cashFlies).toHaveLength(0);
    if (flying) await act(async () => oldFlight!());
    const defense = (tile: number) =>
      el.querySelector(TESTIDS.city(tile))!.getAttribute("aria-description");
    expect(defense(same.index)).toContain("防御 37／40");
    await act(async () => click(el.querySelector(TESTIDS.city(same.index))!));
    expect(defense(same.index)).toContain("防御 34／40");
    expect(defense(other.index)).toContain("防御 40／40");
    expect(q(el, TESTIDS.seatCash(1))!.textContent).toBe(String(shown));
    for (const ms of beats) {
      await clock.advance(ms);
      expect(defense(same.index)).toContain("防御 34／40");
    }
    expect(defense(other.index)).toContain("防御 37／40");
    await act(async () =>
      q(document, TESTIDS.cashFly(1))!.dispatchEvent(new Event("animationend", { bubbles: true })),
    );
    expect(sounds.filter((sound) => sound === "cityHit")).toHaveLength(flying ? 2 : 1);
    expect(sounds.filter((sound) => sound === "coin")).toHaveLength(1);
  },
);

it("留在战报时收到投石，原页随接城揭晓新主", async () => {
  const engine = seedPlayingEngine();
  applyPlant(engine, { kind: "armPhase", activeIndex: 1 });
  for (const seat of engine.players.keys())
    applyPlant(engine, { kind: "giveJinnang", seat, cards: seat === 1 ? ["投石"] : [] });
  const [{ index, propertyId }] = unownedRoute(engine, 1);
  applyPlant(engine, { kind: "grantProperty", seat: 2, propertyId, level: 1 });
  applyPlant(engine, { kind: "setDefense", seat: 2, propertyId, defense: 1 });
  const { controller } = mountBattle(engine);
  click(q(document, TESTIDS.settingsButton)!);
  click(q(document, TESTIDS.settingsWarReport)!);
  const report = () => q(document, TESTIDS.logDrawer)!.textContent;
  const play = { type: "useJinnang", cardId: "投石", handIndex: 0 } as const;
  await act(async () => {
    controller.play(play, { ...play, targets: [index] });
    controller.resync();
  });
  expect(report()).not.toContain("攻陷");
  for (const ms of [
    CITY_STRIKE.source(false, "投石"),
    CITY_STRIKE.card(false, "投石"),
    CITY_STRIKE.line(false, "投石"),
    CITY_STRIKE.breachMs,
    CITY_STRIKE.vacateMs,
  ])
    await clock.advance(ms);
  expect(report()).toContain("被攻陷，城归陇");
  expect(report()).not.toContain("攻陷奖励");
  await clock.advance(CITY_STRIKE.takeoverMs);
  await act(async () =>
    q(document, TESTIDS.cashFly(1))!.dispatchEvent(new Event("animationend", { bubbles: true })),
  );
  expect(report()).toContain("攻陷奖励");
});

it("三城归账后切回播报，折叠行保留击穿后的余防、末击与两座城各自的接城依据", async () => {
  using _size = measureStrikeBoard();
  changeMotion("reduce");
  const { engine, controller, el, cast, source, first, second } = fireWallBattle("梁先达到", {
    withBroadcast: true,
  });
  applyPlant(engine, { kind: "grantProperty", seat: 2, propertyId: source.propertyId, level: 3 });
  applyPlant(engine, { kind: "setDefense", seat: 2, propertyId: source.propertyId, defense: 1 });
  act(() => controller.resync());
  click(q(el, TESTIDS.jinnangToggle)!);
  await cast();
  expect(strikeReadings(el, first.index)[0]).toContain("梁39陇1");
  expect(strikeReadings(el, second.index)[0]).toMatch(/梁20先达.*陇20/);
  expect(compactStrike(el, second.index)).toContain("梁20先");
  click(q(el, TESTIDS.pileBroadcast)!);
  const row = [
    ...el.querySelectorAll('[aria-label="最近回合播报"] button[aria-expanded="false"]'),
  ].find((button) => button.textContent.includes("火烧连营"))!.textContent;
  expect(row).toContain(`${source.name} 降至2级 28/30`);
  expect(row).toContain("陇最后一击");
  expect(row).toContain(`${first.name} ${engine.players[2].guohao}→梁`);
  expect(row).toContain("梁 39 · 陇 1");
  expect(row).toContain(`${second.name} ${engine.players[2].guohao}→梁`);
  expect(row).toContain("梁同分先达到");
  expect(row).toContain("梁 20 · 陇 20");
  expect(row).toContain("梁 +221 两");
});

it.each(["起初减动", "途中减动", "重连", "末席屏外"] as const)(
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
    applyPlant(engine, { kind: "setCash", seat: 0, cash: 14000 });
    applyPlant(engine, { kind: "setCash", seat: 3, cash: 13999 });
    const { controller, el } = mountBattle(engine);
    const sounds = recordAudio();
    const coins = () => sounds.filter((sound) => sound === "coin");
    const offscreen = mode === "末席屏外" || mode === "起初减动";
    const rail = q(el, TESTIDS.seatRail)!;
    const lastCash = q(el, TESTIDS.seatCash(3))!;
    const edge = () => q(el, TESTIDS.seatEdgeReceipt(3));
    const before = engine.players[3].cash;
    if (offscreen) {
      Object.defineProperties(rail, {
        clientHeight: { value: 120 },
        scrollHeight: { value: 160 },
      });
      rail.getBoundingClientRect = () => new DOMRect(0, 0, 82, 120);
      lastCash.getBoundingClientRect = () => new DOMRect(40, 126 - rail.scrollTop, 32, 12);
      act(() => {
        rail.dispatchEvent(new Event("scroll"));
      });
    }
    const play = { type: "useJinnang", cardId: "投石", handIndex: 0 } as const;
    await act(async () => controller.play(play, { ...play, targets: [index] }));
    if (mode !== "起初减动") {
      for (const ms of [
        CITY_STRIKE.source(false, "投石"),
        CITY_STRIKE.card(false, "投石"),
        CITY_STRIKE.line(false, "投石"),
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
      expect(edge()).toBeNull();
      // 接城后的铜钱即使到最后一帧才落账，途中也不能先撤下新主的城防读数。
      await clock.advance(FX.cashFlyMs - 1);
      expect(el.querySelector(TESTIDS.city(index))!.getAttribute("data-city-readout")).toBe(
        "result",
      );
      arrive(first);
      await settle();
      if (offscreen) expect(last).toBeNull();
      else {
        expect(coins()).toHaveLength(0);
        if (mode === "重连") act(() => controller.resync(undefined, true));
        else changeMotion("reduce");
        expect(coins()).toHaveLength(mode === "重连" ? 0 : 1);
        changeMotion("no-preference");
        arrive(last);
      }
    }
    await settle();
    if (offscreen) {
      const { guohao, cash } = engine.players[3];
      expect(edge()?.textContent).toContain(guohao);
      expect(edge()?.textContent).toContain(`+${cash - before}`);
      expect(edge()?.getAttribute("data-cash-shift")).toBe("lead");
      expect(rail.scrollTop).toBe(0);
      act(() => {
        rail.scrollTop = 40;
        rail.dispatchEvent(new Event("scroll"));
      });
      expect(edge() === null).toBe(true);
      expect(q(el, TESTIDS.seatLocate(3))!.getAttribute("aria-label")).toContain("，领跑");
    }
    for (const seat of [1, 3]) {
      expect(q(document, TESTIDS.cashFly(seat))).toBeNull();
      expect(q(el, TESTIDS.seatLocate(seat))!.getAttribute("aria-label")).toContain(
        `现金 ${engine.players[seat].cash} 两`,
      );
    }
    expect(coins()).toHaveLength(mode === "重连" ? 0 : 1);
    const city = () => el.querySelector(TESTIDS.city(index))!.getAttribute("aria-description")!;
    const handover = `刚由${engine.players[2].guohao}转交${engine.players[3].guohao}`;
    expect(city().includes(handover)).toBe(mode !== "重连");
    await clock.advance(CITY_STRIKE.readoutMs);
    expect(city()).not.toContain(handover);
  },
);

function fireWallBattle(
  leader: "陇" | "梁" | "梁先达到" | "全无主",
  {
    engine = seedPlayingEngine(),
    attacker = 1,
    withBroadcast = false,
  }: { engine?: GameEngine; attacker?: 0 | 1; withBroadcast?: boolean } = {},
) {
  applyPlant(engine, { kind: "armPhase", activeIndex: attacker, turnPhase: "AwaitingJinnang" });
  const [source, first, second] = unownedRoute(engine, 3, ([, a, b]) =>
    [a, b].every(({ propertyId }) => engine.catalog.get(propertyId)!.tier === "县"),
  );
  applyPlant(engine, {
    kind: "placePlayer",
    seat: attacker,
    position: engine.board.at(source.index + 3).index,
  });
  const cards = leader === "全无主" ? ["投石", "火烧连营"] : ["火烧连营"];
  for (const seat of engine.players.keys())
    applyPlant(engine, {
      kind: "giveJinnang",
      seat,
      cards: seat === attacker ? cards : seat === 0 ? ["冲车"] : [],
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
      applyCityDamage(engine, engine.players[2], propertyId, 18, engine.players[attacker]);
    } else applyCityDamage(engine, engine.players[2], propertyId, 40 - defense, engine.players[3]);
  }
  const { controller, el } = mountBattle(engine, <GameScreen withBroadcast={withBroadcast} />);
  const play = { type: "useJinnang", cardId: "火烧连营", handIndex: 0 } as const;
  const cast = () =>
    act(async () => {
      controller.play(play);
      controller.play({ ...play, targets: [source.index] });
    });
  return { engine, el, cast, controller, source, first, second };
}

it.each(["首触接选", "命中接选", "逐城交接"])(
  "八席连营%s，原城保留降级与两次接城，陇梁分别收到一次合计",
  async (mode) => {
    using _size = measureStrikeBoard();
    const seats = ["陇", "魏", "蜀", "梁", "幽", "汉", "楚", "赵"].map((guohao, seat) => ({
      name: guohao,
      guohao,
      isBot: seat !== 0,
    }));
    const { engine, controller, el, cast, source, first, second } = fireWallBattle("梁先达到", {
      engine: seedPlayingEngine(seats, 18),
      attacker: 0,
    });
    grantProperty(engine, 2, source.propertyId, 3);
    applyPlant(engine, { kind: "setDefense", seat: 2, propertyId: source.propertyId, defense: 1 });
    giveJinnang(engine, 0, ["火烧连营", "急行令"]);
    act(() => controller.resync());
    click(q(el, TESTIDS.jinnangToggle)!);
    const city = (tile: number) =>
      el.querySelector(TESTIDS.city(tile))!.getAttribute("aria-description");
    const turningPoint = () => q(el, TESTIDS.seatLocate(3))!.getAttribute("aria-description");
    const startingCash = engine.players[3].cash;
    await cast();
    await clock.advance(CITY_STRIKE.source(false));
    expect(turningPoint()).not.toContain("结算奖励");
    if (mode !== "逐城交接") {
      if (mode === "命中接选") {
        await clock.advance(CITY_STRIKE.card(false));
        await clock.advance(CITY_STRIKE.line(false));
        expect(el.querySelectorAll(".fx-roof-flames")).toHaveLength(1);
      }
      const fire = el.querySelector(".fx-roof-flames");
      const sweep = useFxStore.getState().attack;
      await act(async () => click(q(el, TESTIDS.jinnangCard("急行令"))!));
      expect(controller.seatView.jinnang?.selectedHandIndex).toBe(0);
      expect(el.querySelectorAll(".fx-roof-flames")).toHaveLength(3);
      if (mode === "命中接选") {
        expect(useFxStore.getState().attack).toBe(sweep);
        expect(el.contains(fire)).toBe(true);
      }
    } else {
      await clock.advance(CITY_STRIKE.card(false));
      await clock.advance(CITY_STRIKE.line(false));
      const step = Math.round(CITY_STRIKE.breachMs / 3);
      for (const tile of [first.index, second.index]) expect(strikeReadings(el, tile)).toEqual([]);
      await clock.advance(step);
      await clock.advance(CITY_STRIKE.levelMs);
      expect(compactStrike(el, source.index)).toContain("28蜀");
      await clock.advance(CITY_STRIKE.levelMs);
      expect(compactStrike(el, first.index)).toContain("陇");
      expect(compactStrike(el, first.index)).not.toContain("梁");
      await clock.advance(step);
      await clock.advance(CITY_STRIKE.vacateMs);
      expect(compactStrike(el, first.index)).toContain("梁39");
      expect(city(second.index)).toContain("蜀持有，1 级，防御 2／40");
      await clock.advance(CITY_STRIKE.takeoverMs);
      expect(compactStrike(el, first.index)).toMatch(/梁39.*40/);
      expect(compactStrike(el, second.index)).not.toContain("梁");
      await clock.advance(CITY_STRIKE.breachMs - 2 * step);
      await clock.advance(CITY_STRIKE.vacateMs);
      expect(compactStrike(el, second.index)).toContain("梁20先");
      for (const seat of [TESTIDS.seatSelf, TESTIDS.seat(3)])
        expect(q(el, seat)!.textContent).not.toMatch(/\+\d+ 两/);
      await clock.advance(CITY_STRIKE.takeoverMs);
    }
    expect(city(source.index)).toContain("2 级，防御 28／30，护盾 0，击穿降级");
    expect(city(first.index)).toContain("梁持有，1 级，防御 40／40");
    expect(city(second.index)).toContain("梁持有，1 级，防御 40／40");
    expect(q(el, TESTIDS.seatSelf)!.textContent.match(/\+\d+ 两/g)).toEqual(["+259 两"]);
    expect(q(el, TESTIDS.seat(3))!.textContent.match(/\+\d+ 两/g)).toEqual(["+221 两"]);
    expect(turningPoint()).toContain(
      `合计 +221 两，其中结算奖励 +146 两，梁领跑，现金 ${startingCash + 146} 两。结算奖励 +75 两，现金 ${startingCash + 221} 两`,
    );
    const rail = q(el, TESTIDS.seatRail)!;
    Object.defineProperties(rail, { clientHeight: { value: 120 }, scrollHeight: { value: 320 } });
    act(() => rail.dispatchEvent(new Event("scroll")));
    expect(q(el, TESTIDS.seatEdgeReceipt(3))!.textContent).toBe("梁+221(含146)");
    await clock.advance(CITY_STRIKE.readoutMs);
    expect(city(source.index)).not.toContain("扣防");
  },
);

it("整张连营被识破，两座受击城各留免损和原防御，无主火源不留免损", async () => {
  changeMotion("reduce");
  using _size = measureStrikeBoard();
  const { engine, controller, el, cast, source, first, second } = fireWallBattle("陇");
  applyPlant(engine, { kind: "setBot", seat: 2, bot: false });
  giveJinnang(engine, 2, ["识破诡计"]);
  act(() => controller.resync());
  await cast();
  await act(async () =>
    controller.play({
      type: "respondReaction",
      seat: 2,
      use: true,
      cardId: "识破诡计",
      handIndex: 0,
    }),
  );
  const description = (tile: typeof first) =>
    el.querySelector(TESTIDS.city(tile.index))!.getAttribute("aria-description")!;
  const result = (tile: typeof first) => el.querySelector(`[data-siege-result="${tile.index}"]`);
  expect(description(source)).not.toContain("免损");
  expect(result(source)).toBeNull();
  for (const [city, defense] of [
    [first, 1],
    [second, 2],
  ] as const) {
    expect(description(city)).toContain("火烧连营被识破，本城免损");
    expect(result(city)!.textContent).toBe(`免损${defense}`);
  }
  await clock.advance(CITY_STRIKE.readoutMs);
  for (const city of [first, second]) expect(result(city)).toBeNull();
});

it("火烧连营全范围无主仍标出目标，不沿用上次城损或奖励", async () => {
  const { engine, el, cast, controller, source, first, second } = fireWallBattle("全无主", {
    withBroadcast: true,
  });
  const stone = { type: "useJinnang", cardId: "投石", handIndex: 0 } as const;
  await act(async () =>
    controller.play(stone, { ...stone, targets: [engine.players[2].capitalIndex] }),
  );
  const aim = async (card: string) => {
    await clock.advance(CITY_STRIKE.source(false, card));
    await clock.advance(CITY_STRIKE.card(false, card));
    await clock.advance(CITY_STRIKE.line(false, card));
  };
  await aim("投石");
  await clock.advance(CITY_STRIKE.breachMs);
  await act(async () =>
    q(document, TESTIDS.cashFly(1))!.dispatchEvent(new Event("animationend", { bubbles: true })),
  );
  expect(useFxStore.getState().strike.frame?.loss?.origin).toBe("jinnang");
  const cash = engine.players[1].cash;
  const sounds = recordAudio();
  await cast();
  await aim("火烧连营");
  expect(engine.gameEvents.find((event) => event.kind === "jinnangAnnounced")).toMatchObject({
    fireWall: { sourceTileIndex: source.index, ownerSeats: [] },
    targetTiles: [],
  });
  expect(engine.gameEvents.some((event) => event.kind === "propertyDamaged")).toBe(false);
  expect(useFxStore.getState().strike.frame?.loss).toBeNull();
  await clock.advance(CITY_STRIKE.readoutMs);
  for (const { index: tile } of [source, first, second]) {
    const city = el.querySelector(TESTIDS.city(tile))!.getAttribute("aria-description")!;
    expect(city).toContain("无主");
    expect(city.includes("火烧连营目标")).toBe(tile === source.index);
    expect(city).not.toContain("火烧连营待结算");
  }
  expect(q(el, TESTIDS.noticeBanner)!.textContent).not.toMatch(/防 −|盾 −|\+\d+ 两/);
  expect(q(el, TESTIDS.noticeBanner)!.textContent).toContain("无城受击");
  await clock.advance(PUBLIC_CARDS.holdMs + PUBLIC_CARDS.exitMs);
  expect(el.querySelector(".public-card-slot")).toBeNull();
  expect(
    el.querySelector(TESTIDS.city(source.index))!.getAttribute("aria-description"),
  ).not.toContain("火烧连营目标");
  click(q(el, TESTIDS.pileBroadcast)!);
  const history = el.querySelector('[aria-label="最近回合播报"]')!.textContent;
  expect(history).toContain(`目标 · ${source.name} · 没有城池受击`);
  expect(q(el, TESTIDS.seatLocate(1))!.getAttribute("aria-label")).toContain(`现金 ${cash} 两`);
  expect(q(document, TESTIDS.cashFly(1))).toBeNull();
  expect(sounds).toEqual([]);
});

it("火烧连营依次退咸阳的盾、扣晋阳的盾防、误伤幽州，净化落线才熄火", async () => {
  using _size = measureStrikeBoard();
  // 这次选都后，咸阳、晋阳、幽州均为无主城。
  const engine = seedPlayingEngine(SEATS, 85);
  const [xianyang, jinyang, youzhou] = MAP.board.tiles.slice(1, 4);
  for (const [city, seat, level, defense] of [
    [xianyang, 2, 2, 26],
    [jinyang, 2, 3, 18],
    [youzhou, 1, 4, 8],
  ] as const) {
    applyPlant(engine, { kind: "grantProperty", seat, propertyId: city.propertyId, level });
    applyPlant(engine, { kind: "setDefense", seat, propertyId: city.propertyId, defense });
  }
  applyPlant(engine, { kind: "armPhase", activeIndex: 2, turnPhase: "AwaitingJinnang" });
  applyPlant(engine, { kind: "giveJinnang", seat: 2, cards: ["布防", "布防"] });
  const play = (cardId: string, target: number): GameCommand[] => {
    const card = { type: "useJinnang", cardId, handIndex: 0 } as const;
    return [card, { ...card, targets: [target] }];
  };
  for (const tile of [xianyang, jinyang])
    for (const command of play("布防", tile.index))
      expect(engine.submitCommand(command)).toBeUndefined();
  applyCityDamage(engine, engine.players[2], jinyang.propertyId, 4, null);
  applyPlant(engine, { kind: "armPhase", activeIndex: 1, turnPhase: "AwaitingJinnang" });
  applyPlant(engine, { kind: "placePlayer", seat: 1, position: youzhou.index });
  applyPlant(engine, { kind: "giveJinnang", seat: 1, cards: ["火烧连营", "净化"] });
  const { controller, el } = mountBattle(engine, <GameScreen withBroadcast />);
  click(q(el, TESTIDS.jinnangToggle)!);
  const sounds = recordAudio();
  const city = (tile: typeof jinyang) =>
    el.querySelector(TESTIDS.city(tile.index))!.getAttribute("aria-description")!;
  const cast = async (cardId: string) => {
    await act(async () => controller.play(...play(cardId, xianyang.index)));
    await clock.advance(CITY_STRIKE.source(false));
    await clock.advance(CITY_STRIKE.card(false));
    await clock.advance(CITY_STRIKE.line(false) - 1);
  };
  const result = (tile: typeof jinyang) => compactStrike(el, tile.index);
  await cast("火烧连营");
  expect(sounds).toEqual([]);
  expect(city(xianyang)).toContain("防御 26／30，护盾 6");
  expect(city(jinyang)).toContain(
    `防御 18／20，护盾 2，第 4 轮轮到${engine.players[2].guohao}时到期`,
  );
  expect(city(youzhou)).toContain("波及出牌者的城池");
  expect(city(xianyang)).not.toContain("燃烧剩余");
  await clock.advance(1);
  expect(city(xianyang)).toContain("防御 26／30，护盾 3");
  expect(city(jinyang)).toContain("防御 18／20，护盾 2");
  expect(city(youzhou)).not.toMatch(/扣防|燃烧剩余/);
  const firstShield = Math.round(CITY_STRIKE.barMs / 2);
  await clock.advance(firstShield);
  expect(city(jinyang)).toContain("防御 18／20，护盾 0");
  expect(city(youzhou)).toContain("防御 8／10");
  expect(result(jinyang)).toContain("−2");
  expect(result(jinyang)).not.toContain("−1");
  expect(strikeReadings(el, youzhou.index)).toEqual([]);
  expect(el.querySelector('[aria-label="最近回合播报"]')).toBeNull();
  expect(sounds).toEqual(["fireSweep"]);
  await clock.advance(CITY_STRIKE.barMs - firstShield);
  expect(city(xianyang)).toContain("防御 26／30，护盾 3");
  expect(city(jinyang)).toContain("防御 17／20，护盾 0");
  expect(city(youzhou)).toContain("防御 8／10");
  expect(result(xianyang)).toContain("−3");
  expect(result(jinyang)).toContain("−2−1");
  const award = `${engine.players[1].guohao}+5`;
  expect(result(jinyang)).not.toContain(award);
  await clock.advance(CITY_STRIKE.breachMs / 2);
  expect(city(youzhou)).toContain("防御 5／10");
  expect(result(youzhou)).toContain("−3");
  expect(city(youzhou)).toContain("波及出牌者的城池");
  expect(result(jinyang)).toContain(award);
  for (const tile of [xianyang, jinyang, youzhou])
    expect(city(tile)).toContain("燃烧剩余 3 次，距下次燃烧结算 3 个实际回合");
  expect(sounds).toEqual(["fireSweep", "cityHit"]);
  await clock.advance(CITY_STRIKE.breachMs / 2);
  expect(result(jinyang)).toContain(award);
  expect(result(xianyang)).not.toContain(award);
  expect(result(youzhou)).not.toContain(award);
  expect(q(el, TESTIDS.noticeBanner)!.textContent).not.toContain("+5 两");
  for (const [tile, defense] of [
    [xianyang, "26/30"],
    [jinyang, "17/20"],
    [youzhou, "5/10"],
  ] as const) {
    click(el.querySelector(TESTIDS.city(tile.index))!);
    expect(q(el, SCROLL_TESTIDS.tileDetailDefense)!.textContent).toBe(defense);
    expect(q(el, SCROLL_TESTIDS.tileDetailScroll)!.textContent).toContain("剩余 3 枚火焰标记");
  }
  click(el.querySelector(TESTIDS.city(xianyang.index))!);
  const changes = () => q(el, SCROLL_TESTIDS.tileDetailScroll)!.textContent;
  expect(changes()).toMatch(/布防.*盾 0→6.*火烧连营.*盾 6→3/);
  await cast("净化");
  expect(changes()).not.toContain("净化");
  expect(el.querySelectorAll("[data-fx-jinnang-line]")).toHaveLength(1);
  expect(city(xianyang)).toContain("燃烧剩余 3 次");
  expect(sounds).not.toContain("purify");
  await clock.advance(1);
  expect(city(xianyang)).toContain("防御 26／30，护盾 3");
  expect(city(xianyang)).not.toContain("燃烧剩余");
  expect(city(jinyang)).toContain("燃烧剩余 3 次");
  expect(changes()).toMatch(/净化.*火 3→0/);
  click(q(el, SCROLL_TESTIDS.scrollClose)!);
  expect(sounds).toEqual(["fireSweep", "cityHit", "coin", "purify"]);
  click(q(el, TESTIDS.pileBroadcast)!);
  const inspectPurify = () => {
    const row = Array.from(
      el.querySelectorAll<HTMLButtonElement>('[aria-label="最近回合播报"] button'),
    ).find((entry) => entry.textContent.includes("净化"))!;
    if (row.getAttribute("aria-expanded") !== "true") click(row);
    const detail = document.getElementById(row.getAttribute("aria-controls")!)!;
    expect(detail.textContent).toContain("咸阳");
    expect(detail.textContent).toContain("清除燃烧 3 枚");
    expect(detail.textContent).toContain(`${engine.players[1].guohao} 因「净化」摸到 1 张锦囊`);
  };
  inspectPurify();
  act(() => controller.resync(undefined, true));
  inspectPurify();
  expect(sounds.filter((sound) => sound === "purify")).toHaveLength(1);
});

it.each(["减动分批", "吸附合批"])(
  "零防长沙免伤，%s行军到末格仍能核对己城成都和江州退盾，无误伤奖励",
  async (mode) => {
    using _size = measureStrikeBoard();
    if (mode === "减动分批") changeMotion("reduce");
    // 席 2 和席 3 分别以长沙和江州为都，成都无主。
    const engine = seedPlayingEngine(SEATS, 85);
    const [changsha, jiangzhou, chengdu] = MAP.board.tiles.slice(19, 22);
    const fortify = { type: "useJinnang", cardId: "布防", handIndex: 0 } as const;
    applyPlant(engine, { kind: "armPhase", activeIndex: 3 });
    applyPlant(engine, { kind: "giveJinnang", seat: 3, cards: ["布防"] });
    engine.submitCommand(fortify);
    engine.submitCommand({ ...fortify, targets: [jiangzhou.index] });
    for (const op of [
      { kind: "armPhase", activeIndex: 1, turnPhase: "AwaitingJinnang" },
      { kind: "giveJinnang", seat: 1, cards: ["火烧连营"] },
      { kind: "placePlayer", seat: 1, position: chengdu.index },
      { kind: "setDefense", seat: 2, propertyId: changsha.propertyId, defense: 0 },
      { kind: "grantProperty", seat: 1, propertyId: chengdu.propertyId, level: 4 },
      { kind: "setDefense", seat: 1, propertyId: chengdu.propertyId, defense: 8 },
      { kind: "pinDice", channel: "march", values: [1] },
    ] satisfies PlantOp[])
      applyPlant(engine, op);
    const { controller, el } = mountBattle(engine);
    const sounds = recordAudio();
    click(q(el, TESTIDS.jinnangToggle)!);
    const play = { type: "useJinnang", cardId: "火烧连营", handIndex: 0 } as const;
    const target = { ...play, targets: [changsha.index] };
    const roll = { type: "rollAndMove" } as const;
    if (mode === "减动分批") {
      await act(async () => controller.play(play, target));
      await act(async () => controller.play(roll));
    } else {
      setSnapPin(true);
      try {
        await act(async () => controller.play(play, target, roll));
      } finally {
        setSnapPin(false);
      }
    }
    expect(useFxStore.getState().marchArrival).toMatchObject({ stage: "arrived", walked: 1 });
    expect(q(el, TESTIDS.jinnangToggle)!.getAttribute("aria-selected")).toBe("true");
    const city = (tile: typeof changsha) =>
      el.querySelector(TESTIDS.city(tile.index))!.getAttribute("aria-description")!;
    expect(city(changsha)).not.toContain("扣防");
    expect(city(chengdu)).toContain("扣防 3 点");
    expect(city(jiangzhou)).toContain("扣盾 3 点，扣防 0 点");
    expect(strikeReadings(el, changsha.index)).toEqual([]);
    expect(compactStrike(el, chengdu.index)).toContain("−3");
    expect(compactStrike(el, jiangzhou.index)).toContain("−3");
    expect(compactStrike(el, chengdu.index)).not.toContain("+");
    // 整手已静显，恢复动效也不补演旧火头。
    if (mode === "减动分批") changeMotion("no-preference");
    await clock.advance(CITY_STRIKE.fireSweepMs);
    expect(sounds).not.toContain("fireSweep");
  },
);

it.each([
  { mode: "归账", cash: 1, debit: 8, after: 8, net: "+7 两" },
  { mode: "查阅", cash: 15, debit: 15, after: 15, net: "±0 两" },
  { mode: "减动", cash: 14990, debit: 7502, after: 7503, net: "−7487 两" },
])(
  "火烧连营先得银再误伤己都城，保旗时不提前入账，按席显示净额 · $mode",
  async ({ mode, cash, debit, after, net }) => {
    using _size = measureStrikeBoard();
    const engine = seedPlayingEngine(SEATS, 654);
    const target = engine.players[0].capitalIndex;
    const capital = engine.players[1].capitalIndex;
    // 临淄、辽东两城相邻。幽打魏城先得 15 两，随后误伤己都，按得银后的现金实扣。
    for (const op of [
      { kind: "armPhase", activeIndex: 1 },
      { kind: "placePlayer", seat: 1, position: engine.board.at(target + 3).index },
      { kind: "giveJinnang", seat: 0, cards: [] },
      { kind: "giveJinnang", seat: 1, cards: ["火烧连营"] },
      { kind: "setDefense", seat: 1, propertyId: engine.board.at(capital).propertyId, defense: 1 },
      { kind: "setCash", seat: 1, cash },
    ] satisfies PlantOp[])
      applyPlant(engine, op);
    const { controller, el } = mountBattle(engine);
    const sounds = recordAudio();
    const balance = () => q(el, TESTIDS.seatLocate(1))!.getAttribute("aria-label");
    const receipt = () => compactStrike(el, capital);
    const play = { type: "useJinnang", cardId: "火烧连营", handIndex: 0 } as const;
    await act(async () => controller.play(play, { ...play, targets: [target] }));
    expect(engine.players[1].cash).toBe(after);
    for (const ms of [
      CITY_STRIKE.source(false),
      CITY_STRIKE.card(false),
      CITY_STRIKE.line(false),
      CITY_STRIKE.breachMs / 2,
      CITY_STRIKE.breachMs / 2,
      CITY_STRIKE.breachMs,
    ])
      await clock.advance(ms);
    expect(receipt()).toContain(`−${debit} 两`);
    expect(receipt()).toContain("国库");
    expect(compactStrike(el, target)).toContain("幽+15");
    expect(balance()).toContain(`现金 ${cash} 两`);
    if (mode === "查阅") await act(async () => click(el.querySelector(TESTIDS.city(capital))!));
    if (mode === "减动") changeMotion("reduce");
    if (mode === "归账") await clock.advance(CITY_STRIKE.retainedMs);
    expect(balance()).toContain(`现金 ${after} 两`);
    const seat = q(el, TESTIDS.seat(1))!;
    expect((mode === "减动" ? seat.querySelector('[role="status"]') : seat)?.textContent).toContain(
      net,
    );
    if (mode === "减动") {
      expect(q(el, TESTIDS.seatLocate(1))!.getAttribute("aria-description")).toMatch(
        /即时奖励 \+15 两，达标待结算.*都城失守 −7502 两，跌回目标以下/,
      );
      expect(balance()).toContain("还差 7497 两");
    }
    expect(compactStrike(el, target)).toContain("幽+15");
    expect(receipt()).toContain(`−${debit} 两`);
    if (mode !== "归账") await clock.advance(CITY_STRIKE.retainedMs);
    expect(sounds.filter((s) => s === "coin" || s === "pay")).toEqual(["pay", "coin"]);
  },
);

it("旁观火烧连营先指向无主目标，再逐城扣防，左翼城数和定位读数随各城接手逐次更新", async () => {
  using _size = measureStrikeBoard();
  const { engine, el, cast, source, first, second } = fireWallBattle("陇", { withBroadcast: true });
  click(q(el, TESTIDS.pileBroadcast)!);
  const sounds = recordAudio();
  const expectCities = (attacker: number, defender: number) => {
    for (const [seat, count] of [
      [1, attacker],
      [2, defender],
    ]) {
      const city = q(el, TESTIDS.seatAttr(seat, "city"))!;
      expect(city.textContent).toBe(String(count));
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
  const announcement = () =>
    el.querySelector('.sr-only[role="status"][aria-atomic="false"]')!.textContent;
  const history = () => el.querySelector('[aria-label="最近回合播报"]')!.textContent;
  const cash = () => q(el, TESTIDS.seatCash(1))!.textContent;
  const before = cash();
  await cast();
  expect(engine.players[1].properties).toHaveLength(3);
  expectCities(1, 3);
  expect(located()).toEqual([]);
  expect(strikeReadings(el, first.index)).toEqual([]);
  expect(strikeReadings(el, second.index)).toEqual([]);
  await clock.advance(CITY_STRIKE.source(false));
  expect(q(el, TESTIDS.noticeBanner)!.textContent).toContain("火烧连营");
  expect(document.querySelector(".public-card-flight")?.textContent).toContain("火烧连营");
  expect(city(source.index)).not.toContain("火烧连营目标");
  await clock.advance(CITY_STRIKE.card(false));
  expect(city(source.index)).toContain("火烧连营目标");
  expect(city(source.index)).toContain("无主");
  expect(city(source.index)).not.toContain("火烧连营待结算");
  await clock.advance(CITY_STRIKE.line(false) - 1);
  expect(history()).toContain(`目标 · ${source.name} · 受击范围 ${first.name}、${second.name}`);
  for (const [tile, defense] of [
    [first.index, 1],
    [second.index, 2],
  ]) {
    expect(city(tile)).toContain("火烧连营待结算");
    expect(city(tile)).toContain(`防御 ${defense}／`);
    expect(strikeReadings(el, tile)).toEqual([]);
  }
  expect(el.textContent).not.toContain("「火烧连营」生效");
  expect(sounds).toEqual([]);
  expect(cash()).toBe(before);
  await clock.advance(1);
  expect(strikeReadings(el, second.index)).toEqual([]);
  expect(sounds).toEqual(["fireSweep"]);
  expect(el.querySelectorAll(".fx-roof-flames")).toHaveLength(1);
  expect(compactStrike(el, first.index)).toContain("−1");
  // WebView 即使还没有派发 animationend，首笔实扣出现时也已交还牌面。
  expect(document.querySelector(".public-card-flight") === null).toBe(true);
  expect(city(source.index)).toContain("火烧连营目标");
  for (const tile of [first.index, second.index])
    expect(city(tile)).not.toContain("火烧连营待结算");
  expect(cash()).toBe(before);
  await clock.advance(CITY_STRIKE.breachMs / 2);
  expectCities(1, 3);
  expect(located()).toEqual([]);
  expect(city(first.index)).toContain("防御 0／40");
  expect(announcement()).toContain(`${first.name}，扣防 1 点，防御 0 点`);
  expect(announcement()).not.toContain(second.name);
  expect(strikeReadings(el, first.index)[0]).not.toContain(ownership);
  await clock.advance(CITY_STRIKE.vacateMs);
  expectCities(2, 2);
  expect(located()).toEqual([first.index]);
  expect(announcement()).toContain(`${first.name}，扣防 1 点，防御 40 点，陇累计伤害最高，接城`);
  expect(el.querySelectorAll(".fx-roof-flames")).toHaveLength(0);
  expect(strikeReadings(el, first.index)[0]).toContain(ownership);
  expect(strikeReadings(el, second.index)).toEqual([]);
  await clock.advance(CITY_STRIKE.takeoverMs);
  expectCities(2, 2);
  expect(compactStrike(el, second.index)).toContain("−2");
  expect(el.querySelectorAll(".fx-roof-flames")).toHaveLength(1);
  await clock.advance(CITY_STRIKE.breachMs / 2);
  await clock.advance(CITY_STRIKE.vacateMs);
  expectCities(3, 1);
  expect(located()).toEqual([first.index, second.index]);
  expect(strikeReadings(el, second.index)[0]).toContain(ownership);
  expect(history()).not.toContain("陇 +465 两");
  expect(cash()).toBe(before);
  await clock.advance(CITY_STRIKE.takeoverMs);
  expectCities(3, 1);
  expect(q(el, TESTIDS.seatLocate(1))!.getAttribute("aria-label")).toContain(
    `现金 ${engine.players[1].cash} 两`,
  );
  expect(q(el, TESTIDS.seat(1))!.textContent).toContain("+465 两");
  expect(history()).toContain("陇 +465 两");
  expect(sounds).toEqual(["fireSweep", "cityConquest", "coin"]);
  expect(q(el, TESTIDS.noticeBanner)!.textContent).not.toMatch(/累计伤害最高|同分先达到/);
  click(q(el, TESTIDS.seatLocateCancel)!);
  await act(async () => click(q(el, TESTIDS.topbarOverview)!));
  expect(cash()).toBe(String(engine.players[1].cash));
});

it.each(["减少动态效果", "中途查阅", "逐城易主"] as const)(
  "%s且手牌架展开，陇最后一击、梁接两城，逐城保留实扣与接城原因，按席归账一次",
  async (mode) => {
    using _size = measureStrikeBoard();
    if (mode === "减少动态效果") changeMotion("reduce");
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
      expect(compactStrike(el, first.index)).not.toContain("梁");
      if (mode === "中途查阅") {
        click(el.querySelector(TESTIDS.city(engine.players[1].capitalIndex))!);
        expect(
          el.querySelector(TESTIDS.city(second.index))!.getAttribute("aria-description"),
        ).not.toContain("梁持有");
        await act(async () => click(el.querySelector(TESTIDS.city(second.index))!));
        expect(q(el, SCROLL_TESTIDS.tileDetailDefense)!.textContent).toBe("40/40");
        click(q(el, SCROLL_TESTIDS.scrollClose)!);
      } else {
        for (const tile of [first.index, second.index]) {
          await clock.advance(CITY_STRIKE.breachMs / 2);
          await clock.advance(CITY_STRIKE.vacateMs);
          expect(el.querySelector(TESTIDS.city(tile))!.getAttribute("aria-description")).toContain(
            "梁持有",
          );
          await clock.advance(CITY_STRIKE.takeoverMs);
        }
      }
    }
    expect(q(el, TESTIDS.jinnangToggle)!.getAttribute("aria-selected")).toBe("true");
    expect(
      q(q(el, TESTIDS.handZone)!, TESTIDS.jinnangCard("冲车"))!.closest("[hidden]"),
    ).toBeNull();
    expect(strikeReadings(el, source.index)).toEqual([]);
    expect(
      el.querySelector(TESTIDS.city(source.index))!.getAttribute("aria-description"),
    ).toContain("无主");
    expect(compactStrike(el, first.index)).toContain("梁39");
    const equal = mode === "中途查阅";
    expect(compactStrike(el, second.index)).toContain(equal ? "梁20先" : "梁38");
    expect(q(el, TESTIDS.seat(1))!.textContent).toContain(equal ? "+244 两" : "+177 两");
    expect(q(el, TESTIDS.seat(3))!.textContent).toContain(equal ? "+221 两" : "+288 两");
    expect(useFxStore.getState().cashFlies).toEqual([]);
    for (const tile of [first.index, second.index]) {
      expect(el.querySelector(TESTIDS.city(tile))!.getAttribute("aria-description")).toContain(
        "梁持有，1 级，防御 40／40",
      );
    }
  },
);

it.each([1, LAG.scaleMax, "中途减动"] as const)(
  "三城连营 %s，手牌展开时逐城揭晓实扣和收益，末城交接后才按席归账",
  async (mode) => {
    using _size = measureStrikeBoard();
    const { engine, controller, el, cast, source, first, second } = fireWallBattle("梁");
    grantProperty(engine, 2, source.propertyId, 1);
    act(() => controller.resync());
    click(q(el, TESTIDS.jinnangToggle)!);
    await cast();
    const start = CITY_STRIKE.source(false);
    if (mode !== "中途减动") setCatchupScale(mode);
    await clock.advance(start);
    await clock.advance(CITY_STRIKE.card(false));
    await clock.advance(CITY_STRIKE.line(false));
    const read = (tile: typeof first) => compactStrike(el, tile.index);
    const description = (tile: typeof first) =>
      el.querySelector(TESTIDS.city(tile.index))!.getAttribute("aria-description")!;
    expect(read(source)).toContain("−3");
    expect(strikeReadings(el, first.index)).toEqual([]);
    expect(strikeReadings(el, second.index)).toEqual([]);
    expect(description(first)).toContain("防御 1／40");
    expect(description(second)).toContain("防御 2／40");
    expect(read(source)).not.toContain("陇+15");
    if (mode === "中途减动") {
      changeMotion("reduce");
      await settle();
    } else {
      const step = Math.round(CITY_STRIKE.breachMs / 3);
      await clock.advance(step);
      expect(read(source)).toContain("陇+15");
      expect(read(first)).toContain("−1");
      expect(strikeReadings(el, second.index)).toEqual([]);
      await clock.advance(step);
      await clock.advance(CITY_STRIKE.vacateMs);
      expect(read(first)).toContain("梁39");
      expect(description(first)).toContain("陇最后一击");
      expect(description(first)).not.toContain("奖励");
      expect(description(second)).toContain("防御 2／40");
      await clock.advance(CITY_STRIKE.takeoverMs);
      expect(read(first)).toContain("陇+5");
      expect(description(first)).toMatch(
        /陇.*即时奖励 5 两.*攻陷奖励 75 两.*结算奖励 4 两.*梁.*结算奖励 146 两/,
      );
      expect(description(second)).not.toContain("奖励");
      expect(read(second)).toContain("−2");
      await clock.advance(CITY_STRIKE.breachMs - step * 2);
      await clock.advance(CITY_STRIKE.vacateMs);
      expect(read(first)).toContain("梁39");
      expect(read(second)).toContain("梁38");
      expect(read(second)).not.toContain("陇+10");
      expect(q(el, TESTIDS.seat(1))!.textContent).not.toContain("+192 两");
      await clock.advance(CITY_STRIKE.takeoverMs);
    }
    expect(read(source)).toContain("陇+15");
    expect(read(first)).toContain("陇+5");
    expect(read(second)).toContain("陇+10");
    expect(description(second)).toMatch(
      /陇.*即时奖励 10 两.*攻陷奖励 75 两.*结算奖励 8 两.*梁.*结算奖励 142 两/,
    );
    expect(q(el, TESTIDS.seat(1))!.textContent).toContain("+192 两");
    expect(q(el, TESTIDS.seat(3))!.textContent).toContain("+288 两");
    expect(q(el, TESTIDS.jinnangToggle)!.getAttribute("aria-selected")).toBe("true");
  },
);

it.each(["开启减动", "展开本次播报", "展开反识破播报"])(
  "识破入叠中%s才提前揭晓终判，新行动不等旧牌",
  async (trigger) => {
    const restore = trigger === "展开反识破播报";
    const engine = seedPlayingEngine();
    for (const op of [
      { kind: "armPhase", activeIndex: 1 },
      { kind: "setBot", seat: 1, bot: false },
      { kind: "setBot", seat: 2, bot: false },
      { kind: "giveJinnang", seat: 0, cards: [] },
      {
        kind: "giveJinnang",
        seat: 1,
        cards: restore ? ["横征暴敛", "识破诡计", "急行令"] : ["横征暴敛", "急行令"],
      },
      { kind: "giveJinnang", seat: 2, cards: ["识破诡计"] },
      { kind: "giveJinnang", seat: 3, cards: [] },
    ] satisfies PlantOp[])
      applyPlant(engine, op);
    const { controller, el } = mountBattle(engine, <GameScreen withBroadcast />);
    click(q(el, TESTIDS.pileBroadcast)!);
    const history = () => el.querySelector('[aria-label="最近回合播报"]')!.textContent;
    await act(async () => {
      const chain: GameCommand[] = [
        { type: "useJinnang", cardId: "横征暴敛" },
        { type: "respondReaction", seat: 2, use: true, cardId: "识破诡计" },
      ];
      if (restore) chain.push({ type: "respondReaction", seat: 1, use: true, cardId: "识破诡计" });
      controller.play(...chain);
    });
    expect(engine.pendingReaction).toBeNull();
    expect(controller.fxBusy).toBe(true);
    expect(history()).toContain("横征暴敛");
    expect(history()).not.toMatch(/失效|作废|落空|恢复生效/);
    if (trigger === "开启减动") changeMotion("reduce");
    else click(el.querySelector('[aria-label="最近回合播报"] button[aria-expanded]')!);
    await settle();
    expect(controller.fxBusy).toBe(false);
    expect(useFxStore.getState().publicCards?.table).toMatchObject({
      root: { seat: 1, cardId: "横征暴敛" },
      responses: (restore ? [2, 1] : [2]).map((seat) => ({ seat, cardId: "识破诡计" })),
      stage: restore ? "restored" : "voided",
    });
    expect(history()).toContain(restore ? "恢复生效" : "原来的锦囊失效");
    if (trigger === "开启减动") changeMotion("no-preference");
    await act(async () => controller.play({ type: "useJinnang", cardId: "急行令" }));
    expect(useFxStore.getState().publicCards?.table).toMatchObject({
      root: { seat: 1, cardId: "急行令" },
    });
  },
);

it("横征作废后寻宝，前台长帧跨过整段亮牌仍先读到得宝和件数，再亮布防", async () => {
  const engine = seedPlayingEngine();
  for (const op of [
    { kind: "armPhase", activeIndex: 1 },
    { kind: "giveJinnang", seat: 0, cards: ["识破诡计"] },
    { kind: "giveJinnang", seat: 1, cards: ["横征暴敛", "寻宝", "布防"] },
    { kind: "giveJinnang", seat: 2, cards: [] },
    { kind: "giveJinnang", seat: 3, cards: [] },
  ] satisfies PlantOp[])
    applyPlant(engine, op);
  engine.dice.setRngState(45);
  const fortify = { type: "useJinnang", cardId: "布防" } as const;
  const { controller, el } = mountBattle(engine, <GameScreen withBroadcast />);
  click(q(el, TESTIDS.pileBroadcast)!);
  await act(async () => controller.play({ type: "useJinnang", cardId: "横征暴敛" }));
  await clock.advance(PUBLIC_CARDS.enterMs);
  expect(q(el, TESTIDS.reactionText)?.textContent).toContain("横征暴敛");
  await act(async () => {
    controller.play(
      { type: "respondReaction", seat: 0, use: true, cardId: "识破诡计" },
      { type: "useJinnang", cardId: "寻宝" },
      fortify,
      { ...fortify, targets: [engine.players[1].capitalIndex] },
    );
  });
  await clock.advance(PUBLIC_CARDS.enterMs);
  expect(el.querySelector(".public-card-table")?.getAttribute("aria-label")).toContain(
    `魏用识破诡计应对${engine.players[1].guohao}的横征暴敛，原来的锦囊失效`,
  );
  expect(q(el, TESTIDS.publicReactionStatus)?.textContent).toContain("无人扣款");
  expect(q(el, TESTIDS.treasureExploration) === null).toBe(true);
  await clock.advance(PUBLIC_CARDS.holdMs);
  expect(q(el, TESTIDS.treasureExploration)?.textContent).toContain("原骰 6 点");
  expect(q(el, TESTIDS.publicReactionStatus) === null).toBe(true);
  // 安卓前台两帧之间原骰、拼点和退场计时均到期，下一帧要能看到判词。
  await clock.advance(2188);
  await act(async () => nextFrame());
  await clock.advance(FX.treasureExplorationMs / 2);
  const visible = el.querySelectorAll(
    `[data-testid="${TESTIDS.treasureExploration}"] p[aria-hidden="false"]`,
  );
  const lines = Array.from(visible, (line) => line.textContent);
  expect(lines).toContain("获得珍宝");
  expect(lines).toContain("持有珍宝共 3 件");
  await clock.advance(FX.treasureExplorationMs / 2);
  await clock.advance(CITY_STRIKE.source(false));
  expect(el.querySelector(".public-card-table")?.getAttribute("aria-label")).toContain("打出布防");
});

it("识破判词停留时草选下一张牌，立即静读已确认的寻宝且不补飞或补印", async () => {
  const engine = seedPlayingEngine();
  for (const op of [
    { kind: "armPhase", activeIndex: 0 },
    { kind: "setBot", seat: 1, bot: false },
    { kind: "giveJinnang", seat: 0, cards: ["横征暴敛", "寻宝", "急行令"] },
    { kind: "giveJinnang", seat: 1, cards: ["识破诡计"] },
    { kind: "giveJinnang", seat: 2, cards: [] },
    { kind: "giveJinnang", seat: 3, cards: [] },
  ] satisfies PlantOp[])
    applyPlant(engine, op);
  engine.dice.setRngState(45);
  const { controller, el } = mountBattle(engine, <GameScreen withBroadcast />);
  click(q(el, TESTIDS.jinnangToggle)!);
  await act(async () => {
    controller.play(
      { type: "useJinnang", cardId: "横征暴敛" },
      { type: "respondReaction", seat: 1, use: true, cardId: "识破诡计" },
      { type: "useJinnang", cardId: "寻宝" },
    );
  });
  await clock.advance(PUBLIC_CARDS.enterMs);
  await clock.advance(PUBLIC_CARDS.enterMs);
  expect(q(el, TESTIDS.publicReactionStatus)?.textContent).toBeUndefined();
  click(q(el, TESTIDS.pileBroadcast)!);
  expect(q(el, TESTIDS.publicReactionStatus)?.textContent).toContain("无人扣款");
  click(q(el, TESTIDS.jinnangToggle)!);
  click(q(el, TESTIDS.jinnangCard("急行令"))!);
  expect(controller.seatView.jinnang?.selectedHandIndex).toBe(0);
  expect(q(el, TESTIDS.treasureExploration)?.textContent).toContain("获得珍宝");
  await clock.advance(PUBLIC_CARDS.holdMs);
  expect(q(document, TESTIDS.treasureFlight(0)) === null).toBe(true);
  expect(q(document, TESTIDS.fxSeal("得")) === null).toBe(true);
});

it("断粮等拆招终判才落在目标棋上，切换减动不会补演", async () => {
  const engine = seedPlayingEngine();
  for (const op of [
    { kind: "armPhase", activeIndex: 1, turnPhase: "AwaitingJinnang" },
    { kind: "setBot", seat: 1, bot: false },
    { kind: "setBot", seat: 2, bot: false },
    { kind: "giveJinnang", seat: 0, cards: [] },
    { kind: "giveJinnang", seat: 1, cards: ["兵粮寸断", "识破诡计", "急行令"] },
    { kind: "giveJinnang", seat: 2, cards: ["识破诡计"] },
    { kind: "giveJinnang", seat: 3, cards: [] },
  ] satisfies PlantOp[])
    applyPlant(engine, op);
  const { controller, el } = mountBattle(engine);
  const motion = () => el.querySelector('[data-card-motion="skipDraw"]');
  const play = { type: "useJinnang", cardId: "兵粮寸断" } as const;
  await act(async () => controller.play(play, { ...play, targets: [2] }));
  expect(motion()).toBeNull();
  const counter = { type: "respondReaction", use: true, cardId: "识破诡计" } as const;
  await act(async () => controller.play({ ...counter, seat: 2 }));
  expect(motion()).toBeNull();
  await act(async () => controller.play({ ...counter, seat: 1 }));
  for (let i = 0; i < 4; i++) await clock.advance(PUBLIC_CARDS.enterMs);
  expect(useFxStore.getState().publicCards?.table.stage).toBe("restored");
  expect(motion()?.getAttribute("data-tile")).toBe(String(engine.players[2].position));
  changeMotion("reduce");
  await settle();
  expect(motion()).toBeNull();
  changeMotion("no-preference");
  await settle();
  expect(motion()).toBeNull();
});

it.each(["第一张", "第二张"])(
  "同批两张兵粮寸断先后被识破，展开%s只揭晓本次落空",
  async (choice) => {
    const engine = seedPlayingEngine();
    for (const op of [
      { kind: "armPhase", activeIndex: 1, turnPhase: "AwaitingJinnang" },
      { kind: "setBot", seat: 2, bot: false },
      { kind: "giveJinnang", seat: 1, cards: ["兵粮寸断", "兵粮寸断", "急行令"] },
      { kind: "giveJinnang", seat: 2, cards: ["识破诡计", "识破诡计"] },
    ] satisfies PlantOp[])
      applyPlant(engine, op);
    const { controller, el } = mountBattle(engine, <GameScreen withBroadcast />);
    click(q(el, TESTIDS.pileBroadcast)!);
    const play = { type: "useJinnang", cardId: "兵粮寸断", handIndex: 0 } as const;
    const chain: GameCommand[] = [
      play,
      { ...play, targets: [2] },
      { type: "respondReaction", seat: 2, use: true, cardId: "识破诡计", handIndex: 0 },
    ];
    const sounds = recordAudio();
    await act(async () => controller.play(...chain, ...chain));
    const rows = () =>
      Array.from(el.querySelectorAll('[aria-label="最近回合播报"] button[aria-expanded]')).filter(
        (entry) => entry.textContent?.includes("兵粮寸断"),
      );
    expect(rows()).toHaveLength(1);
    const first = rows()[0];
    if (choice === "第二张") {
      await clock.advance(PUBLIC_CARDS.enterMs);
      await clock.advance(PUBLIC_CARDS.enterMs);
      await clock.advance(PUBLIC_CARDS.readMs);
      expect(first.textContent).toContain("原来的锦囊落空");
      expect(rows()).toHaveLength(2);
    }
    const opened = rows()[0];
    expect(opened.textContent).not.toMatch(/失效|作废|落空/);
    click(opened);
    await settle();
    expect(opened.textContent).toContain("原来的锦囊落空");
    if (choice === "第一张") expect(rows()[0].textContent).not.toMatch(/失效|作废|落空/);
    await clock.advance(PUBLIC_CARDS.enterMs);
    await clock.advance(PUBLIC_CARDS.enterMs);
    expect(rows()).toHaveLength(2);
    expect(rows().every((row) => row.textContent?.includes("原来的锦囊落空"))).toBe(true);
    await clock.advance(PUBLIC_CARDS.readMs);
    expect(sounds.filter((event) => event === "jinnangCountered")).toHaveLength(1);
  },
);

it("旁观六张拆招途中开拦检，旧判词仅在收起应答回播报后可读", async () => {
  const engine = seedPlayingEngine([
    SEATS[0],
    { name: "座 2", guohao: "青", isBot: false },
    { name: "座 3", guohao: "衮", isBot: false },
  ]);
  const [start, checkpoint, target] = unownedRoute(engine, 3);
  for (const op of [
    { kind: "armPhase", activeIndex: 1, turnPhase: "AwaitingJinnang" },
    { kind: "placePlayer", seat: 1, position: start.index },
    { kind: "grantProperty", seat: 0, propertyId: checkpoint.propertyId, level: 1 },
    { kind: "grantProperty", seat: 2, propertyId: target.propertyId, level: 1 },
    { kind: "giveJinnang", seat: 0, cards: ["半路杀出"] },
    { kind: "giveJinnang", seat: 1, cards: ["冲车", "识破诡计", "识破诡计"] },
    { kind: "giveJinnang", seat: 2, cards: ["识破诡计", "识破诡计", "识破诡计"] },
    { kind: "pinDice", channel: "march", values: [2] },
  ] satisfies PlantOp[])
    applyPlant(engine, op);
  const { controller, el } = mountBattle(engine, <GameScreen withBroadcast />);
  click(q(el, TESTIDS.pileBroadcast)!);
  const play = { type: "useJinnang", cardId: "冲车" } as const;
  await act(async () => {
    controller.play(
      play,
      { ...play, targets: [target.index] },
      ...[2, 1, 2, 1, 2].map(
        (seat) => ({ type: "respondReaction", seat, use: true, cardId: "识破诡计" }) as const,
      ),
    );
  });
  expect(controller.fxBusy).toBe(true);
  await act(async () => controller.play({ type: "rollAndMove" }));
  expect(q(el, TESTIDS.reactionText)?.textContent).toContain(`青 途经${checkpoint.name}`);
  const prior = () => el.querySelector('[aria-label="上次识破结果"]')?.textContent;
  expect(prior()).toBeUndefined();
  const deadline = useGameStore.getState().reactionDeadlineAt;
  expect(q(el, TESTIDS.reactionConfirm)!.hasAttribute("disabled")).toBe(false);
  click(q(el, TESTIDS.reactionMinimize)!);
  expect(prior()).toContain("衮 识破青的「冲车」，原来的锦囊失效");
  expect(prior()).toContain(`${target.name} · 防御和护盾不变`);
  expect(prior()).toContain("衮→青→衮→青→衮");
  click(q(el, TESTIDS.reactionEntry)!);
  expect(prior()).toBeUndefined();
  expect(useGameStore.getState().reactionDeadlineAt).toBe(deadline);
  click(q(el, TESTIDS.reactionConfirm)!);
  expect(engine.players[1].position).toBe(checkpoint.index);
  expect(engine.players[0].jinnangHand).toEqual([]);
  expect(prior()).toBeUndefined();
});

it("技能页限时识破冲车，原城免损，收窗后跟随出牌者走到落点", async () => {
  const game = seedPlayingEngine();
  const [start, end, target] = unownedRoute(game, 3);
  armPhase(game, { activeIndex: 1, turnPhase: "AwaitingJinnang" });
  placePlayer(game, 1, start.index);
  grantProperty(game, 0, target.propertyId, 1);
  giveJinnang(game, 0, ["识破诡计"]);
  giveJinnang(game, 1, ["冲车"]);
  pinDice(game, "march", [1]);
  const { controller, el } = mountBattle(game, <GameScreen withBroadcast />);
  click(q(el, TESTIDS.pileSkills)!);
  const broadcast = () => el.querySelector('[aria-label="最近回合播报"], [aria-label="事件播报"]');
  const play = { type: "useJinnang", cardId: "冲车" } as const;
  await act(async () => controller.play(play, { ...play, targets: [target.index] }));
  expect(broadcast()).toBeNull();
  expect(q(el, TESTIDS.reactionText)!.textContent).toContain(target.name);
  expect(q(el, TESTIDS.reactionTimer)).not.toBeNull();
  await clock.advance(CITY_STRIKE.source(false, "冲车"));
  await clock.advance(CITY_STRIKE.card(false, "冲车"));
  expect(siegeTargets(el)).toEqual([target.index]);
  expect(el.querySelector(".fx-city-ram")).toBeNull();
  click(q(el, TESTIDS.reactionConfirm)!);
  expect(game.pendingReaction).toBeNull();
  expect(game.players[0].jinnangHand).toBeEmpty();
  expect(el.querySelector(TESTIDS.city(target.index))!.getAttribute("aria-description")).toContain(
    "防御 40／40",
  );
  expect(broadcast()).toBeNull();
  await act(async () => controller.play({ type: "rollAndMove" }));
  await act(nextFrame);
  await clock.frames(MARCH.maxSegMs);
  expect(broadcast()).toBeNull();
  expect(q(el, TESTIDS.pileSkills)!.getAttribute("aria-selected")).toBe("true");
  expect(el.querySelector('[aria-label="行军进度"]')!.textContent).toContain(`到达${end.name}`);
  click(q(el, TESTIDS.pileBroadcast)!);
  expect(el.querySelector('[aria-label="最近回合播报"]')!.textContent).toMatch(/到达.*冲车.*失效/);
});

it.each(["减动分批", "亮牌时开启减动", "减动合批", "轮末吸附"])(
  "冲车被识破，%s终判自行退场，掷骰不补牌",
  async (delivery) => {
    const snap = delivery === "轮末吸附";
    const switchMotion = delivery === "亮牌时开启减动";
    if (!snap && !switchMotion) changeMotion("reduce");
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
    const { controller, el } = mountBattle(engine);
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
    } else if (delivery === "减动分批" || switchMotion) {
      await act(async () => controller.play(chain[0], chain[1]));
      if (switchMotion) {
        await clock.advance(CITY_STRIKE.source(true, "冲车"));
        expect(banner.textContent).toContain("冲车");
        expect(siegeTargets(el)).toEqual([]);
        changeMotion("reduce");
      }
      expect(siegeTargets(el)).toEqual([tileIndex]);
      expect(banner.textContent).not.toContain("识破诡计");
      await act(async () => controller.play(chain[2]));
      const city = () =>
        el.querySelector(TESTIDS.city(tileIndex))!.getAttribute("aria-description");
      expect(city()).toContain("免损");
      expect(banner.querySelector(".public-card-table")?.getAttribute("aria-label")).toBe(
        `${engine.players[1].guohao}打出冲车，${engine.players[2].guohao}用识破诡计应对${engine.players[1].guohao}的冲车，原来的锦囊失效`,
      );
      await clock.advance(4200);
      expect(siegeTargets(el)).toEqual([]);
      expect(city()).not.toContain("免损");
      expect(banner.querySelector(".public-card-slot")).toBeNull();
      await act(async () => controller.play(roll));
    } else {
      await act(async () => controller.play(...chain, roll));
    }
    expect(q(el, TESTIDS.jinnangToggle)?.getAttribute("aria-selected")).toBe("true");
    expect(useFxStore.getState().marchArrival?.tileIndex).toBe(arrival);
    expect(banner.textContent).not.toMatch(/冲车|识破诡计|失效/);
    await clock.advance(4200);
    expect(banner.textContent).not.toMatch(/冲车|识破诡计|失效/);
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
    const { controller, el } = mountBattle(engine);
    click(q(el, TESTIDS.jinnangToggle)!);
    await act(async () => {
      controller.play(
        { type: "useJinnang", cardId: "寻宝", handIndex: 0 },
        { type: "rollAndMove" },
      );
    });
    expect(q(el, TESTIDS.jinnangToggle)?.getAttribute("aria-selected")).toBe("true");
    const result = () => q(el, TESTIDS.treasureExploration)?.textContent;
    expect(result()).toContain("原骰 6 点");
    expect(result()).toContain("6 级");
    expect(result()).toContain("获得珍宝");
    expect(document.querySelector(".exploration-flight") !== null).toBe(motion === "no-preference");
    await clock.advanceWithPaint(FX.treasureExplorationMs, 2 * FX.sealSlamMs);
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
    // 起手只发一级珍宝，选两件不会在开局发走的珍宝。
    setTreasureDeck(engine, takeTreasures(engine, "青囊书残卷", "小斛"));
    engine.dice.setRngState(28);
    const { controller, el } = mountBattle(engine, <GameScreen withBroadcast={mode === "合批"} />);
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
    if (mode === "分批") {
      click(el.querySelector(TESTIDS.city(unownedRoute(engine, 1)[0].index))!);
    } else {
      click(q(el, TESTIDS.pileBroadcast)!);
      // 查另一笔已公开的摸牌，不应提前结束正在揭晓的寻宝。
      const draw = [
        ...el.querySelectorAll('[aria-label="最近回合播报"] button[aria-expanded]'),
      ].find((entry) => entry.textContent.includes("摸锦囊"))!;
      click(draw);
      expect(draw.getAttribute("aria-expanded")).toBe("true");
    }
    expect(result()).toContain("青囊书残卷");
    expect(firstFlight.isConnected).toBe(true);
    land();
    expect(sounds.filter((sound) => sound === "stamp")).toHaveLength(1);
    await clock.advanceWithPaint(FX.treasureExplorationMs, 2 * FX.sealSlamMs);
    expect(result()).toContain("小斛");
    expect(result()).toContain("共 4 件");
    expect(firstFlight.isConnected).toBe(false);
    expect(q(document, TESTIDS.treasureFlight(1)) !== null).toBe(true);
    land();
    await clock.advanceWithPaint(FX.treasureExplorationMs, 2 * FX.sealSlamMs);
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
  const { el } = mountBattle(engine);
  const cityName = engine.board.at(tileIndex).name;
  const marked = el.querySelector(`[data-tile="${tileIndex}"]`);
  expect(marked!.getAttribute("aria-description")).toContain("锦囊目标城，待结算");
  expect(marked!.getAttribute("aria-description")).not.toContain("火烧连营待结算");
  expect(q(el, TESTIDS.reactionText)!.textContent).toContain(`目标城池 ${cityName}`);
});

it("连续识破冲车，预选和同窗重开先读本环指向与判词，保留原目标和防盾", () => {
  const engine = seedPlayingEngine([SEATS[0], { name: "座 2", guohao: "东吴", isBot: false }]);
  const target = engine.board.at(engine.players[1].capitalIndex);
  applyPlant(engine, { kind: "armPhase", activeIndex: 1, turnPhase: "AwaitingJinnang" });
  applyPlant(engine, { kind: "giveJinnang", seat: 1, cards: ["布防"] });
  const fortify = { type: "useJinnang", cardId: "布防", handIndex: 0 } as const;
  expect(engine.submitCommand(fortify)).toBeUndefined();
  expect(engine.submitCommand({ ...fortify, targets: [target.index] })).toBeUndefined();
  const others = engine.jinnangDeck.filter((card) => card !== "识破诡计" && card !== "冲车");
  for (const op of [
    { kind: "armPhase", activeIndex: 0, turnPhase: "AwaitingJinnang" },
    { kind: "placePlayer", seat: 0, position: engine.board.at(target.index - 2).index },
    {
      kind: "giveJinnang",
      seat: 0,
      cards: ["冲车", "识破诡计", "识破诡计", ...others.slice(0, 33)],
    },
    { kind: "giveJinnang", seat: 1, cards: ["识破诡计", "识破诡计"] },
  ] satisfies PlantOp[])
    applyPlant(engine, op);
  const play = { type: "useJinnang", cardId: "冲车", handIndex: 0 } as const;
  expect(engine.submitCommand(play)).toBeUndefined();
  expect(engine.submitCommand({ ...play, targets: [target.index] })).toBeUndefined();
  for (const seat of [1, 0, 1])
    expect(engine.respondReaction(seat, true, "识破诡计", 0)).toBeUndefined();
  const { el } = mountBattle(engine);
  const card = () => q(q(el, TESTIDS.reactionHand)!, TESTIDS.jinnangCard("识破诡计"))!;
  const check = () => {
    expect(card().getAttribute("aria-pressed")).toBe("true");
    expect(q(el, TESTIDS.reactionConfirm)!.hasAttribute("disabled")).toBe(false);
    const city = el.querySelector(TESTIDS.city(target.index))!;
    expect(city.hasAttribute("data-city-readout")).toBe(true);
    expect(city.getAttribute("aria-description")).toContain("护盾 6");
    const [announcement, verdict] = q(el, TESTIDS.reactionText)!.textContent!.split("若生效");
    expect(announcement).toContain("目标 魏 的「识破诡计」");
    expect(verdict).toContain("识破 魏 的「冲车」");
    expect(verdict).toContain(`目标城池 ${target.name} · 城主 东吴`);
  };
  check();
  click(q(el, TESTIDS.reactionMinimize)!);
  click(q(el, TESTIDS.reactionEntry)!);
  check();
});

it("合批收到额外回合摸牌并连续打出，手牌和牌库立即显示实际余量", async () => {
  const engine = seedPlayingEngine();
  // 首回合走一格，额外回合掷出一点并叠加两张急行令，再走五格。
  const [start, first, next, , , , landing] = unownedRoute(engine, 7);
  for (const op of [
    { kind: "armPhase", activeIndex: 0, turnPhase: "AwaitingJinnang" },
    { kind: "placePlayer", seat: 0, position: start.index },
    { kind: "grantProperty", seat: 0, propertyId: first.propertyId, level: 4 },
    { kind: "grantProperty", seat: 0, propertyId: next.propertyId, level: 1 },
    { kind: "giveJinnang", seat: 0, cards: ["挟天子以令诸侯"] },
    { kind: "setJinnangPiles", deck: ["寻宝", "急行令", "急行令"], discard: [] },
    { kind: "pinDice", channel: "march", values: [1, 1] },
  ] satisfies PlantOp[])
    applyPlant(engine, op);
  expect(engine.submitCommand({ type: "useJinnang", cardId: "挟天子以令诸侯" })).toBeUndefined();
  const { controller, el } = mountBattle(engine);
  const roll = { type: "rollAndMove" } as const;
  const play = { type: "useJinnang", cardId: "急行令", handIndex: 0 } as const;
  await act(async () => controller.play(roll, play, play, roll));
  expect(engine.activePlayer.position).toBe(landing.index);
  expect(controller.seatView.snapshot.players[0].jinnangHand).toEqual([]);
  const count = () => q(el, TESTIDS.seatLocate(0))!.getAttribute("aria-label");
  expect(count()).toContain("锦囊 0 张");
  expect(marchStartTile(engine.players[0].id)).toBe(start.index);
  click(q(el, TESTIDS.settingsButton)!);
  await settle();
  click(q(document, TESTIDS.settingsJinnangPiles)!);
  await settle();
  const piles = q(document, TESTIDS.jinnangPiles)!;
  expect(piles.textContent).toContain("牌库余 1 张");
});

/** 行军者带着识破落在满级己城，下席立即摸到横征。 */
function mountMarchCounter(engine: GameEngine, seat: number) {
  const [start, own] = unownedRoute(engine, 2);
  for (const op of [
    { kind: "armPhase", activeIndex: seat, turnPhase: "Roll" },
    { kind: "placePlayer", seat, position: start.index },
    { kind: "grantProperty", seat, propertyId: own.propertyId, level: 4 },
    { kind: "setBot", seat, bot: false },
    { kind: "setJinnangPiles", deck: ["急行令", "横征暴敛"], discard: [] },
    { kind: "pinDice", channel: "march", values: [1] },
  ] satisfies PlantOp[])
    applyPlant(engine, op);
  for (const index of engine.players.keys())
    applyPlant(engine, {
      kind: "giveJinnang",
      seat: index,
      cards: index === seat ? ["识破诡计"] : [],
    });
  return { ...mountBattle(engine), start };
}

it("前一段行军未走完，仍可用手中的识破应答下席的横征", async () => {
  const engine = seedPlayingEngine(SEATS.slice(0, 2));
  const { controller, el, start } = mountMarchCounter(engine, 0);
  click(q(el, TESTIDS.jinnangToggle)!);
  await act(async () => controller.play({ type: "rollAndMove" }));
  const count = () => q(el, TESTIDS.seatLocate(0))!.getAttribute("aria-label");
  expect(count()).toContain("锦囊 1 张");
  await act(async () => controller.play({ type: "useJinnang", cardId: "横征暴敛" }));
  const reply = q(q(el, TESTIDS.reactionHand)!, TESTIDS.jinnangCard("识破诡计"))!;
  expect(reply.getAttribute("data-hand-index")).toBe("0");
  expect(count()).toContain("锦囊 1 张");
  expect(q(el, TESTIDS.jinnangToggle)!.getAttribute("aria-label")).toContain("1 张");
  click(q(el, TESTIDS.reactionConfirm)!);
  expect(engine.pendingReaction).toBeNull();
  expect(engine.players[0].jinnangHand).toEqual([]);
  expect(count()).toContain("锦囊 0 张");
  expect(marchStartTile(engine.players[0].id)).toBe(start.index);
});

it("旁观席只收到匿名收窗和实际扣牌，行军中的席位只扣一次识破", async () => {
  const { controller, el } = mountMarchCounter(seedPlayingEngine(), 1);
  await act(async () => controller.play({ type: "rollAndMove" }));
  await act(async () =>
    controller.play(
      { type: "useJinnang", cardId: "横征暴敛" },
      { type: "respondReaction", seat: 1, use: true, cardId: "识破诡计", handIndex: 0 },
    ),
  );
  expect(useNetStore.getState().lastEvents).toContainEqual(
    expect.objectContaining({
      kind: "reactionAnswered",
      seat: null,
      spentCards: [{ seat: 1, cardId: "识破诡计" }],
    }),
  );
  const count = (seat: number) => q(el, TESTIDS.seatLocate(seat))!.getAttribute("aria-label");
  expect(count(1)).toContain("锦囊 1 张");
  expect(count(2)).toContain("锦囊 0 张");
  await act(nextFrame);
  await clock.frames(MARCH.maxSegMs);
  expect(count(2)).toContain("锦囊 2 张");
  await clock.advance(FX.handDrawMs);
  expect(useFxStore.getState().publicCards?.table).toMatchObject({
    root: { seat: 2, cardId: "横征暴敛" },
  });
  expect(count(2)).toContain("锦囊 1 张");
  expect(count(1)).toContain("锦囊 1 张");
  await clock.advance(PUBLIC_CARDS.enterMs);
  expect(count(1)).toContain("锦囊 0 张");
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
  const { controller, el } = mountBattle(engine);
  click(q(el, TESTIDS.reactionMinimize)!);
  click(q(el, TESTIDS.pileTreasures)!);
  const panel = el.querySelector('aside[aria-label="对局操作"]')!;
  const current = panel.querySelector('[aria-label="行军进度"]');
  expect(current?.textContent).toContain(mover.guohao);
  expect(current?.textContent).toContain(`暂驻${checkpoint.name}`);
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

it.each([
  ["追击得 1 张", "多城"],
  ["追击得 0 张", "空堆"],
  ["只换目标", "未中"],
])("文和乱武在城况结清后才由魏转向吴，归座保留%s", async (result, scenario) => {
  const engine = seedPlayingEngine(
    ["魏", "蜀", "吴"].map((guohao) => ({ name: guohao, guohao, isBot: false })),
  );
  armPhase(engine, { round: 8, turnNumber: 22, activeIndex: 0, turnPhase: "AwaitingJinnang" });
  armFirstTrend(engine, "文和乱武");
  const [shu, wei, second] = unownedRoute(engine, 3);
  grantProperty(engine, 1, shu.propertyId, 1);
  for (const tile of [wei, second]) grantProperty(engine, 0, tile.propertyId, 1);
  giveJinnang(engine, 0, ["投石"]);
  giveJinnang(engine, 1, []);
  giveJinnang(engine, 2, []);
  setJinnangPiles(engine, ["布防", "急行令"], []);
  const first = { type: "useJinnang", cardId: "投石" } as const;
  expect(engine.submitCommand(first)).toBeUndefined();
  expect(engine.submitCommand({ ...first, targets: [shu.index] })).toBeUndefined();
  armPhase(engine, { turnNumber: 24, activeIndex: 2, turnPhase: "AwaitingJinnang" });
  const multi = scenario === "多城";
  placePlayer(engine, 2, second.index);
  giveJinnang(engine, 2, multi ? ["火烧连营", "急行令"] : ["急行令"]);
  engine.gainSkill(2, "huogong");
  setJinnangPiles(engine, [], []);
  const { controller, el, snap } = mountBattle(engine);
  click(q(el, TESTIDS.pileTreasures)!);
  const label = () => q(el, TESTIDS.worldTrend)!.getAttribute("aria-label");
  const attack = multi
    ? ({ type: "useJinnang", cardId: "火烧连营" } as const)
    : ({ type: "useSkill", skillId: "huogong" } as const);
  const tile = scenario === "空堆" ? wei : shu;
  await act(async () => controller.play(attack, { ...attack, targets: [tile.index] }));
  expect(snap().trend!.pursuitTarget).toBe(2);
  expect(label()).toContain("追击目标 魏");
  await clock.frames(CITY_STRIKE.readoutMs);
  if (!multi) {
    expect(label()).toContain("追击目标 魏");
    if (scenario === "空堆") changeMotion("reduce");
    else
      await act(async () =>
        q(document, TESTIDS.cashFly(2))!.dispatchEvent(
          new Event("animationend", { bubbles: true }),
        ),
      );
  }
  expect(label()).toContain("追击目标 吴");
  expect(label()).toContain(result);
  expect(q(el, TESTIDS.worldTrend)!.textContent).toContain(
    scenario === "未中" ? "未伤及原目标" : "余牌不足",
  );
  expect(snap().players[2].jinnangHand).toBeEmpty();
  const visible = label();
  act(() => controller.resync(undefined, true));
  expect(label()).toBe(visible);
});

it("竞赛与追击各在预告后生效，空档撤下旧榜和入口焦点", async () => {
  const engine = seedPlayingEngine();
  armPhase(engine, { round: 6, turnNumber: 24 });
  armFirstTrend(engine, "猛攻时刻");
  const { el, snap, writeEngine } = mountBattle(engine);
  const row = () => q(el, TESTIDS.worldTrend);
  const label = () => row()!.getAttribute("aria-label");
  expect(row()).toBeNull();
  writeEngine(finishRound);
  expect(label()).toContain("猛攻时刻，预告，尚未生效");
  expect(row()!.hasAttribute("aria-haspopup")).toBe(false);
  writeEngine(finishRound);
  expect(el.querySelectorAll(`[data-testid="${TESTIDS.worldTrend}"]`)).toHaveLength(1);
  expect(row()!.getAttribute("aria-haspopup")).toBe("dialog");
  expect(label()).toContain("剩 2 轮");
  writeEngine(finishRound);
  expect(label()).toContain("剩 1 轮");
  click(q(el, TESTIDS.pileTreasures)!);
  act(() => (row() as HTMLButtonElement).focus());
  writeEngine(finishRound);
  await settle();
  expect(snap().trendContest?.phase).toBe("finished");
  expect(row()).toBeNull();
  expect(document.activeElement === q(el, TESTIDS.pileTreasures)).toBe(true);
  writeEngine((game) => {
    armNextTrend(game, "文和乱武", 13);
    finishRound(game);
  });
  expect(row()).toBeNull();
  writeEngine(finishRound);
  expect(label()).toContain("文和乱武，预告，尚未生效");
  writeEngine(finishRound);
  expect(label()).toContain("无人被追击");
  writeEngine(finishRound);
  writeEngine(finishRound);
  expect(row()).toBeNull();
});

function startContest(name: "猛攻时刻" | "富甲天下" | "奇谋百出") {
  const engine = seedPlayingEngine(
    ["魏", "蜀", "吴"].map((guohao) => ({ name: guohao, guohao, isBot: false })),
  );
  armPhase(engine, { round: 7, turnNumber: 21 });
  armFirstTrend(engine, name);
  finishRound(engine);
  for (const seat of engine.players.keys()) giveJinnang(engine, seat, []);
  armPhase(engine, { activeIndex: 1, turnPhase: "AwaitingJinnang" });
  return engine;
}

/** 第八轮点火，第九轮同一席收尾时恰好到期。 */
function prepareContestFire(game: GameEngine, source: number, owner: number, tile: number) {
  const { propertyId } = game.board.at(tile);
  armPhase(game, { activeIndex: source });
  applyPlant(game, { kind: "setDefense", seat: owner, propertyId, defense: 4 });
  placePlayer(game, source, tile);
  giveJinnang(game, source, ["火烧连营"]);
  const fire = { type: "useJinnang", cardId: "火烧连营" } as const;
  expect(game.submitCommand(fire)).toBeUndefined();
  expect(game.submitCommand({ ...fire, targets: [tile] })).toBeUndefined();
  for (let i = 0; i < 3; i++) finishTurnAndDraft(game);
  armPhase(game, { turnPhase: "AwaitingDecision" });
  armLanding(game, { kind: "PropertyAvailable", propertyId: unownedRoute(game, 1)[0].propertyId });
}

it("猛攻时刻旧火攻陷城池，原榜首破产，接城才计入最后一点", async () => {
  using _size = measureStrikeBoard();
  const game = startContest("猛攻时刻");
  const [city] = unownedRoute(game, 3);
  grantProperty(game, 2, city.propertyId, 1);
  applyCityDamage(game, game.players[2], city.propertyId, 36, game.players[1]);
  prepareContestFire(game, 0, 2, city.index);
  applyPlant(game, { kind: "armBankrupt", seat: 1 });
  const { controller, el, snap } = mountBattle(game);
  click(q(el, TESTIDS.pileTreasures)!);
  const trend = () => q(el, TESTIDS.worldTrend)!.getAttribute("aria-label");
  expect(trend()).toContain("本席第 2 名，3 分");
  await act(async () => controller.play({ type: "endDecision" }));
  expect(snap().trendContest!.scores[0]).toBe(4);
  expect(q(el, TESTIDS.seatLocate(0))!.getAttribute("aria-label")).toContain("当前回合");
  expect(trend()).toContain("本席第 2 名，3 分");
  await clock.advance(CITY_STRIKE.breachMs);
  expect(strikeReadings(el, city.index)).toEqual(["魏吴"]);
  expect(compactStrike(el, city.index)).toContain("魏−1");
  await clock.advance(CITY_STRIKE.vacateMs);
  expect(trend()).toContain("本席第 2 名，4 分");
  expect(strikeReadings(el, city.index)).toEqual(["魏吴→魏4蜀36破产"]);
  expect(compactStrike(el, city.index)).toContain("魏−1魏4蜀36");
});

it("末次燃烧与自动领奖同批跨轮，立即撤榜还焦，银两仍等实收", async () => {
  using _size = measureStrikeBoard();
  const game = startContest("猛攻时刻");
  prepareContestFire(game, 2, 0, game.players[0].capitalIndex);
  setTreasureDeck(game, []);
  setJinnangPiles(game, [], []);
  const { controller, el, snap } = mountBattle(game);
  click(q(el, TESTIDS.pileSkills)!);
  click(q(el, TESTIDS.worldTrend)!);
  await settle();
  const sheet = q(document, TESTIDS.trendStandings)!;
  expect(sheet.textContent).toContain("吴3 分");
  act(() => (q(sheet, TESTIDS.modalClose) as HTMLButtonElement).focus());
  const assets = () => q(el, TESTIDS.seatLocate(2))!.getAttribute("aria-label");
  act(() => controller.play({ type: "endDecision" }));
  expect(snap().round).toBe(10);
  expect(snap().trendContest).toMatchObject({ phase: "finished", winnerSeat: 2 });
  expect(sheet.isConnected).toBe(false);
  expect(q(el, TESTIDS.worldTrend)).toBeNull();
  await settle();
  expect(document.activeElement === q(el, TESTIDS.pileSkills)).toBe(true);
  click(q(el, TESTIDS.pileTreasures)!);
  expect(q(el, TESTIDS.pileTreasures)!.getAttribute("aria-selected")).toBe("true");
  expect(assets()).toContain("现金 3515 两");
  await clock.advance(CITY_STRIKE.breachMs);
  expect(strikeReadings(el, game.players[0].capitalIndex)).toEqual(["吴魏−1350 两"]);
  expect(compactStrike(el, game.players[0].capitalIndex)).toContain("吴−1魏−1350 两");
  await clock.advance(CITY_STRIKE.retainedMs);
  await act(async () =>
    q(document, TESTIDS.cashFly(2))!.dispatchEvent(new Event("animationend", { bubbles: true })),
  );
  expect(assets()).toContain("现金 5870 两");
  act(() => controller.resync(undefined, true));
  act(() => window.dispatchEvent(new Event("dafung-safe-area")));
  expect(q(document, TESTIDS.trendStandings)).toBeNull();
  expect(q(el, TESTIDS.worldTrend)).toBeNull();
  expect(assets()).toContain("现金 5870 两");
});

it("富甲天下到期交给拼点，左翼仍等降级后才结清守城收益", async () => {
  const game = startContest("富甲天下");
  prepareContestFire(game, 2, 2, grantIncomeCity(game, 2, "县", 2).index);
  grantIncomeCity(game, 1, "县", 3);
  giveJinnang(game, 1, ["略胜一筹"]);
  giveJinnang(game, 2, []);
  pinDice(game, "duel", [2, 5]);
  const { controller, el, snap } = mountBattle(game);
  click(q(el, TESTIDS.pileSkills)!);
  await act(async () => controller.play({ type: "endDecision" }));
  expect(snap().pendingReaction?.view.kind).toBe("pindian");
  expect(q(el, TESTIDS.worldTrend)).toBeNull();
  expect(el.textContent).toContain("富甲天下 · 竞赛拼点");
  const assets = () => q(el, TESTIDS.seatLocate(2))!.getAttribute("aria-label");
  expect(assets()).toContain("现金 3650 两");
  await clock.advance(CITY_STRIKE.breachMs);
  await clock.advance(CITY_STRIKE.levelMs);
  await clock.advance(CITY_STRIKE.levelMs);
  expect(assets()).toContain("现金 3725 两");
});

it("猛攻时刻连营逐城计分，后城不提前加分，误伤、减动与归座不额外加分", async () => {
  const engine = startContest("猛攻时刻");
  const cities = unownedRoute(engine, 3);
  for (const [seat, tile] of cities.entries()) grantProperty(engine, seat, tile.propertyId, 1);
  applyPlant(engine, { kind: "setDefense", seat: 0, propertyId: cities[0].propertyId, defense: 3 });
  placePlayer(engine, 1, cities[1].index);
  giveJinnang(engine, 1, ["火烧连营", "急行令"]);
  const { controller, el, snap } = mountBattle(engine);
  click(q(el, TESTIDS.pileTreasures)!);
  const trend = () => q(el, TESTIDS.worldTrend)!.getAttribute("aria-label");
  const attack = { type: "useJinnang", cardId: "火烧连营" } as const;
  await act(async () => controller.play(attack, { ...attack, targets: [cities[0].index] }));
  expect(snap().trendContest!.scores).toEqual([0, 6, 0]);
  expect(trend()).toContain("本席第 1 名，0 分");
  expect(trend()).not.toContain("蜀");
  for (const ms of [CITY_STRIKE.source(true), CITY_STRIKE.card(true), CITY_STRIKE.line(true)])
    await clock.advance(ms);
  expect(trend()).not.toContain("蜀");
  const step = Math.round(CITY_STRIKE.breachMs / 3);
  await clock.advance(step);
  await clock.advance(CITY_STRIKE.vacateMs);
  expect(trend()).toContain("本席第 2 名，0 分");
  expect(trend()).toContain("蜀得 3 分");
  await clock.advance(CITY_STRIKE.takeoverMs);
  expect(trend()).toContain("蜀得 3 分");
  await clock.advance(step);
  expect(trend()).toContain("蜀得 6 分");
  expect(q(el, TESTIDS.worldTrend)!.textContent).toContain("蜀");
  changeMotion("reduce");
  act(() => controller.resync(undefined, true));
  click(q(el, TESTIDS.worldTrend)!);
  await settle();
  const winner = q(document, TESTIDS.trendStandings)!.querySelector("li")!;
  expect(winner.textContent).toContain("蜀");
  expect(winner.textContent).toContain("6 分");
});

it("奇谋百出同批连出只揭晓已亮牌名，重复出牌不再加分", async () => {
  const engine = startContest("奇谋百出");
  armPhase(engine, { activeIndex: 0 });
  giveJinnang(engine, 0, ["急行令", "临阵磨枪", "临阵磨枪", "投石"]);
  const { controller, el, snap } = mountBattle(engine);
  click(q(el, TESTIDS.pileTreasures)!);
  const dash = { type: "useJinnang", cardId: "急行令" } as const;
  const grind = { type: "useJinnang", cardId: "临阵磨枪" } as const;
  await act(async () => controller.play(dash, grind, grind));
  expect(snap().trendContest!.scores).toEqual([2, 0, 0]);
  for (const other of [1, 2])
    expect(seatSummary(engine, other).trendContest).toMatchObject({
      scores: [2, 0, 0],
      scoredCards: [],
    });
  const trend = () => q(el, TESTIDS.worldTrend)!;
  expect(trend().getAttribute("aria-label")).toContain("本席第 1 名，1 分");
  click(trend());
  await settle();
  const sheet = () => q(document, TESTIDS.trendStandings)!.textContent;
  expect(sheet()).toContain("急行令");
  expect(sheet()).not.toContain("临阵磨枪");
  changeMotion("reduce");
  await settle();
  expect(sheet()).toContain("急行令、临阵磨枪");
  expect(sheet()).not.toContain("投石");
  expect(trend().getAttribute("aria-label")).toContain("本席第 1 名，2 分");
  expect(trend().textContent).not.toContain("+1 分");
});

it("锦囊页等末席成交和升级后的守城收益逐笔入账，结清才标出富甲天下领奖席", async () => {
  const game = startContest("富甲天下");
  finishRound(game);
  finishTurnAndDraft(game);
  finishTurnAndDraft(game);
  const city = grantIncomeCity(game, 1, "县");
  const [bread] = takeTreasures(game, "胡饼");
  giveTreasure(game, 1, [bread]);
  armPhase(game, { turnPhase: "Roll" });
  placePlayer(game, 2, game.board.at(city.index - 1).index);
  pinDice(game, "march", [1]);
  expect(game.submitCommand({ type: "rollAndMove" })).toBeUndefined();
  const { controller, el, snap } = mountBattle(game, <GameScreen withBroadcast />);
  click(q(el, TESTIDS.jinnangToggle)!);
  const check = (cash: number, claiming: boolean) => {
    expect(el.querySelector('[aria-label="最近回合播报"], [aria-label="事件播报"]')).toBeNull();
    expect(q(el, TESTIDS.jinnangToggle)!.getAttribute("aria-selected")).toBe("true");
    expect(q(el, TESTIDS.seatLocate(1))!.getAttribute("aria-label")).toContain(`现金 ${cash} 两`);
    expect(q(el, TESTIDS.seatLocate(1))!.hasAttribute("aria-current")).toBe(claiming);
  };
  await act(async () =>
    controller.play({
      type: "resolveTreasureOwner",
      action: { type: "fair", treasureId: bread.id },
    }),
  );
  expect(snap().trendContest).toMatchObject({ phase: "finished", winnerSeat: 1 });
  check(3500, false);
  await act(async () =>
    q(document, TESTIDS.cashFly(1))!.dispatchEvent(new Event("animationend", { bubbles: true })),
  );
  check(3600, false);
  await clock.advance(FX.cashGlowMs);
  check(3750, true);
  click(q(el, TESTIDS.pileBroadcast)!);
  expect(el.querySelector('[aria-label="最近回合播报"]')!.textContent).toMatch(
    /守城收益.*150 两.*珍宝成交.*胡饼.*100 两/,
  );
});

it("富甲天下到期等守城实收再标领奖席，旁观席可见到账金额但看不到候选", async () => {
  const engine = startContest("富甲天下");
  grantIncomeCity(engine, 1, "县");
  armPhase(engine, {
    activeIndex: (engine.roundAnchor + 2) % 3,
    turnNumber: 27,
    round: 9,
  });
  landActiveAt(engine, unownedRoute(engine, 1)[0].index);
  const { controller, el, snap } = mountBattle(engine);
  click(q(el, TESTIDS.pileSkills)!);
  expect(q(el, TESTIDS.worldTrend)?.getAttribute("aria-label")).toContain("本席第 1 名，现金持平");
  act(() => controller.play({ type: "endDecision" }));
  expect(snap().trendContest).toMatchObject({ phase: "finished", winnerSeat: 1 });
  expect(q(el, TESTIDS.worldTrend)).toBeNull();
  const rail = q(el, TESTIDS.seatRail)!;
  expect(rail.querySelector("[data-turn], [aria-current]")).toBeNull();
  changeMotion("reduce");
  await settle();
  expect(q(el, TESTIDS.seatCash(1))?.textContent).toBe("3575");
  expect(rail.querySelector("[data-turn]")).toBeNull();
  expect(q(el, TESTIDS.seatLocate(1))!.getAttribute("aria-current")).toBe("true");
  expect(q(document, SCROLL_TESTIDS.contestPrizeConfirm)).toBeNull();
  await act(async () => controller.play({ type: "chooseContestPrize", index: 0 }));
  expect(q(el, TESTIDS.seatCash(1))?.textContent).toBe("4575");
  expect(q(el, TESTIDS.worldTrend)).toBeNull();
});

it("富甲天下末席回都，补给在途时不提前锁榜，下一批奖金也等补给抵达", async () => {
  const game = startContest("富甲天下");
  finishRound(game);
  finishTurnAndDraft(game);
  finishTurnAndDraft(game);
  armPhase(game, { turnPhase: "Roll" });
  placePlayer(game, 2, (game.players[2].capitalIndex + game.board.count - 2) % game.board.count);
  pinDice(game, "march", [3]);
  const { controller, el } = mountBattle(game);
  const owner = () => q(el, TESTIDS.seatLocate(2))!;
  await act(async () => controller.play({ type: "rollAndMove" }));
  expect(q(el, TESTIDS.worldTrend)).toBeNull();
  expect(owner().hasAttribute("aria-current")).toBe(false);
  await act(async () => controller.play({ type: "chooseContestPrize", index: 0 }));
  await act(async () => nextFrame());
  await clock.frames(MARCH.maxSegMs);
  await clock.frames(MARCH.maxSegMs);
  expect(owner().getAttribute("aria-label")).toContain("现金 3500 两");
  await act(async () =>
    q(document, TESTIDS.cashFly(2))!.dispatchEvent(new Event("animationend", { bubbles: true })),
  );
  expect(owner().getAttribute("aria-label")).toContain("现金 5500 两");
});

it("五谷丰登只标实得加摸，兵粮跳过、余牌不足与活动结束不虚加", async () => {
  changeMotion("reduce");
  const engine = seedPlayingEngine();
  armPhase(engine, { round: 9 });
  armFirstTrend(engine, "东风已至");
  finishRound(engine);
  armNextTrend(engine, "五谷丰登", 13);
  const first = engine.roundAnchor;
  armPhase(engine, {
    round: 12,
    turnNumber: 48,
    activeIndex: (first + 3) % 4,
    turnPhase: "AwaitingDecision",
  });
  armLanding(engine, {
    kind: "PropertyAvailable",
    propertyId: unownedRoute(engine, 1)[0].propertyId,
  });
  for (const seat of engine.players.keys()) giveJinnang(engine, seat, []);
  setJinnangPiles(engine, ["投石", "冲车", "急行令"], []);
  const { controller, el, writeEngine } = mountBattle(engine);
  click(q(el, TESTIDS.pileSkills)!);
  const result = () => q(el, TESTIDS.worldTrend)?.getAttribute("aria-label");
  expect(result()).toBeUndefined();
  await act(async () => controller.play({ type: "endDecision" }));
  expect(result()).toContain(`${engine.activePlayer.guohao}摸牌 3 张，含加摸 1 张`);
  const next = (first + 1) % 4;
  writeEngine((game) => {
    giveJinnang(game, first, ["兵粮寸断"]);
    const card = { type: "useJinnang", cardId: "兵粮寸断" } as const;
    expect(game.submitCommand(card)).toBeUndefined();
    expect(game.submitCommand({ ...card, targets: [next] })).toBeUndefined();
    landActiveAt(game, unownedRoute(game, 1)[0].index);
  });
  await act(async () => controller.play({ type: "endDecision" }));
  expect(result()).toContain(`${engine.activePlayer.guohao}因兵粮寸断跳过摸牌`);
  writeEngine(finishRound);
  expect(result()).toContain(`${engine.activePlayer.guohao}摸牌 1 张`);
  expect(result()).not.toContain("含加摸");
  writeEngine(finishRound);
  expect(result()).toBeUndefined();
});

it("休养生息打出兵粮寸断仍可领补给，确认投石才失去资格，归座后保持", async () => {
  const engine = seedPlayingEngine();
  armPhase(engine, { round: 8, activeIndex: 0, turnPhase: "AwaitingJinnang" });
  armFirstTrend(engine, "休养生息");
  giveJinnang(engine, 0, ["兵粮寸断", "投石", "急行令"]);
  giveJinnang(engine, 1, []);
  const { controller, el, snap } = mountBattle(engine);
  const notice = () => q(el, TESTIDS.worldTrend)!;
  click(q(el, TESTIDS.jinnangToggle)!);
  click(q(el, TESTIDS.jinnangCard("兵粮寸断"))!);
  click(q(el, TESTIDS.actionbarPlay)!);
  click(q(el, TESTIDS.seatTarget(1))!);
  click(q(el, TESTIDS.actionbarTarget)!);
  await settle();
  expect(snap().players[1].skipNextDraw).toBe(true);
  expect(notice().textContent).toContain("本席未进攻");
  const select = () => {
    click(q(el, TESTIDS.jinnangCard("投石"))!);
    click(q(el, TESTIDS.actionbarPlay)!);
    click(el.querySelector(TESTIDS.cityTarget(engine.players[1].capitalIndex))!);
  };
  select();
  expect(notice().textContent).toContain("本席未进攻");
  click(q(el, TESTIDS.actionbarCancel)!);
  expect(notice().textContent).toContain("本席未进攻");
  select();
  click(q(el, TESTIDS.actionbarTarget)!);
  await settle();
  expect(notice().textContent).toContain("本席已进攻");
  act(() => controller.resync(undefined, true));
  expect(notice().getAttribute("aria-label")).toContain("本席已进攻");
  const eligible = engine.players
    .slice(1)
    .map((p) => p.guohao)
    .join("、");
  expect(notice().getAttribute("aria-label")).toContain(`可领补给${eligible}`);
});

it.each([
  [7, 1],
  [3, 0],
])("四席休养均分 %i 张，撤栏后实收归席，归座查战报仍分清补给和摸牌", async (total, count) => {
  changeMotion("reduce");
  const engine = seedPlayingEngine(
    ["魏", "蜀", "吴", "汉"].map((guohao) => ({ name: guohao, guohao, isBot: false })),
  );
  applyPlant(engine, {
    kind: "armPhase",
    round: 8,
    turnNumber: 32,
    activeIndex: (engine.roundAnchor + 3) % 4,
  });
  landActiveAt(engine, unownedRoute(engine, 1)[0].index);
  armFirstTrend(engine, "休养生息");
  applyPlant(engine, {
    kind: "setJinnangPiles",
    deck: ["冲车"],
    discard: Array(total - 1).fill("布防"),
  });
  const before = engine.players.map((player) => player.jinnangHand.length);
  const { controller, el } = mountBattle(engine);
  click(q(el, TESTIDS.pileTreasures)!);
  expect(q(el, TESTIDS.worldTrend)?.textContent).toContain("可领补给");
  await act(async () => controller.play({ type: "endDecision" }));
  expect(q(el, TESTIDS.worldTrend)).toBeNull();
  for (const [seat, prior] of before.entries()) {
    const opening = seat === engine.roundAnchor ? 2 : 0;
    expect(q(el, TESTIDS.seatAttr(seat, "hand"))?.textContent).toBe(
      String(prior + count + opening),
    );
  }
  act(() => controller.resync(undefined, true));
  expect(q(el, TESTIDS.worldTrend)).toBeNull();
  click(q(el, TESTIDS.settingsButton)!);
  await settle();
  click(q(document, TESTIDS.settingsWarReport)!);
  await settle();
  const report = q(document, TESTIDS.logDrawer)!.textContent;
  if (count === 0) expect(report).toContain("本轮不发补给");
  else
    for (const { guohao } of engine.players)
      expect(report).toContain(`${guohao} 因「休养生息」摸到 1 张锦囊`);
  expect(report).not.toMatch(/冲车|布防/);
});

it("六席草选横征在地图标出受影响席，切页与撤选收回，仍可直接出牌", () => {
  const { el, engine } = startGame(
    [
      { kind: "armPhase", activeIndex: 0, turnPhase: "AwaitingJinnang" },
      { kind: "giveJinnang", seat: 0, cards: ["横征暴敛"] },
      { kind: "giveJinnang", seat: 5, cards: ["识破诡计"] },
    ],
    [...SEATS, { name: "座 5", isBot: true }, { name: "座 6", isBot: false }],
  );
  const card = () => q(el, TESTIDS.jinnangCard("横征暴敛"))!;
  const marked = () =>
    [...el.querySelectorAll<HTMLElement>("[data-token-player][data-pawn-picked]")]
      .map((pawn) => pawn.dataset.tokenPlayer)
      .sort();
  const affected = engine.players
    .slice(1)
    .map((player) => player.id)
    .sort();
  click(q(el, TESTIDS.jinnangToggle)!);
  click(card());
  expect(marked()).toEqual(affected);
  expect(q(el, TESTIDS.pawnTarget(affected[0]))).toBeNull();
  click(q(el, TESTIDS.pileSkills)!);
  expect(marked()).toEqual([]);
  click(q(el, TESTIDS.jinnangToggle)!);
  expect(marked()).toEqual(affected);
  click(card());
  expect(marked()).toEqual([]);
  click(card());
  click(q(el, TESTIDS.actionbarPlay)!);
  expect(marked()).toEqual([]);
  expect(engine.pendingReaction).not.toBeNull();
  expect(engine.players[0].jinnangHand).toHaveLength(0);
});

it("目标候选只略过作罢项，缺编号或错域直接报错", () => {
  const seatChoice = { id: "t1", label: "魏", available: true, targetSeat: 1 };
  const cancel = { id: "cancel", label: "作罢", available: true };
  expect(targetCandidates([seatChoice, cancel], "seat").map((choice) => choice.id)).toEqual([1]);
  expect(() => targetCandidates([seatChoice], "city")).toThrow("t1");
  expect(() => targetCandidates([{ ...seatChoice, targetSeat: undefined }], "seat")).toThrow("t1");
});

describe("出牌窗交互链", () => {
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
    expect(notice()).toContain(`受击城池 ${cityName}`);
    const cards = [...rack().querySelectorAll<HTMLElement>("[data-hand-index]")];
    expect(cards.map((card) => card.dataset.handIndex)).toEqual(["1", "0", "2"]);
    click(counters()[0]);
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
    expect(notice()).toContain(`受击城池 ${cityName}`);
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
    expect(q(el, TESTIDS.reactionConfirm)!.hasAttribute("disabled")).toBe(false);
    click(q(el, TESTIDS.reactionConfirm)!);
    await finishExit(banner, "横征应答后收窗");
    expect(snap().players.map((p) => p.cash)).toEqual(cash);
    expect(q(el, SCROLL_TESTIDS.tileDetailScroll) === city).toBe(true);
    expect(city.closest("[hidden]")).toBeNull();
    expect(viewport.scrollTop).toBe(23);
    click(q(el, SCROLL_TESTIDS.scrollClose)!);
    expect(q(el, TESTIDS.pileTreasures)?.getAttribute("aria-selected")).toBe("true");
    expect(viewport.scrollTop).toBe(39);
  });

  it("军情密探从席位草选和撤销时同步沙盘，点确定才出牌", async () => {
    const { el, snap } = startGame([
      { kind: "giveJinnang", seat: 0, cards: ["军情密探"] },
      { kind: "giveJinnang", seat: 1, cards: ["火烧连营"] },
      { kind: "setJinnangPiles", deck: ["急行令"], discard: [] },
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
    await settle(); // 印章的字形测量等字体就绪后才提交。
    expect(q(document, TESTIDS.actionbarTarget)).toBeNull();
    expect(q(el, TESTIDS.jinnangCard("军情密探"))).toBeNull();
    expect(snap().players[0].jinnangHand).toEqual(["急行令"]);
  });
});

it.each(["按下手牌", "直接选牌"])(
  "本席%s时立即收起上席投石，排队的旧亮牌不再补播",
  async (action) => {
    const engine = seedPlayingEngine(
      ["宁", "青", "吴", "魏", "燕", "凉"].map((guohao) => ({
        guohao,
        name: guohao,
        isBot: false,
      })),
    );
    for (const op of [
      ...engine.players.map((_, seat): PlantOp => ({
        kind: "giveJinnang",
        seat,
        cards: seat === 5 ? ["投石", "急行令"] : seat === 0 ? ["冲车"] : [],
      })),
      { kind: "setJinnangPiles", deck: ["临阵磨枪", "半路杀出"], discard: [] },
      { kind: "placePlayer", seat: 5, position: 10 },
      { kind: "setCash", seat: 5, cash: 500 },
      { kind: "pinDice", channel: "march", values: [1] },
      { kind: "armPhase", turnPhase: "AwaitingJinnang", activeIndex: 5, round: 4, turnNumber: 20 },
    ] satisfies PlantOp[])
      applyPlant(engine, op);
    const { controller, el, snap } = mountBattle(engine);
    const stone = { type: "useJinnang", cardId: "投石", handIndex: 0 } as const;
    const shot = { ...stone, targets: [engine.players[1].capitalIndex] };
    const next = { type: "useJinnang", cardId: "急行令", handIndex: 0 } as const;
    const roll = { type: "rollAndMove" } as const;
    await act(async () => {
      // 同时覆盖跨回合合批，以及在播、待播各占一批。
      if (action === "按下手牌") controller.play(stone, shot, next, roll);
      else {
        controller.play(stone, shot);
        controller.play(next, roll);
      }
    });
    expect(snap()).toMatchObject({ turnPhase: "AwaitingJinnang", activeIndex: 0 });
    await clock.frames(320);
    const shown = () => el.querySelector(".public-card-table")?.getAttribute("aria-label");
    expect(shown()).toBe("凉打出投石");
    expect(useFxStore.getState().attack?.stage).toBe("flight");
    const card = q(el, TESTIDS.jinnangCard("冲车"))!;
    const touch = { bubbles: true, pointerType: "touch", pointerId: 5, isPrimary: true };
    if (action === "按下手牌") {
      using _hit = spyOn(document, "elementFromPoint").mockReturnValue(card);
      act(() => {
        card.dispatchEvent(new PointerEvent("pointerdown", touch));
      });
    } else click(card);
    expect(shown()).toBeUndefined();
    expect(useFxStore.getState().attack).toBeNull();
    expect(useFxStore.getState().strike.frame).toBeNull();
    if (action === "按下手牌")
      act(() => {
        card.dispatchEvent(new PointerEvent("pointerup", touch));
      });
    expect(controller.seatView.jinnang?.selectedHandIndex).toBe(0);
    const replayed: string[] = [];
    const stop = useFxStore.subscribe(
      (state) => state.publicCards,
      (card) => {
        if (card?.table.kind === "jinnang") replayed.push(card.table.root.cardId);
      },
    );
    try {
      await clock.frames(400);
      expect(replayed).toEqual([]);
      expect(useFxStore.getState().pendingPublicCards).toHaveLength(0);
    } finally {
      stop();
    }
  },
);
