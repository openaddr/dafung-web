import { afterAll, beforeAll, expect, it, spyOn } from "bun:test";
import { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { AudioProvider } from "@app/fx/AudioProvider";
import { getAudio } from "@app/fx/audio";
import { readBackgroundMusicPreference } from "@app/fx/background-music-preference";
import { BACKGROUND_MUSIC_TRACKS } from "@app/fx/background-music-tracks";
import { TESTIDS } from "@app/screens/game/testids";
import rawMap from "../../packages/core/maps/guanzhong.json";
import { ensureHappyDom, releaseHappyDom } from "./happy-dom-register";

beforeAll(ensureHappyDom);
afterAll(releaseHappyDom);

const sfxKey = "dafung.matchSfxMuted";
const musicKey = "dafung.matchMusic";

function setting(id: string) {
  return document.querySelector<HTMLElement>(`[data-testid="${id}"][role="switch"]`)!;
}

function toggle(id: string) {
  act(() => document.getElementById(setting(id).getAttribute("aria-labelledby")!)!.click());
}

// 跟开窗和重连提示一样，在子组件挂载的首个 effect 就请求播放。
function FirstRoll() {
  useEffect(() => getAudio().play("diceLand"), []);
  return null;
}

it("重开应用独立恢复音效与音乐，首个掷骰遵循本机开关，重新开启不补旧声", async () => {
  const { SettingsDialog } = await import("@app/screens/game/SettingsDialog");
  using play = spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const noop = () => {};
  const open = () =>
    act(() =>
      root.render(
        <AudioProvider musicTracks={BACKGROUND_MUSIC_TRACKS}>
          <FirstRoll />
          <SettingsDialog
            targetNetWorth={rawMap.targetNetWorth}
            onClose={noop}
            onOpenOverview={noop}
            onOpenJinnangPiles={noop}
            onOpenWarReport={noop}
            onGoHome={noop}
          />
        </AudioProvider>,
      ),
    );
  const switches = () => [
    setting(TESTIDS.settingsSfx).getAttribute("aria-checked"),
    setting(TESTIDS.settingsMusic).getAttribute("aria-checked"),
  ];
  const reopen = () => {
    act(() => root.render(null));
    play.mockClear();
    open();
    return { switches: switches(), plays: play.mock.calls.length };
  };
  try {
    localStorage.setItem(musicKey, JSON.stringify({ enabled: true, volume: 63 }));
    open();
    expect(switches()).toEqual(["true", "true"]);
    expect(play).toHaveBeenCalledTimes(1);
    play.mockClear();
    using pause = spyOn(HTMLMediaElement.prototype, "pause");
    toggle(TESTIDS.settingsSfx);
    expect(pause).toHaveBeenCalled();
    toggle(TESTIDS.settingsMusic);
    getAudio().play("diceLand");
    expect(play).not.toHaveBeenCalled();
    expect(switches()).toEqual(["false", "false"]);

    expect(reopen()).toEqual({ switches: ["false", "false"], plays: 0 });
    toggle(TESTIDS.settingsMusic);
    expect(reopen()).toEqual({ switches: ["false", "true"], plays: 0 });
    expect(readBackgroundMusicPreference()).toEqual({ enabled: true, volume: 63 });

    const audio = getAudio();
    audio.play("reactionOpen");
    audio.play("reconnectFailure");
    const stamp = audio.defer("stamp");
    const coins = audio.defer("coinsBox");
    toggle(TESTIDS.settingsSfx);
    stamp();
    coins();
    expect(play).not.toHaveBeenCalled();
    audio.play("diceLand");
    expect(play).toHaveBeenCalledTimes(1);
    expect(reopen()).toEqual({ switches: ["true", "true"], plays: 1 });
    toggle(TESTIDS.settingsMusic);
    expect(reopen()).toEqual({ switches: ["true", "false"], plays: 1 });
  } finally {
    act(() => root.unmount());
    host.remove();
    localStorage.removeItem(sfxKey);
    localStorage.removeItem(musicKey);
  }
});

it("没有背景音乐时也会报告损坏的音效选择", () => {
  const root = createRoot(document.createElement("div"));
  localStorage.setItem(sfxKey, "0");
  try {
    expect(() => act(() => root.render(<AudioProvider>{null}</AudioProvider>))).toThrow(
      "音效开关设置无效",
    );
  } finally {
    act(() => root.unmount());
    localStorage.removeItem(sfxKey);
  }
});
