import { afterAll, beforeAll, expect, it, spyOn } from "bun:test";
import { IDBFactory } from "fake-indexeddb";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import type { MapSource } from "@dafung/core/engine/map-source";
import { AudioProvider } from "@app/fx/AudioProvider";
import { BACKGROUND_MUSIC_TRACKS } from "@app/fx/background-music-tracks";
import { MediaAudioPlayer, getAudio, setAudio } from "@app/fx/audio";
import { SOUND_CLIPS, soundClipUrl, type SoundEvent } from "@app/fx/sound-clips";
import { HOME_TID } from "@app/screens/home/testids";
import * as soundCandidates from "@app/screens/sound/sound-candidates";
import { TID } from "@app/screens/setup/testids";
import { SOUND_TID } from "@app/screens/sound/testids";
import { useGameStore } from "@app/store/gameStore";
import guanzhongData from "../../packages/core/maps/guanzhong.json";
import maps from "../../packages/core/maps/index.json";
import pkg from "../../package.json";
import { ensureHappyDom, releaseHappyDom } from "./happy-dom-register";

const mapSource: MapSource = {
  listMaps: async () => maps,
  loadMapData: async () => {
    throw new Error("试听不进入对局");
  },
};

let HomeScreen: (typeof import("@app/screens/home/HomeScreen"))["HomeScreen"];
let originalIndexedDb: PropertyDescriptor | undefined;

beforeAll(async () => {
  ensureHappyDom();
  (globalThis as Record<string, unknown>).__APP_VERSION__ = pkg.version;
  ({ HomeScreen } = await import("@app/screens/home/HomeScreen"));
  originalIndexedDb = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
  Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: new IDBFactory() });
});

afterAll(async () => {
  if (originalIndexedDb) Object.defineProperty(globalThis, "indexedDB", originalIndexedDb);
  else Reflect.deleteProperty(globalThis, "indexedDB");
  await releaseHappyDom();
});

function button(testId: string): HTMLButtonElement {
  const element = document.querySelector(`[data-testid="${testId}"]`);
  if (!(element instanceof HTMLButtonElement)) throw new Error(`缺少按钮 ${testId}`);
  return element;
}

const click = (testId: string) => act(async () => button(testId).click());

function createSoundMenuRoot() {
  Object.defineProperty(navigator, "webdriver", { value: true, configurable: true });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  return {
    root,
    async unmount() {
      await act(async () => root.unmount());
      host.remove();
      Reflect.deleteProperty(navigator, "webdriver");
    },
  };
}

function HomeWithSoundMenu() {
  const [soundOpen, setSoundOpen] = useState(false);
  return (
    <HomeScreen
      initialMapId="guanzhong"
      mapSource={mapSource}
      onSolo={() => {}}
      onOnline={() => {}}
      soundOpen={soundOpen}
      onSoundOpenChange={setSoundOpen}
    />
  );
}

