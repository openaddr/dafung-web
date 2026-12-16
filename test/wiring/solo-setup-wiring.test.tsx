import { afterAll, afterEach, beforeAll, beforeEach, expect, it, mock, spyOn } from "bun:test";
import * as tauriApp from "@tauri-apps/api/app";
import * as tauriCore from "@tauri-apps/api/core";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { MapData } from "@dafung/core/engine/board-loader";
import type { MapSource } from "@dafung/core/engine/map-source";
import type { SetupConfig } from "@app/screens/setup/SoloSetupScreen";
import { HOME_TID } from "@app/screens/home/testids";
import { setController } from "@app/controllers/registry";
import { TID } from "@app/screens/setup/testids";
import { useGameStore } from "@app/store/gameStore";
import { version } from "../../package.json";
import guanzhong from "../../packages/core/maps/guanzhong.json";
import maps from "../../packages/core/maps/index.json";
import zhongyuan from "../../packages/core/maps/zhongyuan.json";
import { ensureHappyDom, releaseHappyDom } from "./happy-dom-register";

let setup: typeof import("@app/screens/setup/SoloSetupScreen");
let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

const mapSource: MapSource = {
  listMaps: async () => maps,
  loadMapData: async () => {
    throw new Error("仅准备对局，无需加载棋盘");
  },
};

beforeAll(async () => {
  ensureHappyDom();
  setup = await import("@app/screens/setup/SoloSetupScreen");
});

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  localStorage.removeItem(setup.GUOHAO_PREF_KEY);
});

afterAll(async () => {
  await releaseHappyDom();
});

function find(tid: string): HTMLElement | null {
  return document.querySelector(`[data-testid="${tid}"]`);
}

async function click(tid: string): Promise<void> {
  const target = find(tid);
  if (target === null) throw new Error(`缺少单机准备页入口 ${tid}`);
  await act(async () => target.click());
}

function guohaoInput(): HTMLInputElement {
  const input = find(TID.seatGuohaoInput(0));
  if (!(input instanceof HTMLInputElement)) throw new Error("缺少国号输入框");
  return input;
}

