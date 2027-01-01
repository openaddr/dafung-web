import { afterAll, beforeAll, expect, test } from "bun:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { useScreenBack } from "@app/hooks/dialog-stack";
import { installMotionPreference, readMotion } from "@app/hooks/use-media-query";
import { setMatchImmersive } from "@app/tauri-host";
import { LobbyApi, lobbyErrorText, LobbyVersionError } from "@app/net/lobby-api";
import { version as development } from "../../package.json";
import { androidBack } from "./android-back";
import { ensureHappyDom, releaseHappyDom } from "./happy-dom-register";

beforeAll(ensureHappyDom);
afterAll(releaseHappyDom);

test("鸿蒙用公服发版号联机，版本冲突时引导至 AppTest，安卓保留原提示", () => {
  using _android = androidBack();
  const mismatch = new LobbyVersionError(development, "0.0.1");
  expect(lobbyErrorText(mismatch)).toBe(mismatch.message);
  Object.defineProperty(window, "DafungHarmony", { configurable: true, value: true });
  try {
    const api = new LobbyApi(() => "https://game.example");
    const url = new URL(api.wsUrl({ roomId: "room", seatToken: "seat" }, 0, { claim: "test" }));
    expect(url.searchParams.get("version")).toBe(development);
    const hint = lobbyErrorText(mismatch);
    expect(hint).toContain(development);
    expect(hint).toContain("0.0.1");
    expect(hint).not.toContain("APK");
    expect(hint).toContain("AppTest");
  } finally {
    Reflect.deleteProperty(window, "DafungHarmony");
  }
});

test("鸿蒙诊断保留真实宿主，减动读 ArkWeb 媒体查询", () => {
  using _motion = { [Symbol.dispose]: installMotionPreference("harmony") };
  const media = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  expect(readMotion()).toEqual({ host: "harmony", animator: null, media, reduced: media });
});

test("鸿蒙从首页到离局都由原生窗口管理全屏，只有安卓跟随对局切换系统栏", () => {
  using _android = androidBack();
  const calls: boolean[] = [];
  Object.defineProperty(window, "DafungSafeArea", {
    configurable: true,
    value: { setMatchImmersive: (active: boolean) => calls.push(active) },
  });
  try {
    setMatchImmersive(true);
    setMatchImmersive(false);
    expect(calls).toEqual([true, false]);
    calls.length = 0;
    Object.defineProperty(window, "DafungHarmony", { configurable: true, value: true });
    setMatchImmersive(false);
    setMatchImmersive(true);
    setMatchImmersive(false);
    expect(calls).toEqual([]);
  } finally {
    Reflect.deleteProperty(window, "DafungSafeArea");
    Reflect.deleteProperty(window, "DafungHarmony");
  }
});

test("鸿蒙收到系统返回只交给当前页面，卸载后交还宿主，不注册安卓监听", () => {
  // 即使 WebView 的 UA 包含 Android，也要以鸿蒙宿主的明确标记为准。
  using android = androidBack();
  const userAgent = Object.getOwnPropertyDescriptor(navigator, "userAgent");
  Object.defineProperty(navigator, "userAgent", { configurable: true, value: "Android" });
  Object.defineProperty(window, "DafungHarmony", { configurable: true, value: true });
  const root = createRoot(document.createElement("div"));
  let calls = 0;
  function Page() {
    useScreenBack(() => calls++);
    return null;
  }
  const press = () => window.dispatchEvent(new Event("dafung-harmony-back", { cancelable: true }));
  try {
    act(() => root.render(<Page />));
    expect(android.intercepted).toBe(false);
    expect(press()).toBe(false);
    expect(calls).toBe(1);
  } finally {
    act(() => root.unmount());
    Reflect.deleteProperty(window, "DafungHarmony");
    if (userAgent === undefined) Reflect.deleteProperty(navigator, "userAgent");
    else Object.defineProperty(navigator, "userAgent", userAgent);
  }
  expect(press()).toBe(true);
});
