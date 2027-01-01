import { invoke, isTauri, type PluginListener } from "@tauri-apps/api/core";
import { onBackButtonPress } from "@tauri-apps/api/app";

declare global {
  interface Window {
    readonly DafungHarmony?: true;
    readonly DafungDiagnostic: {
      save(fileName: string, content: string, length: number): Promise<string>;
    };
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

type SavedDiagnostic = { path: string; bytes: number };

/** 两端都在回读校验后确认，只有用户取消才返回 null。 */
export async function saveDiagnosticFile(fileName: string, content: string) {
  if (tauriHost() === "harmony") {
    const reply = await window.DafungDiagnostic.save(fileName, content, content.length);
    if (reply === "null") return null;
    const result: SavedDiagnostic | { error: string } = JSON.parse(reply);
    if ("error" in result) throw new Error(result.error);
    if (
      typeof result.path !== "string" ||
      !result.path ||
      !Number.isSafeInteger(result.bytes) ||
      result.bytes <= 0
    ) {
      throw new Error("鸿蒙未返回有效的保存位置和字节数");
    }
    return result;
  }
  return invoke<SavedDiagnostic | null>("plugin:diagnostic-save|save", { fileName, content });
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
