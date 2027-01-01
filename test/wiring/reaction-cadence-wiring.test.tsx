import {
  afterAll,
  afterEach,
  aroundEach,
  beforeAll,
  beforeEach,
  expect,
  it,
  spyOn,
} from "bun:test";
import { act } from "react";
import { setAudio } from "@app/fx/audio";
import { TESTIDS } from "@app/screens/game/testids";
import { useNetStore } from "@app/store/netStore";
import type { GameEngine } from "@dafung/core/engine/authority";
import { armPhase, giveJinnang, placePlayer, setCash } from "@dafung/core/engine/planter";
import type { PlayerCommand } from "@dafung/core/protocol/wire";
import { androidBack } from "./android-back";
import { BoundarySocket } from "./boundary-socket";
import { installControlledClock } from "./controlled-clock";
import { changeMotion, ensureGameDom, releaseHappyDom } from "./happy-dom-register";
import { click, matchScreenHost, q, SEATS, seedPlayingEngine } from "./match-screen";
import { recordAudio } from "./record-audio";
import { reactionFrame, seatEventBatch, seatSummary } from "./seat-summary";
import { withIndexedDb } from "../infra/indexed-db";

aroundEach(withIndexedDb);

const screen = matchScreenHost();
let clock: ReturnType<typeof installControlledClock>;

beforeAll(() => {
  ensureGameDom();
});
beforeEach(() => {
  screen.resetStores();
  clock = installControlledClock({ monotonic: true });
});
afterEach(() => {
  screen.cleanup();
  localStorage.removeItem("dafung.warlordCategory");
  changeMotion("no-preference");
  setAudio(null);
  clock.restore();
});
afterAll(async () => {
  await Bun.sleep(0);
  await releaseHappyDom();
});

async function mountQuestions(engine: GameEngine) {
  const { GameScreen } = await import("@app/screens/game/GameScreen");
  const { GameController } = await import("@app/controllers/controller");
  const socket = new BoundarySocket();
  class Controller extends GameController {
    protected readonly mySeat = 0;
    protected submitCommand(cmd: PlayerCommand, point: string) {
      this.sendSeatCommand(cmd, point, "TEST", socket);
    }
    accept(submissionId: string) {
      this.acceptSubmissionResult(
        { type: "submissionResult", outcome: "accepted", submissionId },
        performance.now(),
      );
    }
    resync() {
      const message = seatSummary(engine, 0, reactionFrame(engine, 0));
      this.acceptSeatSummary(message, performance.now());
      this.sync();
    }
    receive() {
      this.receiveSeatEvents(
        { ...seatEventBatch(engine, 0), ...reactionFrame(engine, 0) },
        performance.now(),
      );
    }
  }
  return { ...screen.mountPlaying(engine, new Controller(engine), <GameScreen />), socket };
}

/** 按本席真实命令结算，下一张牌和上一窗收尾可合并交付。 */
async function repeatedQuestions(cardId: "冲车" | "寻宝" = "冲车", reading = false) {
  const engine = seedPlayingEngine([SEATS[0], { name: "座 2", guohao: "吴", isBot: false }]);
  const city = engine.players[0].capitalIndex;
  const attack = cardId === "冲车";
  armPhase(engine, { activeIndex: attack ? 1 : 0, turnPhase: "AwaitingJinnang" });
  if (attack) {
    placePlayer(engine, 1, engine.board.at(city - 2).index);
    giveJinnang(engine, 0, ["识破诡计", "识破诡计"]);
    giveJinnang(engine, 1, ["冲车", "冲车"]);
  } else giveJinnang(engine, 0, ["寻宝", "寻宝", "略胜一筹"]);
  function ask() {
    const play = { type: "useJinnang", cardId } as const;
    expect(engine.submitCommand(play)).toBeUndefined();
    if (attack) expect(engine.submitCommand({ ...play, targets: [city] })).toBeUndefined();
  }
  if (!reading) ask();
  const { el, controller, writeEngine, socket } = await mountQuestions(engine);
  if (reading) {
    click(q(el, TESTIDS.topbarOverview)!);
    await clock.settle();
    writeEngine(ask);
  }
  return {
    control: (id: string) => q(el, id)!,
    sent: socket.sent,
    timeOut() {
      expect(engine.respondReaction(0, false)).toBeUndefined();
      writeEngine(ask);
    },
    next(between?: () => void) {
      const { cmd } = socket.sent.at(-1)!.submission;
      if (cmd.type !== "respondReaction") throw new Error("应答未提交");
      expect(engine.submitCommand(cmd)).toBeUndefined();
      if (between) {
        act(() => controller.resync());
        between();
      }
      writeEngine(ask);
    },
  };
}

