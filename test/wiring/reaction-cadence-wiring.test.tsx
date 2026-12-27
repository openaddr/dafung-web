import { afterAll, afterEach, beforeAll, beforeEach, expect, it, spyOn } from "bun:test";
import { IDBFactory } from "fake-indexeddb";
import { act } from "react";
import { setAudio } from "@app/fx/audio";
import { TESTIDS } from "@app/screens/game/testids";
import { useNetStore } from "@app/store/netStore";
import { armPhase, giveJinnang, placePlayer } from "@dafung/core/engine/planter";
import type { PlayerCommand } from "@dafung/core/protocol/wire";
import { reactionChoicesForSeat } from "@dafung/core/room/reaction-decisions";
import { BoundarySocket } from "./boundary-socket";
import { installControlledClock } from "./controlled-clock";
import { changeMotion, ensureGameDom, releaseHappyDom } from "./happy-dom-register";
import { click, matchScreenHost, q, SEATS, seedPlayingEngine } from "./match-screen";
import { recordAudio } from "./record-audio";
import { seatSummary } from "./seat-summary";

const screen = matchScreenHost();
let clock: ReturnType<typeof installControlledClock>;

let originalIndexedDb: PropertyDescriptor | undefined;
beforeAll(() => {
  ensureGameDom();
  originalIndexedDb = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
  Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: new IDBFactory() });
});
beforeEach(() => {
  screen.resetStores();
  clock = installControlledClock({ monotonic: true });
});
afterEach(() => {
  screen.cleanup();
  changeMotion("no-preference");
  setAudio(null);
  clock.restore();
});
afterAll(async () => {
  await Bun.sleep(0);
  if (originalIndexedDb) Object.defineProperty(globalThis, "indexedDB", originalIndexedDb);
  else Reflect.deleteProperty(globalThis, "indexedDB");
  await releaseHappyDom();
});

/** 按本席真实命令结算，下一张牌和上一窗收尾可合并交付。 */
async function repeatedQuestions(cardId: "冲车" | "寻宝" = "冲车", reading = false) {
  const { GameScreen } = await import("@app/screens/game/GameScreen");
  const { GameController } = await import("@app/controllers/controller");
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
  const socket = new BoundarySocket();
  class Controller extends GameController {
    protected readonly mySeat = 0;
    protected submitCommand(cmd: PlayerCommand, point: string) {
      this.sendSeatCommand(cmd, point, "TEST", socket);
    }
    resync() {
      const current = engine.pendingReaction;
      const message =
        current === null
          ? seatSummary(engine, 0)
          : seatSummary(
              engine,
              0,
              {
                decisionPoint: String(current.seq),
                decisionOptions: reactionChoicesForSeat(engine, 0),
              },
              { seq: current.seq, remainingMs: current.view.windowMs },
            );
      this.acceptSeatSummary(message, performance.now());
      this.syncPending();
      this.sync();
    }
  }
  if (!reading) ask();
  const { el, controller, writeEngine } = screen.mountPlaying(
    engine,
    new Controller(engine),
    <GameScreen />,
  );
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
    click(control(TESTIDS.reactionDecline));
    await clock.advance(1999);
    next();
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
