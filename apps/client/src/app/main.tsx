import { StrictMode } from "react";
import { createPortal } from "react-dom";
import { createRoot } from "react-dom/client";
import { tauriHost } from "./tauri-host";
import { prepareArkWebMedia } from "./fx/arkweb-media";
import { installAndroidSafeArea, matchWingWidths, setMatchWingWidths } from "./android-safe-area";
import { installMotionPreference } from "./hooks/use-media-query";
import { CITY_ART_URLS } from "./components/board/city-art";
import { App } from "./App";
import { E2E_DEBUG_BRIDGE_KEY } from "./fx/timings";
import { loadInstalledExtensionPackages } from "./extensions/loader";
import { prepareManualCover } from "./warmup";
import "./styles/entry.css";
import "./styles/app.css";
// 纯 opacity 演出原语(fx-fade-in/out、fx-breathe)单源,全屏共用一次导入
import "./styles/motion.css";

// 纸纹已覆盖全窗。沙盘和左右翼可将材质铺到屏边，正文和触区仍按安全矩形布置。
const rootStyle = document.documentElement.style;
const homeArt = document.querySelector<HTMLImageElement>("#home-art")!;
rootStyle.setProperty("--home-art", `url("${homeArt.src}")`);
rootStyle.setProperty("--match-board-art", `url("${CITY_ART_URLS.terrain}")`);
rootStyle.setProperty("--match-table-art", `url("${CITY_ART_URLS.table}")`);
rootStyle.setProperty("--match-hand-art", `url("${CITY_ART_URLS.hand}")`);

const host = tauriHost();

async function prepareViewport() {
  installMotionPreference(host === "android" ? window.DafungMotion : host);
  if (host === "android") {
    await installAndroidSafeArea(window);
    return;
  }
  // ArkWeb 和开发页沿用环境安全区，左右翼共用 APK 的宽度规则。
  const sizeWings = () => setMatchWingWidths(matchWingWidths(window.innerWidth));
  sizeWings();
  window.addEventListener("resize", sizeWings);
}

async function prepareHomeFonts() {
  // 只请求首页题字和操作用字命中的分片，避免整条字族栈都进入启动队列。
  const style = getComputedStyle(document.documentElement);
  async function load(token: string, text: string) {
    const family = style.getPropertyValue(token).split(",")[0].trim();
    if (!family) throw new Error(`缺少首页字族 ${token}`);
    const faces = await document.fonts.load("20px " + family, text);
    if (!faces.length) throw new Error(`首页字族未登记 ${family}`);
  }
  await Promise.all([
    load("--font-title", "群雄逐鹿"),
    load("--font-brush", "魏蜀吴单机模式联机手册选择地图音效试听对局诊断检查更新"),
  ]);
}

// 扩展注册（ADR-0022）、安全区与字画互相独立。地图与对局资源不阻塞首页。
void prepareManualCover().catch((error: unknown) => {
  console.warn("手册首图预热失败", error);
});
try {
  await Promise.all([
    prepareViewport(),
    host === "harmony" && prepareArkWebMedia(),
    (import.meta.env.DEV || localStorage.getItem(E2E_DEBUG_BRIDGE_KEY) !== null) &&
      import("./controllers/debug-bridge").then(({ installDebugHooks }) => installDebugHooks()),
    loadInstalledExtensionPackages(),
    prepareHomeFonts(),
    homeArt.decode(),
  ]);
  performance.measure("df.home.prepare", { start: 0 });
} catch (error) {
  const status = document.getElementById("launch")!;
  status.setAttribute("role", "alert");
  status.textContent = "启动失败。" + (error instanceof Error ? error.message : String(error));
  throw error;
}

const rootEl = document.getElementById("app");
if (!rootEl) throw new Error("#app 根元素缺失");

createRoot(rootEl).render(
  <StrictMode>
    <App />
    {createPortal(
      <div className="portrait-prompt" role="status" aria-live="polite">
        请横屏游玩
      </div>,
      document.body,
    )}
  </StrictMode>,
);
