// 帧诊（ADR-0047）。直接推进平台时钟与帧回调，验证取用的诊断证据。
import { describe, it, expect } from "bun:test";
import {
  recordAttack,
  recordFrameWork,
  recordOpeningControls,
  startFrameDiag,
  summarizeDeltas,
  splitLoaf,
} from "@app/frameDiag";
import { readEffectCounts, useFxStore } from "@app/fx/fxStore";
import { finalStrikeFrame } from "@app/fx/city-strike";
import { extractBatchEvents } from "@app/fx/event-extract";
import { armPhase, giveJinnang, grantProperty, placePlayer } from "@dafung/core/engine/planter";
import { unownedRoute } from "../city-route";
import { prepareEmptyHands } from "../guanzhong-opening";

const turn = {
  phase: "Playing",
  setupPhase: "Done",
  turnPhase: "AwaitingJinnang",
  round: 7,
  turnNumber: 36,
  activeIndex: 2,
  decisionOwner: 2,
} as const;
const decision = {
  capitalChoices: null,
  choices: [],
  reaction: null,
  reactionSeq: null,
  reactionDeadlineAt: null,
  pendingLand: null,
  pendingDebt: null,
  treasureVisitor: null,
  pendingJinnang: null,
  pendingSkill: null,
};

describe("frameDiag 窗口摘要", () => {
  it("分位:升序截取,p95 取 95% 位样本,p50 取中位样本", () => {
    const deltas = [16, 17, 18, 19, 100]; // 升序,5 帧
    const s = summarizeDeltas(deltas);
    expect(s.frames).toBe(5);
    expect(s.p50).toBe(18); // floor(5*0.5)=2 → 第 3 个
    expect(s.p95).toBe(100); // floor(5*0.95)=4 → 第 5 个
    expect(s.max).toBe(100);
    expect(summarizeDeltas([16.66, 16.7, 16.68]).p50).toBeCloseTo(16.68, 1);
  });

  it("空窗没有帧距样本，分位与极值缺失", () => {
    expect(summarizeDeltas([])).toEqual({ frames: 0, p50: null, p95: null, max: null });
  });
});

describe("frameDiag LoAF 拆分", () => {
  it("按 WebView 的样式布局起点读到帧末，并区分脚本中的强制布局与主动暂停", () => {
    const r = splitLoaf({
      startTime: 1000,
      duration: 120,
      styleAndLayoutStart: 1090,
      scripts: [
        { startTime: 1000, duration: 25.5 },
        {
          startTime: 1030,
          duration: 40,
          invokerType: "event-listener",
          sourceFunctionName: "receive",
          sourceCharPosition: 13,
          forcedStyleAndLayoutDuration: 6,
          pauseDuration: 4,
        },
      ],
    });
    expect(r.durMs).toBe(120);
    expect(r.scriptMs).toBeCloseTo(65.5, 1);
    expect(r.styleLayoutMs).toBeCloseTo(30, 1);
    expect(r.longestScript).toMatchObject({
      startTime: 1030,
      duration: 40,
      invokerType: "event-listener",
      sourceFunctionName: "receive",
      sourceCharPosition: 13,
      forcedStyleAndLayoutDuration: 6,
      pauseDuration: 4,
    });
  });

  it("无渲染和低精度时间导致的起点倒挂都不计入布局耗时", () => {
    const r = splitLoaf({ startTime: 100, duration: 80, styleAndLayoutStart: 0 });
    expect(r.scriptMs).toBeNull();
    expect(r.styleLayoutMs).toBe(0);
    const neg = splitLoaf({ startTime: 100, duration: 10, styleAndLayoutStart: 110.2 });
    expect(neg.styleLayoutMs).toBe(0); // 起点倒挂夹到 0
  });
});

type Observation = Pick<PerformanceEntry, "startTime" | "duration"> & {
  scripts?: readonly { startTime: number; duration: number }[];
};

interface FrameHost {
  diag: ReturnType<typeof startFrameDiag>;
  frame(at: number): void;
  tick(at: number): void;
  advance(at: number): void;
  visibility(at: number, state: DocumentVisibilityState): void;
  observe(type: string, entry: Observation, defer?: boolean): void;
}