it("同名横征再开窗时归座，原牌只留下已采用的识破和全部目标，首触应答新窗", async () => {
  changeMotion("reduce");
  const game = seedPlayingEngine([
    SEATS[0],
    { name: "座 2", guohao: "吴", isBot: false },
    { name: "座 3", guohao: "蜀", isBot: false },
  ]);
  armPhase(game, { activeIndex: 1, turnPhase: "AwaitingJinnang" });
  giveJinnang(game, 0, ["识破诡计", "识破诡计"]);
  giveJinnang(game, 1, ["横征暴敛", "横征暴敛"]);
  giveJinnang(game, 2, ["识破诡计"]);
  const levy = { type: "useJinnang", cardId: "横征暴敛" } as const;
  expect(game.submitCommand(levy)).toBeUndefined();
  expect(game.respondReaction(2, true, "识破诡计", 0)).toBeUndefined();
  expect(game.respondReaction(0, true, "识破诡计", 1)).toBeUndefined();
  expect(game.submitCommand(levy)).toBeUndefined();
  const { el, socket } = await mountQuestions(game);
  const cards = q(el, TESTIDS.noticeBanner)!;
  const prior = cards.querySelector('[aria-label^="上一计"]')?.getAttribute("aria-label");
  expect(prior).toMatch(/吴.*横征暴敛.*魏、蜀.*魏用识破诡计.*失效/);
  expect(prior).not.toContain("蜀用识破诡计");
  await clock.advance(3000);
  expect(cards.querySelector('[aria-label^="上一计"]')).toBeNull();
  expect(cards.querySelector('[aria-description="等待响应"]')?.getAttribute("aria-label")).toBe(
    "吴打出横征暴敛",
  );
  click(q(el, TESTIDS.reactionConfirm)!);
  expect(socket.sent[0].submission.cmd).toMatchObject({
    type: "respondReaction",
    seat: 0,
    use: true,
    handIndex: 0,
  });
});

it("全席零额的横征放行后静显实收，紧邻同名牌只给上一计留零额，识破后不再显示", async () => {
  changeMotion("reduce");
  const game = seedPlayingEngine([SEATS[0], { name: "座 2", guohao: "吴", isBot: false }]);
  armPhase(game, { activeIndex: 1, turnPhase: "AwaitingJinnang" });
  setCash(game, 0, 0);
  giveJinnang(game, 0, ["识破诡计"]);
  giveJinnang(game, 1, ["横征暴敛", "横征暴敛"]);
  const levy = { type: "useJinnang", cardId: "横征暴敛" } as const;
  expect(game.submitCommand(levy)).toBeUndefined();
  const { el, controller } = await mountQuestions(game);
  const cards = q(el, TESTIDS.noticeBanner)!;
  const result = () => cards.querySelector('[role="status"]')?.getAttribute("aria-label");
  await clock.advance(3000);
  expect(cards.querySelector('[aria-description="等待响应"]')).not.toBeNull();
  expect(cards.textContent).not.toContain("0 两");
  const reply = { type: "respondReaction", seat: 0 } as const;
  expect(game.submitCommand({ ...reply, use: false })).toBeUndefined();
  await act(async () => controller.receive());
  expect(result()).toContain("实收 0 两");
  expect(game.submitCommand(levy)).toBeUndefined();
  await act(async () => controller.receive());
  expect(cards.querySelector('[aria-label^="上一计"]')?.getAttribute("aria-label")).toMatch(
    /吴.*横征暴敛.*魏.*实收 0 两/,
  );
  expect(cards.querySelector('[aria-description="等待响应"]')?.getAttribute("aria-label")).toBe(
    "吴打出横征暴敛",
  );
  expect(
    game.submitCommand({ ...reply, use: true, cardId: "识破诡计", handIndex: 0 }),
  ).toBeUndefined();
  await act(async () => controller.receive());
  expect(result()).toContain("失效");
  expect(cards.textContent).not.toContain("0 两");
  await clock.advance(3000);
  expect(cards.querySelector(".public-card-slot")).toBeNull();
});

