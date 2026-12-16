import { afterAll, beforeAll, expect, it, spyOn } from "bun:test";
import { AudioProvider } from "@app/fx/AudioProvider";
import { BackgroundMusic } from "@app/fx/BackgroundMusic";
import { SOUND_CLIPS, soundClipUrl } from "@app/fx/sound-clips";
import { setSnapPin } from "@app/fx/catchup";
import { resetFxOrchestration } from "@app/fx/orchestrator";
import { waitForGameArchive } from "@app/gameLogArchive";
import { createWorkerClock } from "@app/net/worker-clock";
import { TESTIDS } from "@app/screens/game/testids";
import { useGameStore } from "@app/store/gameStore";
import { useNetStore } from "@app/store/netStore";
import { loadMap } from "@dafung/core/engine/board-loader";
import { IDBFactory } from "fake-indexeddb";
import { act } from "react";
import { createRoot } from "react-dom/client";
import pkg from "../../package.json";
import rawMap from "../../packages/core/maps/guanzhong.json";
import { installControlledClock } from "./controlled-clock";
import { ensureHappyDom, releaseHappyDom } from "./happy-dom-register";

let roomClock: ReturnType<typeof createWorkerClock>;
let originalIndexedDb: PropertyDescriptor | undefined;

beforeAll(() => {
  roomClock = createWorkerClock();
  roomClock.pause();
  ensureHappyDom();
  originalIndexedDb = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
  Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: new IDBFactory() });
  (globalThis as Record<string, unknown>).__APP_VERSION__ = pkg.version;
});

afterAll(async () => {
  roomClock.dispose();
  if (originalIndexedDb) Object.defineProperty(globalThis, "indexedDB", originalIndexedDb);
  else Reflect.deleteProperty(globalThis, "indexedDB");
  await releaseHappyDom();
});

function findSwitch(testid: string): HTMLElement {
  const element = document.querySelector<HTMLElement>(`[data-testid="${testid}"][role="switch"]`);
  if (element === null) throw new Error(`设置弹层缺少开关 ${testid}`);
  return element;
}

function findSwitchLabel(element: HTMLElement): HTMLLabelElement {
  const labelId = element.getAttribute("aria-labelledby");
  if (labelId === null) throw new Error(`设置弹层开关没有关联标签 ${element.dataset.testid}`);
  const label = document.getElementById(labelId);
  if (!(label instanceof HTMLLabelElement)) {
    throw new Error(`设置弹层缺少整行标签 ${labelId}`);
  }
  return label;
}

it("音效和托管整行独立切换，单机在同一个设置弹层收回操作", async () => {
  const { LocalController } = await import("@app/controllers/local");
  const { setController } = await import("@app/controllers/registry");
  const { SettingsDialog } = await import("@app/screens/game/SettingsDialog");
  const clock = installControlledClock();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  setSnapPin(true);
  try {
    const controller = new LocalController(
      loadMap(rawMap),
      {
        seats: [
          { name: "玩家1", isBot: false, guohao: "魏" },
          { name: "玩家2", isBot: true },
          { name: "玩家3", isBot: true },
        ],
        seed: 1,
        mapId: "guanzhong",
        botStepMs: 0,
      },
      roomClock,
    );
    setController(controller);
    const tileIndex = controller.seatView.capital!.options[0].tileIndex;
    controller.dispatchIntent({ type: "selectCapital", tileIndex });
    expect(controller.dispatchIntent({ type: "confirm" }).status).toBe("submitted");
    await clock.settle();
    expect(controller.interactive).toBe(true);

    const noop = () => {};
    await act(async () => {
      root.render(
        <AudioProvider>
          <SettingsDialog
            targetNetWorth={rawMap.targetNetWorth}
            onClose={noop}
            onOpenOverview={noop}
            onOpenJinnangPiles={noop}
            onOpenWarReport={noop}
            onGoHome={noop}
          />
        </AudioProvider>,
      );
    });
    const sfx = findSwitch(TESTIDS.settingsSfx);
    const autopilot = findSwitch(TESTIDS.settingsAutopilot);
    expect(sfx.getAttribute("aria-checked")).toBe("true");
    expect(autopilot.getAttribute("aria-checked")).toBe("false");

    act(() => findSwitchLabel(sfx).click());
    expect(sfx.getAttribute("aria-checked")).toBe("false");
    expect(autopilot.getAttribute("aria-checked")).toBe("false");

    act(() => findSwitchLabel(autopilot).click());
    await clock.settle();
    expect(controller.autoPilotOn).toBe(true);
    expect(autopilot.getAttribute("aria-checked")).toBe("true");
    expect(controller.interactive).toBe(false);
    expect(controller.seatView.autopilotInteractive).toBe(true);

    act(() => autopilot.click());
    await clock.settle();
    expect(controller.autoPilotOn).toBe(false);
    expect(autopilot.getAttribute("aria-checked")).toBe("false");
    expect(controller.interactive).toBe(true);
    expect(sfx.getAttribute("aria-checked")).toBe("false");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    const gameId = useGameStore.getState().snapshot?.gameId;
    setController(null);
    useGameStore.getState().reset();
    useNetStore.getState().reset();
    resetFxOrchestration();
    setSnapPin(false);
    clock.restore();
    if (gameId !== undefined) await waitForGameArchive(gameId);
  }
});

