// 帧诊（ADR-0047）。直接推进平台时钟与帧回调，验证取用的诊断证据。
import { describe, it, expect } from "bun:test";
import {
  recordFrameWork,
  recordOpeningControls,
  startFrameDiag,
  summarizeDeltas,
  splitLoaf,
} from "@app/frameDiag";
import { readEffectCounts, useFxStore } from "@app/fx/fxStore";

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
    expect(r.scriptMs).toBe(0);
    expect(r.styleLayoutMs).toBe(0);
    const neg = splitLoaf({ startTime: 100, duration: 10, styleAndLayoutStart: 110.2 });
    expect(neg.styleLayoutMs).toBe(0); // 起点倒挂夹到 0
  });
});

type Observation = Pick<PerformanceEntry, "startTime" | "duration">;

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
    diag = startFrameDiag(readEffectCounts, "game");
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
      expect(dump.windows.map((w) => w.longestWork)).toEqual([
        { fold: { startTime: 155, duration: 60 } },
        { archive: { startTime: 8070, duration: 30 } },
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