it("旁观随机应变，长考期间保留牌面，确认保留技能才开始退场", async () => {
  changeMotion("reduce");
  const game = seedPlayingEngine([SEATS[0], { name: "座 2", guohao: "吴", isBot: false }]);
  armPhase(game, { activeIndex: 1, turnPhase: "AwaitingJinnang" });
  game.gainSkill(1, "zhiheng");
  giveJinnang(game, 1, ["随机应变", "急行令"]);
  const { el, controller } = await mountQuestions(game);
  const notice = () => q(el, TESTIDS.noticeBanner)!.querySelector(".public-card-table");
  expect(game.submitCommand({ type: "useJinnang", cardId: "随机应变" })).toBeUndefined();
  await act(async () => controller.receive());
  await clock.advance(3000);
  expect(notice()?.getAttribute("aria-label")).toContain("随机应变");
  expect(game.resolveSkillSwap({ action: "keep" })).toBeUndefined();
  await act(async () => controller.receive());
  expect(notice()).not.toBeNull();
  await clock.advance(3000);
  expect(notice()).toBeNull();
});

it("无窗横征连出只留紧邻一笔，换牌后撤下", async () => {
  changeMotion("reduce");
  const game = seedPlayingEngine([SEATS[0], { name: "座 2", guohao: "吴", isBot: false }]);
  armPhase(game, { activeIndex: 1, turnPhase: "AwaitingJinnang" });
  setCash(game, 0, 7);
  giveJinnang(game, 0, []);
  giveJinnang(game, 1, ["横征暴敛", "横征暴敛", "急行令"]);
  const { el, controller } = await mountQuestions(game);
  const cards = q(el, TESTIDS.noticeBanner)!;
  const last = () => cards.querySelector('[aria-label^="上一计"]')?.getAttribute("aria-label");
  const play = async (cardId: string) => {
    expect(game.submitCommand({ type: "useJinnang", cardId })).toBeUndefined();
    await act(async () => controller.receive());
  };
  await play("横征暴敛");
  expect(last()).toBeUndefined();
  await play("横征暴敛");
  expect(last()).toContain("实收 7 两");
  expect(cards.querySelector('[role="status"]')?.getAttribute("aria-label")).toContain("实收 0 两");
  await clock.advance(3000);
  expect(cards.querySelector(".public-card-slot")).toBeNull();
  await play("急行令");
  expect(last()).toBeUndefined();
});