function withFrameHost(run: (host: FrameHost) => void, entryTypes: string[] = []): void {
  let now = 100;
  let frame: FrameRequestCallback | null = null;
  let tick: (() => void) | null = null;
  const observers = new Map<string, TestObserver>();
  class TestObserver {
    static supportedEntryTypes = entryTypes;
    entries: Observation[] = [];

    constructor(private readonly notify: (list: { getEntries(): Observation[] }) => void) {}

    observe({ type }: { type: string }) {
      observers.set(type, this);
    }

    takeRecords() {
      return this.entries.splice(0);
    }

    deliver() {
      this.notify({ getEntries: () => this.takeRecords() });
    }

    disconnect() {
      this.entries.length = 0;
    }
  }

  const replacements = {
    document: Object.assign(new EventTarget(), {
      visibilityState: "visible" as DocumentVisibilityState,
    }),
    performance: { timeOrigin: 1760000000000, now: () => now },
    PerformanceObserver: TestObserver,
    requestAnimationFrame(callback: FrameRequestCallback) {
      frame = callback;
      return 1;
    },
    cancelAnimationFrame() {
      frame = null;
    },
    setInterval(callback: () => void) {
      tick = callback;
      return 1;
    },
    clearInterval() {
      tick = null;
    },
  };
  const originals = Object.entries(replacements).map(([key, value]) => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
    return { key, descriptor };
  });
  let diag: ReturnType<typeof startFrameDiag> | undefined;
  try {
    diag = startFrameDiag(readEffectCounts, "game", { turn, decision, connection: null });
    run({
      diag,
      frame(at) {
        now = at;
        if (frame === null) throw new Error("没有待执行的帧回调");
        const callback = frame;
        frame = null;
        callback(at);
      },
      tick(at) {
        now = at;
        tick?.();
      },
      advance(at) {
        now = at;
      },
      visibility(at, state) {
        now = at;
        replacements.document.visibilityState = state;
        replacements.document.dispatchEvent(new Event("visibilitychange"));
      },
      observe(type, entry, defer = false) {
        const observer = observers.get(type);
        if (observer === undefined) throw new Error(`没有观测 ${type}`);
        observer.entries.push(entry);
        if (!defer) observer.deliver();
      },
    });
  } finally {
    try {
      diag?.stop();
    } finally {
      for (const { key, descriptor } of originals) {
        if (descriptor === undefined) Reflect.deleteProperty(globalThis, key);
        else Object.defineProperty(globalThis, key, descriptor);
      }
    }
  }
}

it("同窗漏报任一 LoAF 脚本明细时不冒充总量，明确的空列表仍计零", () => {
  withFrameHost(
    ({ diag, observe, tick, advance }) => {
      observe("long-animation-frame", { startTime: 110, duration: 60 });
      observe("long-animation-frame", {
        startTime: 180,
        duration: 60,
        scripts: [{ startTime: 190, duration: 12 }],
      });
      tick(250);
      observe("long-animation-frame", { startTime: 255, duration: 60, scripts: [] });
      advance(320);
      const dump = diag.stop();
      expect(dump.slowFrames.map((frame) => frame.scriptMs)).toEqual([null, 12, 0]);
      expect(dump.windows.map((window) => window.loafScriptMs)).toEqual([null, 0]);
    },
    ["long-animation-frame"],
  );
});

it("实际窗口各帧只计一次，在局取用和停采都包含有样本的末窗", () => {
  withFrameHost(({ diag, frame, tick, advance }) => {
    frame(116);
    frame(196);
    for (let at = 212; at <= 5156; at += 16) frame(at);
    tick(5160);
    frame(5172);
    frame(5188);
    advance(5190);
    const collected = diag.collect();
    expect(collected).toMatchObject({ loafSupported: false, longTaskSupported: false });
    expect(collected.windows).toMatchObject([
      { t0: 100, t1: 5160, frames: 311, p50: 16, p95: 16, max: 80 },
      { t0: 5160, t1: 5190, frames: 2, p50: 16, p95: 16, max: 16 },
    ]);
    expect(collected.jank).toMatchObject([{ t: 196, deltaMs: 80 }]);

    frame(5204);
    advance(5210);
    expect(diag.stop()).toMatchObject({
      stoppedAt: 5210,
      windows: [
        { t0: 100, t1: 5160, frames: 311, max: 80 },
        { t0: 5160, t1: 5210, frames: 3, max: 16 },
      ],
    });
    expect(collected.windows[1]).toMatchObject({ t1: 5190, frames: 2 });
  });
});

