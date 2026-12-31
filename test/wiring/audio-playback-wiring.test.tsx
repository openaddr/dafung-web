import { afterAll, beforeAll, expect, it, spyOn } from "bun:test";
import { AudioProvider } from "@app/fx/AudioProvider";
import { BackgroundMusic } from "@app/fx/BackgroundMusic";
import { SOUND_CLIPS, soundClipUrl } from "@app/fx/sound-clips";
import { present, resetFxOrchestration } from "@app/fx/orchestrator";
import { createEngineSink } from "@app/fx/sinks";
import { useFxStore } from "@app/fx/fxStore";
import { setCatchupScale } from "@app/fx/timings";
import {
  getAudio,
  MediaAudioPlayer,
  setAudio,
  subscribeAudioPlayback,
  type AudioPlaybackEvent,
} from "@app/fx/audio";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { installControlledClock } from "./controlled-clock";
import { ensureHappyDom, releaseHappyDom } from "./happy-dom-register";
import { soundEventOf } from "./record-audio";

beforeAll(ensureHappyDom);
afterAll(releaseHappyDom);

const draw = { kind: "handDraw", seat: 0, count: 2, self: true } as const;
const flight = {
  kind: "cashDelta",
  playerId: "p4",
  from: { tileIndex: 4 },
  amount: 20,
  sound: { event: "coin" },
} as const;

function arriveCoin() {
  const { cashFlies, removeCashFly } = useFxStore.getState();
  removeCashFly(cashFlies[0].id)!.onArrival!();
}

const income = () => ({
  kind: "cityIncome" as const,
  turn: 2,
  round: 1,
  complete: true,
  rewards: [{ seat: 0, playerId: "p0", guohao: "魏", amount: 5, cashAfter: 15 }],
});

function listenForDraw() {
  const paper: string[] = [];
  const play = spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (
    this: HTMLMediaElement,
  ) {
    if (soundEventOf(this.getAttribute("src")) === "jinnangDraw") paper.push(this.src);
    return Promise.resolve();
  });
  const clock = installControlledClock({ monotonic: true });
  const heard: [string, number][] = [];
  const unsubscribe = subscribeAudioPlayback((event) => {
    if (event.kind === "start") heard.push([event.sound, event.atMs]);
  });
  setAudio(new MediaAudioPlayer({ preload: false }));
  return {
    sink: createEngineSink(),
    clock,
    heard,
    paper,
    [Symbol.dispose]() {
      unsubscribe();
      setAudio(null);
      resetFxOrchestration();
      setCatchupScale(1);
      clock.restore();
      play.mockRestore();
    },
  };
}

it("轮末归账与摸牌错拍，本席摸一张或两张各响一次，连续入手换一条纸声", async () => {
  using _random = spyOn(Math, "random").mockReturnValue(0);
  using audio = listenForDraw();
  const { sink, clock, heard, paper } = audio;
  await present([income(), draw], sink);
  await clock.settle();
  expect(heard).toEqual([["coin", 0]]);
  await clock.advance(175);
  expect(heard).toEqual([
    ["coin", 0],
    ["jinnangDraw", 175],
  ]);

  await clock.advance(300);
  await present([{ ...draw, count: 1 }], sink);
  await clock.settle();
  expect(heard.at(-1)).toEqual(["jinnangDraw", 475]);
  expect(paper).toHaveLength(2);
  expect(paper[1]).not.toBe(paper[0]);

  // 摸牌演出先出队、末笔守城收益已入队时，仍在本拍交接。
  await clock.advance(300);
  const payment = income();
  useFxStore.setState({ strike: { pending: [payment], frame: null } });
  await present([draw], sink);
  await present([payment], sink);
  await clock.advance(175);
  expect(heard.slice(-2)).toEqual([
    ["coin", 775],
    ["jinnangDraw", 950],
  ]);
});

it.each([
  { scale: 1, arrival: 450, gap: 10, paper: 625 },
  { scale: 3, arrival: 150, gap: 3, paper: 208 },
])("$scale 倍速，跨拍摸牌只补足从铜钱抵达算起的间隔", async ({ scale, arrival, gap, paper }) => {
  using audio = listenForDraw();
  const { sink, clock, heard } = audio;
  setCatchupScale(scale);
  await present([flight], sink);
  await clock.advance(arrival);
  arriveCoin();
  await clock.settle();
  await clock.advance(gap);
  await present([draw], sink);
  await clock.advance(paper - arrival - gap - 1);
  expect(heard).toEqual([["coin", arrival]]);
  await clock.advance(1);
  expect(heard).toEqual([
    ["coin", arrival],
    ["jinnangDraw", paper],
  ]);
});