async function typeGuohao(value: string): Promise<void> {
  await act(async () => {
    const input = guohaoInput();
    input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it("冷启动首帧能进入单机，清单到达才开放起兵并保留刚输入的国号", async () => {
  (globalThis as Record<string, unknown>).__APP_VERSION__ = version;
  const { App } = await import("@app/App");
  const fetchHost: Pick<Window, "fetch"> = globalThis;
  using _maps = spyOn(fetchHost, "fetch").mockImplementation(async (url) => {
    if (url === "/maps/index.json") return Response.json(maps);
    if (url === "/maps/guanzhong.json") return Response.json(guanzhong);
    throw new Error(`未布置的请求 ${url}`);
  });
  Object.defineProperty(navigator, "webdriver", { value: true, configurable: true });
  localStorage.removeItem("dafung.mapId");
  useGameStore.getState().reset();
  try {
    act(() => root.render(<App />));
    act(() => find(HOME_TID.online)!.click());
    act(() => find(HOME_TID.solo)!.click());
    expect(find(TID.startGame)?.hasAttribute("disabled")).toBe(true);
    await typeGuohao("燕");
    expect(useGameStore.getState().screen).toBe("solo-setup");
    expect(guohaoInput().value).toBe("燕");
    expect(find(TID.currentMapName)?.textContent).toBe(maps[0].name);
    expect(find(TID.startGame)?.hasAttribute("disabled")).toBe(false);
  } finally {
    await act(async () => root.render(null));
    setController(null);
    useGameStore.getState().reset();
    Reflect.deleteProperty(navigator, "webdriver");
  }
});

it("快速切图只显示最后选中的预览，取消仍保留原地图", async () => {
  const firstMap = Promise.withResolvers<MapData>();
  const onMapChange = mock((_mapId: string) => {});
  await act(async () =>
    root.render(
      <setup.SoloSetupScreen
        mapId="guanzhong"
        mapSource={{
          listMaps: mapSource.listMaps,
          loadMapData: async (id) => {
            if (id === "guanzhong") return firstMap.promise;
            if (id === "zhongyuan") return zhongyuan as MapData;
            throw new Error(`缺少地图测试数据 ${id}`);
          },
        }}
        onStart={async () => true}
        onBack={() => {}}
        onMapChange={onMapChange}
      />,
    ),
  );

  await click(TID.selectMap);
  await click(TID.mapItem("zhongyuan"));
  const selectedCities = find(TID.mapPreview)?.textContent;
  expect(selectedCities).toBeTruthy();
  await act(async () => firstMap.resolve(guanzhong as MapData));
  expect(find(TID.mapPreview)?.textContent).toBe(selectedCities);
  expect(find(TID.mapItem("zhongyuan"))?.getAttribute("aria-pressed")).toBe("true");
  await click(TID.mapCancel);
  expect(onMapChange).not.toHaveBeenCalled();
});

it("起兵默认六席，字盘回填国号并在起兵成功后记为预设", async () => {
  const { SoloSetupScreen, GUOHAO_PREF_KEY } = setup;
  const onStart = mock(async (_config: SetupConfig) => true).mockResolvedValueOnce(false);
  const render = () => (
    <SoloSetupScreen mapId="guanzhong" mapSource={mapSource} onStart={onStart} onBack={() => {}} />
  );
  localStorage.setItem(GUOHAO_PREF_KEY, "楚");
  await act(async () => root.render(render()));
  expect(find(TID.guohaoPool) === null, "字盘默认收起").toBe(true);

  await typeGuohao("x");
  expect(find(TID.guohaoError) !== null).toBe(true);
  expect(find(TID.startGame)?.hasAttribute("disabled")).toBe(true);
  await typeGuohao("燕");
  await click(TID.guohaoTrigger);
  expect(find(TID.guohaoChar("燕"))?.getAttribute("aria-pressed")).toBe("true");
  await click(TID.guohaoClose);
  expect(find(TID.guohaoPool) === null).toBe(true);
  expect(guohaoInput().value).toBe("燕");
  await click(TID.guohaoTrigger);
  await click(TID.guohaoChar("燕"));

  await click(TID.guohaoTrigger);
  await click(TID.guohaoChar("巴"));
  expect(find(TID.guohaoPool) === null).toBe(true);
  expect(guohaoInput().value).toBe("巴");
  expect(find(TID.seatRow(0))?.textContent).toContain("巴");

  expect(find(`${TID.target}-15000`)?.getAttribute("aria-pressed")).toBe("true");
  await click(`${TID.target}-20000`);
  await click(`${TID.target}-20000`);
  await act(async () => {
    const start = find(TID.startGame)!;
    start.click();
    start.click();
  });
  expect(onStart).toHaveBeenCalledTimes(1);
  expect(onStart).toHaveBeenCalledWith({
    seats: [
      { name: "玩家1", isBot: false, guohao: "巴" },
      { name: "玩家2", isBot: true },
      { name: "玩家3", isBot: true },
      { name: "玩家4", isBot: true },
      { name: "玩家5", isBot: true },
      { name: "玩家6", isBot: true },
    ],
    targetNetWorth: 20000,
    mapId: "guanzhong",
  });
  expect(localStorage.getItem(GUOHAO_PREF_KEY)).toBe("楚");
  expect(find(TID.startGame)?.hasAttribute("disabled")).toBe(false);

  await click(`${TID.seatCount}-minus`);
  await click(`${TID.target}-10000`);
  await click(TID.startGame);
  expect(onStart).toHaveBeenCalledTimes(2);
  expect(onStart.mock.calls[1][0].seats).toHaveLength(5);
  expect(onStart.mock.calls[1][0].targetNetWorth).toBe(10000);

  await act(async () => root.render(null));
  await act(async () => root.render(render()));
  expect(guohaoInput().value).toBe("巴");
});

it("安卓返回先收字盘并保留国号，再回首页，离屏后清理已注册和在途监听", async () => {
  const { SoloSetupScreen } = setup;
  const onBack = mock(() => {});
  const isTauri = spyOn(tauriCore, "isTauri").mockReturnValue(true);
  Object.defineProperty(navigator, "userAgent", {
    configurable: true,
    value: "Mozilla/5.0 (Linux; Android 15)",
  });
  const listener = new tauriCore.PluginListener("app", "back-button", 0);
  const unregister = spyOn(listener, "unregister").mockResolvedValue(undefined);
  const lateListener = new tauriCore.PluginListener("app", "back-button", 1);
  const unregisterLate = spyOn(lateListener, "unregister").mockResolvedValue(undefined);
  const late = Promise.withResolvers<tauriCore.PluginListener>();
  const register = spyOn(tauriApp, "onBackButtonPress")
    .mockResolvedValueOnce(listener)
    .mockReturnValueOnce(late.promise);

  try {
    const show = () =>
      act(async () =>
        root.render(
          <SoloSetupScreen
            mapId="guanzhong"
            mapSource={mapSource}
            onStart={async () => true}
            onBack={onBack}
          />,
        ),
      );
    await show();
    await typeGuohao("燕");
    guohaoInput().focus();
    await click(TID.guohaoTrigger);
    expect(register).toHaveBeenCalledTimes(1);
    expect(document.activeElement).not.toBe(guohaoInput());

    const pressBack = register.mock.calls[0][0];
    await act(async () => pressBack({ canGoBack: false }));
    expect(find(TID.guohaoPool)).toBeNull();
    expect(document.activeElement).toBe(find(TID.guohaoTrigger));
    expect(guohaoInput().value).toBe("燕");
    expect(onBack).not.toHaveBeenCalled();
    await act(async () => pressBack({ canGoBack: false }));
    expect(onBack).toHaveBeenCalledTimes(1);
    await act(async () => root.render(null));
    expect(unregister).toHaveBeenCalledTimes(1);

    await show();
    await click(TID.guohaoTrigger);
    expect(register).toHaveBeenCalledTimes(2);
    await act(async () => pressBack({ canGoBack: false }));
    expect(find(TID.guohaoPool)).not.toBeNull();
    await act(async () => root.render(null));
    await act(async () => late.resolve(lateListener));
    expect(unregisterLate).toHaveBeenCalledTimes(1);
  } finally {
    Reflect.deleteProperty(navigator, "userAgent");
    register.mockRestore();
    isTauri.mockRestore();
  }
});