it("后台封窗，首帧等待单列，连同迟到的后台观测均从前台窗口排除", () => {
  withFrameHost(
    ({ diag, frame, tick, visibility, advance, observe }) => {
      frame(120);
      frame(140);
      advance(215);
      recordFrameWork("game", "fold", 155);
      const unfinished = diag.collect();
      recordFrameWork("game", "fold", 210);
      recordFrameWork("previous", "archive", 100);
      observe("longtask", { startTime: 155, duration: 60 }, true);
      advance(230);
      observe("long-animation-frame", { startTime: 165, duration: 65 }, true);
      visibility(240, "hidden");
      expect(diag.collect().windows).toMatchObject([
        { t0: 100, t1: 240, frames: 1, max: 20, longTasks: 1, longTaskMs: 60, loafCount: 1 },
      ]);

      advance(2000);
      recordOpeningControls("game", true, "pickCapital", false);
      expect(diag.collect().opening?.decision).toBeUndefined();
      recordFrameWork("game", "archive", 1600);
      observe("longtask", { startTime: 1000, duration: 100 });
      tick(7000);
      expect(diag.collect().windows).toHaveLength(1);
      visibility(8050, "visible");
      advance(8100);
      recordFrameWork("game", "archive", 8070);
      observe("long-animation-frame", { startTime: 7970, duration: 125 });
      observe("longtask", { startTime: 7980, duration: 110 });
      advance(8290);
      observe("longtask", { startTime: 8200, duration: 90 }, true);
      frame(8440);
      frame(8460);
      advance(8480);

      const dump = diag.stop();
      expect(unfinished.windows[0].longestWork?.fold).toMatchObject({ count: 1, totalMs: 60 });
      expect(dump.windows.map((w) => w.longestWork)).toEqual([
        { fold: { startTime: 155, duration: 60, count: 2, totalMs: 65 } },
        { archive: { startTime: 8070, duration: 30, count: 1, totalMs: 30 } },
      ]);
      expect(dump).toMatchObject({
        timeOrigin: 1760000000000,
        initialVisibility: "visible",
        loafSupported: true,
        longTaskSupported: true,
        windows: [
          { t0: 100, t1: 240, frames: 1, max: 20, longTasks: 1, longTaskMs: 60, loafCount: 1 },
          { t0: 8050, t1: 8480, frames: 1, max: 20, longTasks: 1, longTaskMs: 90, loafCount: 0 },
        ],
        visibility: [
          { type: "hidden", t: 240 },
          { type: "visible", t: 8050 },
          { type: "first-frame", t: 8440, waitMs: 390 },
        ],
        jank: [],
        slowFrames: [{ t: 165, durMs: 65 }],
      });
    },
    ["longtask", "long-animation-frame"],
  );
});

it("缓冲淘汰仍能查到省略数和最重卡顿发生时的演出", () => {
  withFrameHost(
    ({ diag, frame, tick, visibility, observe }) => {
      frame(116);
      const fx = useFxStore.getState();
      fx.addMarching("帧诊测试");
      try {
        frame(316);
      } finally {
        fx.removeMarching("帧诊测试");
      }
      for (let at = 317; at <= 2316; at++) frame(at);
      expect(diag.collect().windows[0]).toMatchObject({ frames: 2000, omittedFrames: 1, max: 200 });

      let at = 2316;
      for (let i = 1; i <= 500; i++) {
        at += 60;
        frame(at);
        if (i <= 51) {
          observe("long-animation-frame", { startTime: at - 60, duration: i === 1 ? 50 : 60 });
        }
        if (i % 80 === 0) tick(at);
      }
      for (let i = 0; i < 61; i++) {
        visibility(at + 10, "hidden");
        visibility(at + 20, "visible");
        at += 20;
      }
      const dump = diag.stop();
      expect(dump).toMatchObject({
        worstJank: { t: 316, deltaMs: 200, ctx: { marching: fx.marching.size + 1 } },
        worstWindow: { max: 200, omittedFrames: 81, jankCount: 81, jankMs: 5000 },
        omitted: { windows: 7, jank: 1, slowFrames: 1, visibility: 2 },
      });
      expect(dump.windows).toHaveLength(60);
      expect(dump.jank).toHaveLength(500);
      expect(dump.jank[0]).toMatchObject({ t: 2376, deltaMs: 60 });
      expect(dump.slowFrames).toHaveLength(50);
      expect(dump.slowFrames.every((entry) => entry.durMs === 60)).toBe(true);
      expect(dump.visibility).toHaveLength(120);
    },
    ["long-animation-frame"],
  );
});

