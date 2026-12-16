import { spyOn } from "bun:test";
import { act } from "react";
import * as tauriApp from "@tauri-apps/api/app";
import * as tauriCore from "@tauri-apps/api/core";

/** 从 Tauri 的实际返回事件进入，只投递给仍在监听的页面。 */
export function androidBack() {
  const userAgent = Object.getOwnPropertyDescriptor(navigator, "userAgent");
  Object.defineProperty(navigator, "userAgent", { configurable: true, value: "Android" });
  const native = spyOn(tauriCore, "isTauri").mockReturnValue(true);
  type Listener = Parameters<typeof tauriApp.onBackButtonPress>[0];
  const active = new Set<Listener>();
  const register = spyOn(tauriApp, "onBackButtonPress").mockImplementation(async (listener) => {
    active.add(listener);
    return {
      async unregister() {
        active.delete(listener);
      },
    } as tauriCore.PluginListener;
  });
  return {
    get intercepted() {
      return active.size > 0;
    },
    press() {
      if (active.size === 0) throw new Error("返回未被应用接管，会透传到系统");
      const recipients = Array.from(active);
      act(() => {
        for (const listener of recipients) listener({ canGoBack: false });
      });
    },
    [Symbol.dispose]() {
      register.mockRestore();
      native.mockRestore();
      if (userAgent === undefined) Reflect.deleteProperty(navigator, "userAgent");
      else Object.defineProperty(navigator, "userAgent", userAgent);
    },
  };
}