it("八席局查末席收支时换席，进入识破再按返回或答完仍接着读原笔", async () => {
  using back = androidBack();
  const game = seedPlayingEngine([
    SEATS[0],
    ...Array.from({ length: 7 }, (_, i) => ({ name: `座 ${i + 2}`, isBot: true })),
  ]);
  armPhase(game, { activeIndex: 0, turnPhase: "Roll" });
  for (const seat of game.players.keys()) giveJinnang(game, seat, seat === 0 ? ["识破诡计"] : []);
  const { el, writeEngine, controller, socket } = await mountQuestions(game);
  const rail = q(el, TESTIDS.seatRail)!;
  // 无排版的接线只给出可滚动范围，手动滑到末席。
  Object.defineProperties(rail, { clientHeight: { value: 240 }, scrollHeight: { value: 320 } });
  rail.scrollTop = 80;
  const last = q(rail, TESTIDS.seatLocate(7)) as HTMLButtonElement;
  click(last);
  last.focus();
  const touch = { bubbles: true, pointerType: "touch", isPrimary: true, pointerId: 1 };
  act(() => last.dispatchEvent(new PointerEvent("pointerdown", touch)));
  await clock.advance(500);
  click(q(document, TESTIDS.warlordTab("cash"))!);
  const ledger = q(document, TESTIDS.cashLedger)!;
  const list = ledger.closest<HTMLElement>('[data-slot="scroll-area-viewport"]')!;
  list.scrollTop = 35;
  click(ledger.querySelector('[aria-haspopup="dialog"]')!);
  await clock.settle();
  const detail = q(document, TESTIDS.cashAction)!;
  const title = detail.querySelector<HTMLElement>('[data-slot="dialog-title"]')!;
  title.focus();
  writeEngine((game) => {
    game.endTurn();
    giveJinnang(game, 1, ["横征暴敛"]);
    expect(game.submitCommand({ type: "useJinnang", cardId: "横征暴敛" })).toBeUndefined();
  });
  expect(document.activeElement === title).toBe(true);
  expect(q(rail, TESTIDS.seatLocate(1))!.getAttribute("aria-label")).toContain("当前回合");
  expect(q(rail, TESTIDS.seatLocate(0))!.getAttribute("aria-current")).toBe("true");
  const enter = () => click(q(detail, TESTIDS.reactionEntry)!);
  enter();
  await clock.settle();
  expect(q(el, TESTIDS.reactionText)!.contains(document.activeElement)).toBe(true);
  back.press();
  await clock.settle();
  expect(socket.sent).toHaveLength(0);
  expect(document.activeElement === title).toBe(true);
  enter();
  click(q(el, TESTIDS.reactionDecline)!);
  const { cmd, submissionId } = socket.sent[0].submission;
  if (cmd.type !== "respondReaction") throw new Error("应答未提交");
  expect(cmd).toMatchObject({ seat: 0, use: false });
  writeEngine((game) => expect(game.submitCommand(cmd)).toBeUndefined());
  expect(detail.closest("[hidden]")).not.toBeNull();
  act(() => controller.accept(submissionId));
  await clock.settle();
  expect(document.activeElement === title).toBe(true);
  back.press();
  expect(list.scrollTop).toBe(35);
  back.press();
  await clock.settle();
  expect(document.activeElement === last).toBe(true);
  expect(rail.scrollTop).toBe(80);
  expect(last.getAttribute("aria-pressed")).toBe("true");
  back.press();
  expect(last.getAttribute("aria-pressed")).toBe("false");
  expect(socket.sent).toHaveLength(1);
});

it("席位格上直接接到应答，暂收还焦原席，再进同窗接续牌位与剩余时间", async () => {
  using back = androidBack();
  const game = seedPlayingEngine();
  armPhase(game, { activeIndex: 1, turnPhase: "AwaitingJinnang" });
  giveJinnang(game, 0, ["识破诡计", "识破诡计"]);
  giveJinnang(game, 1, ["横征暴敛"]);
  const { el, writeEngine, socket } = await mountQuestions(game);
  const origin = q(el, TESTIDS.seatLocate(2)) as HTMLButtonElement;
  origin.focus();
  click(origin);
  writeEngine((game) => {
    expect(game.submitCommand({ type: "useJinnang", cardId: "横征暴敛" })).toBeUndefined();
  });
  const card = () =>
    q(el, TESTIDS.reactionHand)!.querySelector<HTMLButtonElement>('[data-hand-index="1"]')!;
  const seconds = () => Number(q(el, TESTIDS.reactionTimer)!.textContent);
  const start = seconds();
  card().focus();
  click(card());
  back.press();
  await clock.advance(1000);
  expect(document.activeElement === origin).toBe(true);
  back.press();
  expect(document.activeElement === card()).toBe(true);
  expect(card().getAttribute("aria-pressed")).toBe("true");
  expect(seconds()).toBe(start - 1);
  expect(socket.sent).toHaveLength(0);
});

it("查阅玩家详情时同城冲车逐问公告，不随读秒重报或移走焦点", async () => {
  const { timeOut } = await repeatedQuestions("冲车", true);
  const dialog = q(document, TESTIDS.warlordsOverview)!;
  const close = q(dialog, TESTIDS.modalClose) as HTMLButtonElement;
  close.focus();
  const entry = q(dialog, TESTIDS.reactionEntry)!;
  const live = entry.parentElement!.querySelector('[role="status"]');
  const first = live?.textContent;
  expect(first).toContain("冲车");
  await clock.advance(1000);
  expect(live?.textContent).toBe(first);
  timeOut();
  expect(live?.textContent).toContain("冲车");
  expect(live?.textContent).not.toBe(first);
  expect(document.activeElement === close).toBe(true);
});

it("超时换牌后松开上一次按下的「不出」，不能替新牌应答", async () => {
  const { control, sent, timeOut } = await repeatedQuestions();
  const decline = () => control(TESTIDS.reactionDecline);
  const touch = { bubbles: true, pointerType: "touch", isPrimary: true, pointerId: 1 };
  act(() => decline().dispatchEvent(new PointerEvent("pointerdown", touch)));
  timeOut();
  using _hit = spyOn(document, "elementFromPoint").mockReturnValue(decline());
  act(() => decline().dispatchEvent(new PointerEvent("pointerup", touch)));
  expect(sent).toHaveLength(0);
});

