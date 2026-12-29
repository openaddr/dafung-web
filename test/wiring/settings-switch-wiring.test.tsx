import { afterAll, aroundEach, beforeAll, expect, it, spyOn } from "bun:test";
import { AudioProvider } from "@app/fx/AudioProvider";
import { BackgroundMusic } from "@app/fx/BackgroundMusic";
import { getAudio } from "@app/fx/audio";
import { BACKGROUND_MUSIC_TRACKS } from "@app/fx/background-music-tracks";
import { setSnapPin } from "@app/fx/catchup";
import { useFxStore } from "@app/fx/fxStore";
import { resetFxOrchestration } from "@app/fx/orchestrator";
import { createWorkerClock } from "@app/net/worker-clock";
import { TESTIDS } from "@app/screens/game/testids";
import { useGameStore } from "@app/store/gameStore";
import { useNetStore } from "@app/store/netStore";
import { loadMap } from "@dafung/core/engine/board-loader";
import { act } from "react";
import { createRoot } from "react-dom/client";
import rawMap from "../../packages/core/maps/guanzhong.json";
import { androidBack } from "./android-back";
import { installControlledClock } from "./controlled-clock";
import { ensureHappyDom, releaseHappyDom } from "./happy-dom-register";
import { withIndexedDb } from "../infra/indexed-db";

aroundEach(withIndexedDb);

let roomClock: ReturnType<typeof createWorkerClock>;

beforeAll(() => {
  roomClock = createWorkerClock();
  roomClock.pause();
  ensureHappyDom();
});

afterAll(async () => {
  roomClock.dispose();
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

function point(target: Element, type: string, clientX = 0, clientY = 0) {
  act(() => {
    target.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        pointerType: "touch",
        pointerId: 1,
        isPrimary: true,
        clientX,
        clientY,
        detail: type === "click" ? 1 : 0,
      }),
    );
  });
}