it("首画跨窗分开记录解码等待、绘制与最重长任务，等其他席时不提前算作本席可选", () => {
  withFrameHost(
    ({ diag, frame, tick, observe, advance }) => {
      frame(116);
      advance(400);
      recordFrameWork("game", "cityDecodeWait", 120);
      recordFrameWork("game", "cityPaint", 390);
      observe("longtask", { startTime: 315, duration: 80 });
      frame(406);
      tick(5100);
      const pending = diag.collect().opening!;
      advance(5120);
      recordFrameWork("game", "cityPaint", 5100);
      recordOpeningControls("game", true, undefined, false);
      frame(5130);
      advance(6200);
      recordOpeningControls("previous", true, "pickCapital", true);
      expect(diag.collect().opening?.decision).toBeUndefined();
      advance(6300);
      recordOpeningControls("game", true, "pickCapital", false);
      recordFrameWork("game", "cityPaint", 6100);
      expect(pending.revealedAt).toBeUndefined();
      expect(diag.stop().opening).toMatchObject({
        entry: "first",
        enteredAt: 100,
        revealedAt: 5120,
        candidatesAt: 5120,
        frameAt: 5130,
        decision: { kind: "pickCapital", at: 6300 },
        longestTask: { startTime: 315, duration: 80 },
        work: {
          cityDecodeWait: { startTime: 120, duration: 280, count: 1 },
          cityPaint: { startTime: 5100, duration: 20, count: 2, totalMs: 30 },
        },
      });
    },
    ["longtask"],
  );
});

it("长局保留首个有效前台窗和最长帧距所在窗，临时取用不提前封窗", () => {
  withFrameHost(({ diag, frame, tick, visibility }) => {
    visibility(110, "hidden");
    expect(diag.collect()).toMatchObject({
      firstWindow: null,
      worstWindow: null,
      windows: [{ frames: 0, jankCount: null, jankMs: null }],
    });
    visibility(500, "visible");
    frame(516);
    frame(566);
    tick(570);
    frame(576);
    frame(766);
    expect(diag.collect().worstWindow).toMatchObject({ t1: 766, frames: 2, max: 190 });
    frame(846);
    tick(850);
    for (let i = 1; i <= 60; i++) {
      frame(846 + i * 16);
      tick(850 + i * 16);
    }
    const dump = diag.stop();
    expect(dump.windows).toHaveLength(60);
    expect(dump.windows[0].t0).toBe(850);
    expect(dump).toMatchObject({
      omitted: { windows: 3 },
      firstWindow: {
        t0: 500,
        t1: 570,
        visibility: "visible",
        frames: 1,
        max: 50,
        jankCount: 0,
        jankMs: 0,
      },
      worstWindow: {
        t0: 570,
        t1: 850,
        visibility: "visible",
        frames: 3,
        p50: 80,
        p95: 190,
        max: 190,
        jankCount: 2,
        jankMs: 270,
        omittedFrames: 0,
        ctx: { marching: 0 },
      },
      worstJank: { t: 766, deltaMs: 190 },
    });
  });
});

it("按超 50 毫秒的帧距总和另存三个重窗，最慢窗易位、反复取用及滚动淘汰均不重计", () => {
  withFrameHost(({ diag, frame, tick }) => {
    let at = 110;
    frame(at);
    const finish = (...deltas: number[]) => {
      for (const delta of deltas) frame((at += delta));
      tick(at);
    };
    finish(800, 800); // 首窗
    finish(810); // 最慢窗后被换下
    finish(300, 300, 300, 50);
    finish(400, 400);
    finish(500);
    frame((at += 900));
    const live = diag.collect();
    expect(live.heavyWindows).toMatchObject([
      { jankCount: 3, jankMs: 900, over300Count: 0 },
      { jankCount: 1, jankMs: 810, over300Count: 1 },
      { jankCount: 2, jankMs: 800, over300Count: 2 },
    ]);
    expect(diag.collect().heavyWindows).toEqual(live.heavyWindows);
    tick(at);
    for (let i = 0; i < 60; i++) finish(16);
    const dump = diag.stop();
    expect(dump.firstWindow?.jankMs).toBe(1600);
    expect(dump.worstWindow?.max).toBe(900);
    expect(dump.heavyWindows).toEqual(live.heavyWindows);
    expect(dump.totals).toEqual({ frames: 71, jankCount: 10, over300Count: 7 });
    expect(dump.windows.every((w) => w.jankCount === 0)).toBe(true);
  });
});