it("连问同城冲车，提交后 250 毫秒内按下的第二次「不出」即使晚松手也不提交", async () => {
  const { control, sent, next } = await repeatedQuestions();
  click(control(TESTIDS.reactionDecline));
  await clock.advance(200);
  next();
  const decline = control(TESTIDS.reactionDecline);
  using _hit = spyOn(document, "elementFromPoint").mockReturnValue(decline);
  const touch = { bubbles: true, pointerType: "touch", isPrimary: true, pointerId: 1 };
  const press = (event: string) => act(() => decline.dispatchEvent(new PointerEvent(event, touch)));
  await clock.advance(49);
  press("pointerdown");
  await clock.advance(1);
  press("pointerup");
  expect(sent).toHaveLength(1);
  press("pointerdown");
  press("pointerup");
  expect(sent).toHaveLength(2);
});

it.each(["冲车", "寻宝"] as const)(
  "手动放过%s后 2 秒内同类再问，省去首声，剩 3 秒仍提醒一次",
  async (cardId) => {
    const sounds = recordAudio();
    const { control, next } = await repeatedQuestions(cardId);
    await clock.advance(4000);
    const asked = () => control(TESTIDS.seatRail).querySelector("[aria-current]");
    expect(asked() === control(TESTIDS.seatLocate(0))).toBe(true);
    click(control(TESTIDS.reactionDecline));
    expect(asked()).toBeNull();
    await clock.advance(1999);
    next();
    expect(asked() === control(TESTIDS.seatLocate(0))).toBe(true);
    const reminders = () => sounds.filter((s) => s === "reactionOpen" || s === "reactionTick");
    expect(reminders()).toEqual(["reactionOpen"]);
    await clock.advance(27000);
    expect(reminders()).toEqual(["reactionOpen", "reactionTick"]);
    await clock.advance(1000);
    expect(reminders()).toEqual(["reactionOpen", "reactionTick"]);
  },
);

it("减动时同名同目标的来牌也逐张公告，不出后立刻能用第二张识破应答", async () => {
  changeMotion("reduce");
  const { control, next, sent } = await repeatedQuestions();
  const live = control(TESTIDS.reactionText);
  const first = live.textContent;
  click(control(TESTIDS.reactionDecline));
  next();
  expect(control(TESTIDS.reactionText) === live).toBe(true);
  expect(live.textContent).not.toBe(first);
  expect(live.textContent).toContain("冲车");
  click(control(TESTIDS.reactionDecline));
  expect(sent).toHaveLength(1);
  click(control(TESTIDS.reactionHand).querySelector('[data-hand-index="1"]')!);
  click(control(TESTIDS.reactionConfirm));
  expect(sent[1].submission.cmd).toMatchObject({
    type: "respondReaction",
    use: true,
    handIndex: 1,
  });
});

it.each(["超时", "切到后台", "断线", "超过两秒"])(
  "手动提交后%s，下一次同类询问恢复首声",
  async (reason) => {
    const sounds = recordAudio();
    const { control, next } = await repeatedQuestions();
    if (reason === "超时") await clock.advance(29900);
    click(control(TESTIDS.reactionDecline));
    if (reason === "断线") {
      act(() => useNetStore.getState().setConnection("connecting"));
      act(() => useNetStore.getState().setConnection("open"));
    }
    function switchApp() {
      const original = Object.getOwnPropertyDescriptor(document, "visibilityState");
      try {
        for (const value of ["hidden", "visible"]) {
          Object.defineProperty(document, "visibilityState", { configurable: true, value });
          act(() => document.dispatchEvent(new Event("visibilitychange")));
        }
      } finally {
        if (original) Object.defineProperty(document, "visibilityState", original);
        else Reflect.deleteProperty(document, "visibilityState");
      }
    }
    await clock.advance(reason === "超过两秒" ? 2001 : 100);
    next(reason === "切到后台" ? switchApp : undefined);
    expect(sounds.filter((s) => s === "reactionOpen")).toHaveLength(2);
  },
);