it("对局菜单、玩家详情和战报首触可用，托管交接、暂收和关闭各生效一次", async () => {
  const { LocalController } = await import("@app/controllers/local");
  const { setController } = await import("@app/controllers/registry");
  const { GameScreen } = await import("@app/screens/game/GameScreen");
  using back = androidBack();
  const clock = installControlledClock();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const mutedKey = "dafung.matchSfxMuted";
  const previousMuted = localStorage.getItem(mutedKey);
  setSnapPin(true);
  try {
    localStorage.removeItem(mutedKey);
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

    await act(async () => {
      root.render(
        <AudioProvider>
          <GameScreen />
        </AudioProvider>,
      );
    });
    const find = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
    const menu = find(TESTIDS.settingsButton)!;
    using hit = spyOn(document, "elementFromPoint").mockReturnValue(menu);
    const tap = (target: Element) => {
      hit.mockReturnValue(target);
      point(target, "pointerdown");
      point(target, "pointerup");
    };
    point(menu, "pointerdown");
    await clock.advance(831, { stalled: true });
    point(menu, "pointerup");
    await clock.settle();
    const settings = find(TESTIDS.settingsDialog);
    expect(settings).not.toBeNull();
    const sfx = findSwitch(TESTIDS.settingsSfx);
    const autopilot = findSwitch(TESTIDS.settingsAutopilot);
    expect(sfx.getAttribute("aria-checked")).toBe("true");
    expect(autopilot.getAttribute("aria-checked")).toBe("false");

    act(() => findSwitchLabel(sfx).click());
    expect(sfx.getAttribute("aria-checked")).toBe("false");
    expect(autopilot.getAttribute("aria-checked")).toBe("false");

    const label = findSwitchLabel(autopilot);
    hit.mockReturnValue(label);
    point(label, "pointerdown");
    point(label, "pointercancel");
    point(label, "pointerup");
    await clock.settle();
    expect(controller.autoPilotOn).toBe(false);
    point(label, "pointerdown");
    act(() => controller.sync());
    point(label, "pointerup");
    await clock.settle();
    expect(controller.autoPilotOn).toBe(true);
    expect(autopilot.getAttribute("aria-checked")).toBe("true");
    expect(controller.interactive).toBe(false);
    expect(controller.seatView.autopilotInteractive).toBe(true);

    point(label, "click");
    await clock.settle();
    expect(controller.autoPilotOn).toBe(true);
    hit.mockReturnValue(autopilot);
    // 按住托管时密探盖住设置，系统返回只关密探，旧触点不能在设置重现时生效。
    point(autopilot, "pointerdown");
    act(() =>
      useFxStore.getState().revealPeek({
        kind: "peekRevealed",
        viewerSeat: 0,
        guohao: controller.seatView.snapshot.players[1].guohao,
        colorIndex: controller.seatView.snapshot.players[1].colorIndex,
        cardId: "军情密探",
        hand: [],
      }),
    );
    await clock.settle();
    expect(find(TESTIDS.peekModal)).not.toBeNull();
    back.press();
    await clock.settle();
    expect(find(TESTIDS.peekModal) === null).toBe(true);
    expect(find(TESTIDS.settingsDialog) === settings).toBe(true);
    point(autopilot, "pointerup");
    await clock.settle();
    expect(controller.autoPilotOn).toBe(true);
    point(autopilot, "pointerdown");
    point(autopilot, "pointerup");
    await clock.settle();
    point(autopilot, "click");
    await clock.settle();
    expect(controller.autoPilotOn).toBe(false);
    expect(autopilot.getAttribute("aria-checked")).toBe("false");
    expect(controller.interactive).toBe(true);
    expect(sfx.getAttribute("aria-checked")).toBe("false");
    const transfers = controller.seatView.snapshot.log
      .filter((line) => line.detail.includes('"type":"autopilot"'))
      .map((line) => JSON.parse(line.detail));
    expect(transfers).toMatchObject([
      { seat: 0, by: "self", on: true },
      { seat: 0, by: "self", on: false },
    ]);

    const details = find(TESTIDS.settingsOverview)!;
    tap(details);
    await clock.settle();
    const overview = find(TESTIDS.warlordsOverview)!;
    const seat = overview.querySelector<HTMLButtonElement>('[aria-label="查看魏的详情"]')!;
    tap(seat);
    expect(find(TESTIDS.seatSkills)).not.toBeNull();
    const city = find(TESTIDS.warlordTab("city"))!;
    hit.mockReturnValue(city);
    point(city, "pointerdown", 169, 73);
    await clock.advance(1425, { stalled: true });
    point(city, "pointerup", 169, 73);
    expect(find(TESTIDS.cityLedger)).not.toBeNull();
    back.press();
    expect(find(TESTIDS.cityLedger)).toBeNull();
    back.press();
    await clock.settle();
    point(details, "click");
    expect(find(TESTIDS.warlordsOverview)).toBeNull();

    const report = find(TESTIDS.settingsWarReport)!;
    tap(report);
    await clock.settle();
    expect(find(TESTIDS.logDrawer)).not.toBeNull();
    back.press();
    await clock.settle();

    const minimize = find(TESTIDS.modalMinimize)!;
    tap(minimize);
    await clock.settle();
    const restore = find(TESTIDS.modalRestore)!;
    expect(document.activeElement === restore).toBe(true);
    tap(restore);
    await clock.settle();
    expect(settings!.closest("[hidden]") === null).toBe(true);
    expect(document.activeElement === minimize).toBe(true);
    const close = settings!.querySelector('[aria-label="关闭"]')!;
    tap(close);
    await clock.settle();
    expect(find(TESTIDS.settingsDialog) === null).toBe(true);
    expect(document.activeElement === menu).toBe(true);
  } finally {
    localStorage.removeItem("dafung.warlordCategory");
    await act(async () => root.unmount());
    if (previousMuted === null) localStorage.removeItem(mutedKey);
    else localStorage.setItem(mutedKey, previousMuted);
    container.remove();
    setController(null);
    useGameStore.getState().reset();
    useNetStore.getState().reset();
    resetFxOrchestration();
    setSnapPin(false);
    clock.restore();
  }
});