it("守城归账后等纸声时，技能铜钱才抵达，从这枚落币算起只补不足", async () => {
  using audio = listenForDraw();
  const { sink, clock, heard } = audio;
  await present([flight], sink);
  await clock.advance(370);
  await present([income(), draw], sink);
  await clock.advance(80);
  arriveCoin();
  await clock.settle();
  await clock.advance(95);
  expect(heard).toEqual([
    ["coin", 370],
    ["coin", 450],
  ]);
  await clock.advance(80);
  expect(heard).toEqual([
    ["coin", 370],
    ["coin", 450],
    ["jinnangDraw", 625],
  ]);
});

it.each(["新响应窗", "吸附", "减少动态效果"])("%s 立即撤下待落的纸声", async (boundary) => {
  using audio = listenForDraw();
  const { sink, clock, heard } = audio;
  await present([income(), draw], sink);
  await clock.advance(80);
  if (boundary === "新响应窗") await present([{ kind: "reactionOpened", seq: 1 }], sink);
  else if (boundary === "减少动态效果") useFxStore.getState().alignStrikes("reduce");
  else {
    sink.discardCashFlights();
    getAudio().stop("presentation", "fade");
  }
  await clock.advance(120);
  expect(heard).toEqual([["coin", 0]]);
});

it("重叠开播和自然结束按实例配对，试听不入诊断", async () => {
  const played: HTMLMediaElement[] = [];
  const ready = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  using _play = spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (
    this: HTMLMediaElement,
  ) {
    played.push(this);
    const pending = ready[played.length - 1];
    return pending === undefined ? Promise.resolve() : pending.promise;
  });
  const clock = installControlledClock({ monotonic: true });
  const player = new MediaAudioPlayer({ preload: false });
  const events: AudioPlaybackEvent[] = [];
  const unsubscribe = subscribeAudioPlayback((event) => events.push(event));
  try {
    player.play("diceLand");
    player.play("diceLand");
    await clock.advance(23);
    expect(events).toEqual([]);

    ready[1].resolve();
    await clock.settle();
    await clock.advance(11);
    ready[0].resolve();
    await clock.settle();
    expect(events).toEqual([
      {
        kind: "start",
        sound: "diceLand",
        atMs: 23,
        clip: played[1].src.split("/").at(-1)!,
        instanceId: expect.any(Number),
      },
      {
        kind: "start",
        sound: "diceLand",
        atMs: 34,
        clip: played[0].src.split("/").at(-1)!,
        instanceId: expect.any(Number),
      },
    ]);
    const [second, first] = events;
    expect(second.instanceId).not.toBe(first.instanceId);

    await clock.advance(17);
    played[0].dispatchEvent(new Event("ended"));
    await clock.advance(21);
    played[1].dispatchEvent(new Event("ended"));
    expect(events.slice(2)).toEqual([
      {
        sound: first.sound,
        instanceId: first.instanceId,
        kind: "end",
        atMs: 51,
        reason: "natural",
      },
      {
        sound: second.sound,
        instanceId: second.instanceId,
        kind: "end",
        atMs: 72,
        reason: "natural",
      },
    ]);

    player.audition("diceLand", () => {});
    await clock.settle();
    played[2].dispatchEvent(new Event("ended"));
    expect(events).toHaveLength(4);
  } finally {
    unsubscribe();
    player.dispose();
    clock.restore();
  }
});