it("城伤归账后换窗查阅不重记，下一击仍按实收记一笔", () => {
  const game = prepareEmptyHands();
  const [from, target] = unownedRoute(game, 2);
  armPhase(game, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
  grantProperty(game, 1, target.propertyId, 1);
  placePlayer(game, 0, from.index);
  giveJinnang(game, 0, ["冲车", "冲车"]);
  const fx = useFxStore.getState();
  function pay() {
    const card = { type: "useJinnang", cardId: "冲车" } as const;
    expect(game.submitCommand(card)).toBeUndefined();
    expect(game.submitCommand({ ...card, targets: [target.index] })).toBeUndefined();
    const result = extractBatchEvents(game, game.gameEvents).find(
      (row) => row.kind === "strikeResult",
    )!;
    fx.showStrike(finalStrikeFrame(result));
  }
  try {
    withFrameHost(({ diag, frame, tick }) => {
      frame(110);
      pay();
      frame(210);
      tick(220);
      fx.alignStrikes();
      frame(310);
      pay();
      frame(410);
      expect(diag.stop().windows.map((window) => window.scene!.settlements)).toEqual([
        [{ at: 110, source: "城伤", seats: 1 }],
        [{ at: 310, source: "城伤", seats: 1 }],
      ]);
    });
  } finally {
    fx.resetFx();
  }
});

it("重窗留住同窗命令、相位和公开演出，隔离后台并排除命令内容和付款人身份", () => {
  withFrameHost(({ diag, frame, tick, visibility, advance }) => {
    frame(110);
    frame(710);
    visibility(720, "hidden");
    recordAttack("投石", "命中");
    const request = { kind: "command", id: 11, command: "useJinnang" } as const;
    diag.observe({ ...request, at: 740, stage: "sent" });
    diag.observe({
      kind: "state",
      at: 780,
      changes: {
        decision: { ...decision, choices: [{ id: "不可留存的手牌", available: true }] },
        connection: { roomId: "不可留存的房间", status: "open", failure: null },
      },
    });
    visibility(800, "visible");
    frame(810);
    advance(820);
    diag.observe({ kind: "state", at: 820, changes: { decision, connection: null } });
    diag.observe({ ...request, id: 12, at: 820, stage: "blocked", reason: "不可留存的原因" });
    diag.observe({ ...request, id: 13, at: 820, stage: "sent" });
    advance(850);
    diag.observe({
      ...request,
      id: 13,
      at: 850,
      stage: "result",
      outcome: "accepted",
      logOffset: 214,
    });
    diag.observe({ kind: "state", at: 850, changes: { turn: { ...turn, turnPhase: "Roll" } } });
    recordAttack("火烧连营", "命中");
    const fx = useFxStore.getState();
    try {
      fx.showBurningPulse(7, 1);
      const rewards = [0, 1, 2].map((seat) => ({
        seat,
        playerId: "不可留存的身份",
        guohao: "吴",
        amount: 1,
        cashAfter: 10,
      }));
      useFxStore.setState({
        strike: {
          ...fx.strike,
          income: { kind: "cityIncome", turn: 36, round: 7, complete: true, rewards },
        },
      });
      frame(1010);
      const live = diag.collect();
      advance(1020);
      recordAttack("冲车", "命中");
      frame(1150);
      tick(1160);
      for (let i = 1; i <= 61; i++) {
        frame(1150 + i * 16);
        recordAttack("投石", "命中");
        tick(1160 + i * 16);
      }
      const dump = diag.stop();
      expect(live.heavyWindows![0].scene!.attacks).toHaveLength(1);
      expect(dump.heavyWindows![0].scene).toMatchObject({
        turn,
        pending: ["1项选择"],
        connection: "open",
        turns: [{ at: 850, turnPhase: "Roll" }],
        commands: [
          { id: 12, stage: "blocked" },
          { id: 13, at: 820, stage: "sent" },
          { id: 13, at: 850, stage: "result", outcome: "accepted", logOffset: 214 },
        ],
        attacks: [
          { at: 850, card: "火烧连营" },
          { at: 1020, card: "冲车" },
        ],
        burning: [{ at: 850, tileIndex: 7 }],
        settlements: [{ at: 850, source: "守城", seats: 3 }],
      });
      expect(JSON.stringify(dump)).not.toContain("不可留存");
    } finally {
      fx.resetFx();
    }
  });
});