it("首页列出每条游戏音效的触发说明，换声和关闭会停止试听", async () => {
  const { root, unmount } = createSoundMenuRoot();
  const played: { player: HTMLMediaElement; src: string | null; rate: number }[] = [];
  const paused: HTMLMediaElement[] = [];
  const play = spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (
    this: HTMLMediaElement,
  ) {
    played.push({ player: this, src: this.getAttribute("src"), rate: this.playbackRate });
    return Promise.resolve();
  });
  const pause = spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(function (
    this: HTMLMediaElement,
  ) {
    paused.push(this);
  });
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  const gameAudio = new MediaAudioPlayer({ preload: false });
  gameAudio.setMuted(true);
  setAudio(gameAudio);

  try {
    await act(async () => root.render(<HomeWithSoundMenu />));
    await click(HOME_TID.soundAudition);

    expect(played).toHaveLength(0);
    for (const event of Object.keys(SOUND_CLIPS) as SoundEvent[]) {
      const row = button(SOUND_TID.play(event));
      const description = row.getAttribute("aria-describedby");
      if (description === null) throw new Error(`缺少 ${event} 的触发说明`);
      expect(document.getElementById(description)?.textContent).toBeTruthy();
    }

    const dice = SOUND_TID.play("diceLand");
    const victory = SOUND_TID.play("victory");
    await click(dice);
    expect(played[0].src).toBe(soundClipUrl(SOUND_CLIPS.diceLand));
    expect(played[0].rate).toBe(1);
    expect(button(dice).getAttribute("aria-pressed")).toBe("true");

    await click(victory);
    expect(played[1].src).toBe(soundClipUrl(SOUND_CLIPS.victory));
    expect(paused).toContain(played[0].player);
    await act(async () => played[0].player.dispatchEvent(new Event("ended")));
    expect(button(victory).getAttribute("aria-pressed")).toBe("true");
    await act(async () => played[1].player.dispatchEvent(new Event("ended")));
    expect(button(victory).getAttribute("aria-pressed")).toBe("false");

    play.mockRejectedValueOnce(new Error("试播失败"));
    await click(dice);
    expect(document.querySelector(`[data-testid="${SOUND_TID.error}"]`)?.textContent).toContain(
      "骰签落定",
    );
    await click(dice);
    expect(document.querySelector(`[data-testid="${SOUND_TID.error}"]`)).toBeNull();
    expect(played).toHaveLength(3);

    await click(SOUND_TID.candidates("jinnangDraw"));
    expect(paused).toContain(played[2].player);
    const match = SOUND_TID.candidatePlay("match");
    const recording = SOUND_TID.candidatePlay("scroll-unroll.ogg");
    await click(match);
    expect(played.at(-1)?.src).toBe(soundClipUrl(SOUND_CLIPS.jinnangDraw));
    await click(recording);
    expect(played.at(-1)?.src).toBe("/assets/audio/scroll-unroll.ogg");
    expect(paused).toContain(played[3].player);
    expect(button(match).getAttribute("aria-pressed")).toBe("false");
    expect(button(recording).getAttribute("aria-pressed")).toBe("true");
    await click(SOUND_TID.candidatesClose);
    expect(paused).toContain(played[4].player);

    await click(SOUND_TID.close);
    expect(document.querySelector(`[data-testid="${SOUND_TID.dialog}"]`)).toBeNull();
    expect(getAudio()).toBe(gameAudio);
    gameAudio.play("coin");
    expect(played).toHaveLength(5);
  } finally {
    await unmount();
    setAudio(null);
    warn.mockRestore();
    pause.mockRestore();
    play.mockRestore();
  }
});

it("首页切到硬币和石击原录音时降低试听增益，对局仍按成品播放", async () => {
  const { root, unmount } = createSoundMenuRoot();
  const played: { src: string | null; volume: number }[] = [];
  using _play = spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (
    this: HTMLMediaElement,
  ) {
    played.push({ src: this.getAttribute("src"), volume: this.volume });
    return Promise.resolve();
  });
  const gameAudio = new MediaAudioPlayer({ preload: false });
  try {
    await act(async () => root.render(<HomeWithSoundMenu />));
    await click(HOME_TID.soundAudition);
    for (const [event, file] of [
      ["coin", "coin-drop.ogg"],
      ["cityHit", "audio-stone-impact.ogg"],
    ] as const) {
      await click(SOUND_TID.candidates(event));
      await click(SOUND_TID.candidatePlay("match"));
      const match = played.at(-1)!;
      await click(SOUND_TID.candidatePlay(file));
      const recording = played.at(-1)!;
      expect(recording.src).toBe("/assets/audio/" + file);
      expect(recording.volume).toBeGreaterThan(0);
      expect(recording.volume).toBeLessThan(match.volume / 2);
      await click(SOUND_TID.candidatesClose);
      gameAudio.play(event);
      expect(played.at(-1)).toEqual(match);
    }
  } finally {
    gameAudio.dispose();
    await unmount();
  }
});