it("升级录音再次轮到时避开已失效的媒体，紧接的两次升级各响一声", async () => {
  using _random = spyOn(Math, "random").mockReturnValue(0);
  using _warn = spyOn(console, "warn").mockImplementation(() => {});
  const played: HTMLMediaElement[] = [];
  using _play = spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (
    this: HTMLMediaElement,
  ) {
    played.push(this);
    return this.error === null
      ? Promise.resolve()
      : Promise.reject(new DOMException("媒体已失效", "NotSupportedError"));
  });
  const player = new MediaAudioPlayer({ preload: false });
  const events: AudioPlaybackEvent[] = [];
  const unsubscribe = subscribeAudioPlayback((event) => events.push(event));
  try {
    player.play("upgrade");
    await Promise.resolve();
    const first = played[0];
    const original = first.src;
    first.dispatchEvent(new Event("ended"));
    // 媒体已报错，但 error 事件还在排队。
    Object.defineProperty(first, "error", { value: { code: 4, message: "无可用音源" } });
    player.play("upgrade");
    player.play("upgrade");
    await Promise.resolve();
    first.dispatchEvent(new Event("error"));
    expect(played).toHaveLength(3);
    expect(played[2].src).toBe(original);
    for (const audio of played.slice(1)) audio.dispatchEvent(new Event("ended"));
    expect(events.map((event) => (event.kind === "start" ? "start" : event.reason))).toEqual([
      "start",
      "natural",
      "start",
      "start",
      "natural",
      "natural",
    ]);
  } finally {
    unsubscribe();
    player.dispose();
  }
});

it("播放被拒、升级解码失败和快速取消各记一次收声，迟到的媒体回调不补报", async () => {
  using _random = spyOn(Math, "random").mockReturnValue(0);
  const played: HTMLMediaElement[] = [];
  const ready = Array.from({ length: 3 }, () => Promise.withResolvers<void>());
  using _play = spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (
    this: HTMLMediaElement,
  ) {
    played.push(this);
    return ready[played.length - 1].promise;
  });
  using _warn = spyOn(console, "warn").mockImplementation(() => {});
  const clock = installControlledClock({ monotonic: true });
  const player = new MediaAudioPlayer({ preload: false });
  const events: AudioPlaybackEvent[] = [];
  const unsubscribe = subscribeAudioPlayback((event) => events.push(event));
  try {
    player.play("cityConquest");
    await clock.advance(14);
    ready[0].reject(new DOMException("媒体拒绝开播", "NotAllowedError"));
    await clock.settle();

    player.play("upgrade");
    await clock.advance(7);
    Object.defineProperty(played[1], "error", { value: { code: 3, message: "解码中断" } });
    played[1].dispatchEvent(new Event("error"));
    ready[1].reject(new Error("媒体同时拒绝开播"));
    await clock.settle();

    player.play("victory");
    await clock.advance(14);
    player.stop("all");
    ready[2].reject(new DOMException("已暂停", "AbortError"));
    played[2].dispatchEvent(new Event("ended"));
    await clock.settle();

    expect(events).toEqual([
      {
        kind: "end",
        sound: "cityConquest",
        atMs: 14,
        instanceId: expect.any(Number),
        reason: "failed",
        failure: {
          clip: "city-conquest.ogg",
          source: "play",
          name: "NotAllowedError",
          message: "媒体拒绝开播",
        },
      },
      {
        kind: "end",
        sound: "upgrade",
        atMs: 21,
        instanceId: expect.any(Number),
        reason: "failed",
        failure: {
          clip: "wood_misc_01.ogg",
          source: "media",
          code: 3,
          message: "解码中断",
        },
      },
      {
        kind: "end",
        sound: "victory",
        atMs: 35,
        instanceId: expect.any(Number),
        reason: "cancelled",
      },
    ]);
  } finally {
    unsubscribe();
    player.dispose();
    clock.restore();
  }
});