it("起兵时滑动音量不误开玩家详情，短号收声与重开应用都保留新设定", async () => {
  const { SettingsDialog } = await import("@app/screens/game/SettingsDialog");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const visibility = Object.getOwnPropertyDescriptor(document, "visibilityState");
  const preferenceKey = "dafung.matchMusic";
  const previousPreference = localStorage.getItem(preferenceKey);
  const clock = installControlledClock({ monotonic: true });
  const noop = () => {};
  let inspections = 0;

  const render = (active: boolean, providerKey = "match") => {
    act(() =>
      root.render(
        <AudioProvider key={providerKey} musicTracks={BACKGROUND_MUSIC_TRACKS}>
          <BackgroundMusic scene="match" active={active} />
          <SettingsDialog
            targetNetWorth={rawMap.targetNetWorth}
            onClose={noop}
            onOpenOverview={() => inspections++}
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
  const sliderValue = () =>
    document.querySelector<HTMLInputElement>(
      `[data-testid="${TESTIDS.settingsMusicVolume}"] input[type="range"]`,
    )!.valueAsNumber;
  const setVisibility = (value: DocumentVisibilityState) => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value });
    document.dispatchEvent(new Event("visibilitychange"));
  };

  try {
    localStorage.removeItem(preferenceKey);
    setVisibility("visible");
    render(false);
    const audio = media();
    expect(audio.getAttribute("src")).toBe(BACKGROUND_MUSIC_TRACKS.match);
    expect(audio.loop).toBe(true);
    expect(sliderValue()).toBe(10);
    expect(audio.paused).toBe(true);

    render(true);
    expect(audio.paused).toBe(false);
    const slider = document.querySelector(
      `[data-testid="${TESTIDS.settingsMusicVolume}"] [data-slot="slider-control"]`,
    );
    if (slider === null) throw new Error("设置弹层缺少音乐音量滑杆");
    using _sliderBounds = spyOn(slider, "getBoundingClientRect").mockReturnValue(
      new DOMRect(271, 261, 240, 40),
    );
    const overview = document.querySelector<HTMLElement>(
      `[data-testid="${TESTIDS.settingsOverview}"]`,
    )!;
    point(slider, "pointerdown", 511, 281);
    point(slider, "pointerup", 511, 281);
    expect(audio.paused).toBe(false);
    expect(audio.volume).toBeCloseTo(0.31623, 5);

    getAudio().play("gameStart");
    await clock.settle();
    await clock.advance(64);
    point(slider, "pointerdown", 271, 281);
    point(slider, "pointerup", 271, 281);
    expect(audio.volume).toBe(0);
    expect(audio.paused).toBe(true);
    // WebView 只把首尾交给滑杆，再向松手落点补发一次 click。
    point(slider, "pointerdown", 451, 292);
    point(slider, "pointerup", 451, 114);
    point(overview, "click", 451, 114);
    expect(sliderValue()).toBe(75);
    expect(audio.paused).toBe(false);
    expect(audio.volume).toBeCloseTo(0.15157, 5);
    expect(inspections).toBe(0);
    getAudio().stop("presentation");
    await clock.advance(300);
    const restoredVolume = audio.volume;
    expect(restoredVolume).toBeCloseTo(0.26954, 5);

    using hit = spyOn(document, "elementFromPoint").mockReturnValue(slider);
    point(overview, "pointerdown", 395, 128);
    point(overview, "pointerup", 395, 292);
    expect(inspections).toBe(0);
    hit.mockReturnValue(overview);
    point(overview, "pointerdown", 395, 128);
    point(overview, "pointerup", 395, 128);
    expect(inspections).toBe(1);
    point(overview, "click", 395, 128);
    expect(inspections).toBe(1);
    act(() => overview.click());
    expect(inspections).toBe(2);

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
    expect(sliderValue()).toBe(75);
    expect(media().volume).toBe(restoredVolume);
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
    clock.restore();
  }
});