it("首页为同一音效保存多个本机候选，换声立即生效，对局使用成品", async () => {
  const { root, unmount } = createSoundMenuRoot();
  const event = "coinsBox";
  const volumes: number[] = [];
  const sources: (string | null)[] = [];
  using _play = spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (
    this: HTMLMediaElement,
  ) {
    sources.push(this.getAttribute("src"));
    volumes.push(this.volume);
    return Promise.resolve();
  });
  using createUrl = spyOn(URL, "createObjectURL")
    .mockReturnValueOnce("blob:first-option")
    .mockReturnValueOnce("blob:second-option");
  using revokeUrl = spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  using load = spyOn(soundCandidates, "loadSoundCandidates");
  using add = spyOn(soundCandidates, "addSoundCandidates");
  using remove = spyOn(soundCandidates, "removeSoundCandidate");

  const openCandidates = async () => {
    await click(SOUND_TID.candidates(event));
    await act(async () => {
      await load.mock.results.at(-1)!.value;
    });
  };

  try {
    await act(async () =>
      root.render(
        <AudioProvider>
          <HomeWithSoundMenu />
        </AudioProvider>,
      ),
    );
    await click(HOME_TID.soundAudition);
    await openCandidates();

    const input = document.querySelector(`[data-testid="${SOUND_TID.candidateFile}"]`);
    if (!(input instanceof HTMLInputElement)) throw new Error("缺少候选音频文件选择器");
    expect(input.multiple).toBe(true);
    const files = [
      new File(["sample 1"], "硬币一.ogg", { type: "audio/ogg" }),
      new File(["sample 2"], "硬币二.mp3", { type: "audio/mpeg" }),
    ];
    Object.defineProperty(input, "files", { value: files });
    await act(async () => {
      input.dispatchEvent(new Event("change", { bubbles: true }));
      await add.mock.results.at(-1)!.value;
    });
    await click(SOUND_TID.candidatesClose);
    await openCandidates();
    const first = SOUND_TID.candidatePlay("file-1");
    const second = SOUND_TID.candidatePlay("file-2");
    expect(button(first).textContent).toBe(files[0].name);
    expect(button(second).textContent).toBe(files[1].name);
    await click(first);
    await click(second);
    expect(sources).toEqual(["blob:first-option", "blob:second-option"]);
    // 撒币成品改为预混后，已存的手机录音仍按原试听音量播放。
    expect(volumes).toEqual([0.26, 0.26]);
    expect(createUrl.mock.calls.map(([file]) => (file as Blob).type)).toEqual([
      "audio/ogg",
      "audio/mpeg",
    ]);
    expect(revokeUrl).toHaveBeenCalledWith("blob:first-option");

    await act(async () => {
      button(SOUND_TID.removeCandidate("file-2")).click();
      await remove.mock.results.at(-1)!.value;
    });
    expect(document.querySelector(`[data-testid="${second}"]`)).toBeNull();
    expect(revokeUrl).toHaveBeenCalledWith("blob:second-option");
    await click(SOUND_TID.candidatesClose);
    await click(SOUND_TID.close);
    getAudio().play(event);
    expect(sources.at(-1)).toBe(soundClipUrl(SOUND_CLIPS[event]));
    expect(createUrl).toHaveBeenCalledTimes(2);
  } finally {
    await unmount();
  }
});

it("首页和单机准备页连续播放同一首配乐，打开音效试听时暂停", async () => {
  const { App } = await import("@app/App");
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  Object.defineProperty(navigator, "webdriver", { value: true, configurable: true });
  useGameStore.getState().reset();
  localStorage.setItem("dafung.mapId", "guanzhong");
  const originalFetch = globalThis.fetch;
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0]) => {
      if (input === "/maps/index.json") return Response.json(maps);
      if (input === "/maps/guanzhong.json") return Response.json(guanzhongData);
      throw new Error(`未布置的请求 ${String(input)}`);
    },
    { preconnect: originalFetch.preconnect },
  );

  try {
    await act(async () => root.render(<App />));
    const player = host.querySelector("audio");
    if (player === null) throw new Error("首页缺少背景音乐播放器");
    expect(player.getAttribute("src")).toBe(BACKGROUND_MUSIC_TRACKS.home);
    expect(player.loop).toBe(true);
    expect(player.paused).toBe(false);

    player.currentTime = 17;
    using pause = spyOn(player, "pause");
    using play = spyOn(player, "play");

    await click(HOME_TID.solo);
    expect(host.querySelector(`[data-testid="${TID.screen}"]`)).not.toBeNull();
    expect(host.querySelector("audio") === player, "单机准备页沿用首页播放器").toBe(true);
    await click(TID.backTop);
    expect(host.querySelector(`[data-testid="${HOME_TID.screen}"]`)).not.toBeNull();
    expect(host.querySelector("audio") === player, "返回首页沿用同一个播放器").toBe(true);
    expect(player.currentTime).toBe(17);
    expect(pause).not.toHaveBeenCalled();
    expect(play).not.toHaveBeenCalled();

    await click(HOME_TID.soundAudition);
    expect(player.paused).toBe(true);
    await click(SOUND_TID.close);
    expect(player.paused).toBe(false);
    expect(player.currentTime).toBe(17);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    useGameStore.getState().reset();
    localStorage.removeItem("dafung.mapId");
    localStorage.removeItem("dafung.matchMusic");
    globalThis.fetch = originalFetch;
    Reflect.deleteProperty(navigator, "webdriver");
  }
});