it("节拍、替换、静音和切后台在实际收声时各记原因", async () => {
  using _play = spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
  const clock = installControlledClock({ monotonic: true });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const visibility = Object.getOwnPropertyDescriptor(document, "visibilityState");
  const events: AudioPlaybackEvent[] = [];
  const ends = () => events.filter((event) => event.kind === "end");
  const unsubscribe = subscribeAudioPlayback((event) => events.push(event));
  const discardPresentation = () => getAudio().stop("all");
  document.addEventListener("visibilitychange", discardPresentation);
  try {
    act(() => root.render(<AudioProvider>{null}</AudioProvider>));
    const audio = getAudio();
    audio.play("cityConquest", 96);
    audio.play("reactionOpen");
    await clock.advance(16);
    audio.play("reactionTick");
    await clock.advance(79);
    expect(ends()).toEqual([]);
    await clock.advance(1);
    expect(ends()).toEqual([
      {
        kind: "end",
        sound: "cityConquest",
        atMs: 96,
        instanceId: expect.any(Number),
        reason: "beatFade",
      },
    ]);

    await clock.advance(150);
    audio.setMuted(true);
    audio.setMuted(false);
    audio.play("victory");
    await clock.settle();
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
    expect(ends().map(({ sound, reason }) => [sound, reason])).toEqual([
      ["cityConquest", "beatFade"],
      ["reactionOpen", "replaced"],
      ["reactionTick", "muted"],
      ["victory", "background"],
    ]);
  } finally {
    unsubscribe();
    document.removeEventListener("visibilitychange", discardPresentation);
    if (visibility === undefined) Reflect.deleteProperty(document, "visibilityState");
    else Object.defineProperty(document, "visibilityState", visibility);
    act(() => root.unmount());
    clock.restore();
    host.remove();
  }
});

it("AudioContext 时钟停零时仍用网页媒体播放，反应提醒平滑压低和恢复结算尾音", async () => {
  class FrozenAudioContext {
    readonly state = "running";
    readonly currentTime = 0;
    readonly destination = {};

    createGain() {
      return {
        gain: { value: 0, setValueAtTime() {}, exponentialRampToValueAtTime() {} },
        connect() {},
      };
    }

    createOscillator() {
      return {
        frequency: { setValueAtTime() {}, exponentialRampToValueAtTime() {} },
        connect: (node: ReturnType<FrozenAudioContext["createGain"]>) => node,
        start() {},
        stop() {},
      };
    }

    async close() {}
  }
  const original = Object.getOwnPropertyDescriptor(window, "AudioContext");
  Object.defineProperty(window, "AudioContext", { configurable: true, value: FrozenAudioContext });
  const played: HTMLMediaElement[] = [];
  using _play = spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (
    this: HTMLMediaElement,
  ) {
    played.push(this);
    return Promise.resolve();
  });
  const paused = new Set<HTMLMediaElement>();
  using _pause = spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(function (
    this: HTMLMediaElement,
  ) {
    paused.add(this);
  });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const clock = installControlledClock({ monotonic: true });
  try {
    act(() => root.render(<AudioProvider>{null}</AudioProvider>));

    getAudio().play("buy");
    getAudio().play("buy");
    const tails = [...played];
    const originalVolumes = tails.map((element) => element.volume);
    getAudio().play("reactionTick");
    expect(played.map((element) => element.getAttribute("src"))).toEqual([
      "/assets/audio/playback/property-purchase.ogg",
      "/assets/audio/playback/property-purchase.ogg",
      "/assets/audio/playback/reaction-tick.ogg",
    ]);
    expect(played[0]).not.toBe(played[1]);
    expect(tails.map((element) => element.volume)).toEqual(originalVolumes);
    await clock.advance(20);
    const lowering = tails.map((element) => element.volume);
    expect(lowering.every((volume, i) => volume < originalVolumes[i])).toBe(true);
    await clock.advance(60);
    const lowered = tails.map((element) => element.volume);
    expect(lowered.every((volume, i) => volume < lowering[i])).toBe(true);
    played[2].dispatchEvent(new Event("ended"));
    expect(tails.map((element) => element.volume)).toEqual(lowered);
    getAudio().play("buy");
    expect(played[3].volume).toBe(originalVolumes[0]);
    await clock.advance(48);
    expect(tails.every(({ volume }, i) => volume > lowered[i] && volume < originalVolumes[i])).toBe(
      true,
    );
    await clock.advance(150);
    expect(tails.map((element) => element.volume)).toEqual(originalVolumes);
    expect(tails.some((element) => paused.has(element))).toBe(false);

    const arrive = getAudio().defer("diceLand");
    getAudio().setMuted(true);
    expect(tails.every((element) => paused.has(element) && !element.hasAttribute("src"))).toBe(
      true,
    );
    getAudio().play("diceLand");
    getAudio().setMuted(false);
    arrive();
    expect(played).toHaveLength(4);
    act(() => root.render(null));
    expect(played.every((element) => paused.has(element) && !element.hasAttribute("src"))).toBe(
      true,
    );
  } finally {
    act(() => root.unmount());
    clock.restore();
    host.remove();
    if (original) Object.defineProperty(window, "AudioContext", original);
    else Reflect.deleteProperty(window, "AudioContext");
  }
});

