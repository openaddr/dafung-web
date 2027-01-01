import { isTauri, type PluginListener } from "@tauri-apps/api/core";
import { onBackButtonPress } from "@tauri-apps/api/app";

declare global {
  interface Window {
    readonly DafungHarmony?: true;
  }
}

/** 鸿蒙壳在文档脚本之前注入标记。ArkWeb 的 UA 可能含有 Android。 */
export function tauriHost() {
  if (!isTauri()) return "web";
  return window.DafungHarmony === true ? "harmony" : "android";
}

export function supportsApkUpdates() {
  return tauriHost() === "android";
}

export function supportsDiagnosticSave() {
  return tauriHost() !== "harmony";
}

export function setMatchImmersive(active: boolean) {
  if (tauriHost() === "android") window.DafungSafeArea.setMatchImmersive(active);
}

export function listenForBack(back: () => void, reportError: (error: unknown) => void) {
  const host = tauriHost();
  if (host === "harmony") {
    const onBack = (event: Event) => {
      event.preventDefault();
      back();
    };
    window.addEventListener("dafung-harmony-back", onBack);
    return () => window.removeEventListener("dafung-harmony-back", onBack);
  }
  if (host !== "android" || !navigator.userAgent.includes("Android")) return null;

  let listening = true;
  let listener: PluginListener | undefined;
  void onBackButtonPress(() => {
    if (listening) back();
  })
    .then(async (registered) => {
      if (listening) listener = registered;
      else await registered.unregister();
    })
    .catch(reportError);
  return () => {
    listening = false;
    if (listener !== undefined) void listener.unregister().catch(reportError);
  };
}