it("设置独立控制局内音乐，音量和开关随重开应用保留", async () => {
  const { SettingsDialog } = await import("@app/screens/game/SettingsDialog");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const visibility = Object.getOwnPropertyDescriptor(document, "visibilityState");
  const preferenceKey = "dafung.matchMusic";
  const previousPreference = localStorage.getItem(preferenceKey);
  const track = soundClipUrl(SOUND_CLIPS.diceLand);
  const noop = () => {};

  const render = (active: boolean, providerKey = "match") => {
    act(() =>
      root.render(
        <AudioProvider key={providerKey} musicTracks={{ home: null, room: null, match: track }}>
          <BackgroundMusic scene="match" active={active} />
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
  };
  const media = () => {
    const audio = host.querySelector("audio");
    if (audio === null) throw new Error("已配置的背景音乐缺少播放器");
    return audio;
  };
  const setVisibility = (value: DocumentVisibilityState) => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value });
    document.dispatchEvent(new Event("visibilitychange"));
  };

  try {
    localStorage.removeItem(preferenceKey);
    setVisibility("visible");
    render(false);
    const audio = media();
    expect(audio.getAttribute("src")).toBe(track);
    expect(audio.loop).toBe(true);
    expect(audio.volume).toBe(0.1);
    expect(audio.paused).toBe(true);

    render(true);
    expect(audio.paused).toBe(false);
    const slider = document.querySelector(
      `[data-testid="${TESTIDS.settingsMusicVolume}"] [data-slot="slider-control"]`,
    );
    if (slider === null) throw new Error("设置弹层缺少音乐音量滑杆");
    using _sliderBounds = spyOn(slider, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 100, 40),
    );
    act(() => {
      const touch = { bubbles: true, pointerType: "touch", clientX: 24, clientY: 20 };
      slider.dispatchEvent(new PointerEvent("pointerdown", touch));
      slider.dispatchEvent(new PointerEvent("pointerup", touch));
    });
    expect(audio.volume).toBe(0.24);

    setVisibility("hidden");
    expect(audio.paused).toBe(true);
    setVisibility("visible");
    expect(audio.paused).toBe(false);

    const musicSwitch = findSwitch(TESTIDS.settingsMusic);
    act(() => findSwitchLabel(musicSwitch).click());
    expect(musicSwitch.getAttribute("aria-checked")).toBe("false");
    expect(findSwitch(TESTIDS.settingsSfx).getAttribute("aria-checked")).toBe("true");
    expect(audio.paused).toBe(true);
    render(true, "reopened");
    expect(media().volume).toBe(0.24);
    expect(media().paused).toBe(true);
    expect(findSwitch(TESTIDS.settingsMusic).getAttribute("aria-checked")).toBe("false");

    act(() => findSwitchLabel(findSwitch(TESTIDS.settingsMusic)).click());
    expect(media().paused).toBe(false);
    render(false, "reopened");
    expect(media().paused).toBe(true);
  } finally {
    act(() => root.unmount());
    host.remove();
    if (visibility === undefined) Reflect.deleteProperty(document, "visibilityState");
    else Object.defineProperty(document, "visibilityState", visibility);
    if (previousPreference === null) localStorage.removeItem(preferenceKey);
    else localStorage.setItem(preferenceKey, previousPreference);
  }
});