it("演出尾音渐出途中卡住，恢复后继续降低音量再停声", async () => {
  const played: HTMLMediaElement[] = [];
  using _play = spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (
    this: HTMLMediaElement,
  ) {
    played.push(this);
    return Promise.resolve();
  });
  const clock = installControlledClock({ monotonic: true });
  const player = new MediaAudioPlayer({ preload: false });
  try {
    player.play("cityConquest");
    const [tail] = played;
    player.stop("presentation", "fade");
    await clock.advance(16);
    const beforeStall = tail.volume;
    expect(beforeStall).toBeLessThan(1);

    await clock.advance(235, { stalled: true });
    expect(tail.hasAttribute("src")).toBe(true);
    expect(tail.volume).toBeGreaterThan(0);
    expect(tail.volume).toBeLessThan(beforeStall);
    await clock.advance(112);
    expect(tail.hasAttribute("src")).toBe(false);
  } finally {
    player.dispose();
    clock.restore();
  }
});

it("反应窗压低结算声的第一拍延迟时，恢复后仍分步变化", async () => {
  const played: HTMLMediaElement[] = [];
  using _play = spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (
    this: HTMLMediaElement,
  ) {
    played.push(this);
    return Promise.resolve();
  });
  const clock = installControlledClock({ monotonic: true });
  const player = new MediaAudioPlayer({ preload: false });
  try {
    player.play("cityConquest");
    player.play("reactionOpen");
    const [tail] = played;
    await clock.advance(74, { stalled: true });
    const firstGain = tail.volume;
    expect(firstGain).toBeGreaterThan(0.35);
    expect(firstGain).toBeLessThan(1);
    await clock.advance(16);
    expect(tail.volume).toBeCloseTo(0.35);
  } finally {
    player.dispose();
    clock.restore();
  }
});

it("起兵号声实际播放时压低对局音乐，收声后继续同一播放位置", async () => {
  const track = "/match.mp3";
  const hornReady = Promise.withResolvers<void>();
  const hornUrl = soundClipUrl(SOUND_CLIPS.gameStart);
  const started: HTMLMediaElement[] = [];
  using _play = spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (
    this: HTMLMediaElement,
  ) {
    started.push(this);
    return this.getAttribute("src") === hornUrl ? hornReady.promise : Promise.resolve();
  });
  const clock = installControlledClock({ monotonic: true });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const preferenceKey = "dafung.matchMusic";
  const previousPreference = localStorage.getItem(preferenceKey);
  try {
    localStorage.removeItem(preferenceKey);
    act(() =>
      root.render(
        <AudioProvider musicTracks={{ home: null, room: null, match: track }}>
          <BackgroundMusic scene="match" active />
        </AudioProvider>,
      ),
    );
    const music = host.querySelector("audio");
    if (music === null) throw new Error("缺少背景音乐播放器");
    music.currentTime = 12;
    const initialVolume = music.volume;
    expect(initialVolume).toBeCloseTo(0.05012, 5);

    getAudio().play("gameStart");
    await clock.advance(80);
    expect(music.volume).toBe(initialVolume);
    hornReady.resolve();
    await clock.settle();
    await clock.advance(64);
    const ducked = music.volume;
    expect(ducked).toBeCloseTo(0.02818, 5);

    const horn = started.find((element) => element.getAttribute("src") === hornUrl);
    if (horn === undefined) throw new Error("缺少起兵短号播放器");
    horn.dispatchEvent(new Event("ended"));
    await clock.advance(144);
    expect(music.volume).toBeGreaterThan(ducked);
    expect(music.volume).toBeLessThan(initialVolume);
    await clock.advance(156);
    expect(music.volume).toBe(initialVolume);
    getAudio().play("coin");
    await clock.settle();
    await clock.advance(64);
    expect(music.volume).toBe(initialVolume);
    expect(music.currentTime).toBe(12);
    expect(started.filter((element) => element === music)).toHaveLength(1);
  } finally {
    act(() => root.unmount());
    if (previousPreference === null) localStorage.removeItem(preferenceKey);
    else localStorage.setItem(preferenceKey, previousPreference);
    clock.restore();
    host.remove();
  }
});
