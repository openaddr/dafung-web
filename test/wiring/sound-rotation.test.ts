import { afterAll, beforeAll, expect, it, spyOn } from "bun:test";
import { MediaAudioPlayer, subscribeAudioPlayback, type SoundEvent } from "@app/fx/audio";
import { soundClipsFor, soundClipUrl } from "@app/fx/sound-clips";
import { ensureHappyDom, releaseHappyDom } from "./happy-dom-register";

beforeAll(ensureHappyDom);
afterAll(releaseHappyDom);

it("首次发声前预热每条骰签，损坏时报告具体文件并释放媒体", () => {
  using preload = spyOn(HTMLMediaElement.prototype, "src", "set");
  using warn = spyOn(console, "warn").mockImplementation(() => {});
  const player = new MediaAudioPlayer();
  try {
    const media = preload.mock.contexts as HTMLMediaElement[];
    for (const url of soundClipsFor("diceLand").map(soundClipUrl)) {
      const audio = media.find((item) => item.getAttribute("src") === url)!;
      audio.dispatchEvent(new Event("error"));
      expect(warn.mock.calls.at(-1)?.[0]).toBe(`[audio] 预热失败 ${url}`);
      expect(audio.hasAttribute("src")).toBe(false);
    }
  } finally {
    player.dispose();
  }
});

it("连续落签排除上一条，静音、撤回与原速试听不占用局内轮换或上报开播", async () => {
  const starts: SoundEvent[] = [];
  const unsubscribe = subscribeAudioPlayback((event) => {
    if (event.kind === "start") starts.push(event.sound);
  });
  const played: HTMLMediaElement[] = [];
  const sources: (string | null)[] = [];
  using _play = spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (
    this: HTMLMediaElement,
  ) {
    played.push(this);
    sources.push(this.getAttribute("src"));
    return Promise.resolve();
  });
  const player = new MediaAudioPlayer();
  using random = spyOn(Math, "random").mockReturnValue(0);
  try {
    player.play("diceLand");
    player.play("diceLand");
    await Promise.resolve();
    expect(played[0]).not.toBe(played[1]);
    const stale = player.defer("diceLand");
    player.setMuted(true);
    player.play("diceLand");
    player.setMuted(false);
    stale();
    expect(played.every((audio) => !audio.hasAttribute("src"))).toBe(true);
    player.audition("diceLand", () => {});
    player.play("diceLand");
    random.mockReturnValue(0.999);
    player.play("diceLand");
    player.play("diceLand");
    await Promise.resolve();
    const [first, second, preview, next, third, last] = sources;
    expect(new Set([first, second, third]).size).toBe(3);
    expect([preview, next, last]).toEqual([first, first, second]);
    expect(played.every((audio) => audio.playbackRate === 1)).toBe(true);
    expect(starts).toEqual(Array(5).fill("diceLand"));
  } finally {
    unsubscribe();
    player.dispose();
  }
  expect(played.every((audio) => !audio.hasAttribute("src"))).toBe(true);
});
