// React 层入口(react-rewrite 分支)。
import { StrictMode } from "react";
import { createPortal } from "react-dom";
import { createRoot } from "react-dom/client";
import { isTauri } from "@tauri-apps/api/core";
import { installAndroidSafeArea, seatRailWidth } from "./android-safe-area";
import { CITY_ART_URLS } from "./components/board/city-art";
import { App } from "./App";
import { installDebugHooks } from "./controllers/registry";
import { loadInstalledExtensionPackages } from "./extensions/loader";
import "./styles/app.css";
// 纯 opacity 演出原语(fx-fade-in/out、fx-breathe)单源,全屏共用一次导入
import "./styles/motion.css";

// 纸纹已覆盖全窗。沙盘和左右翼可将材质铺到屏边，正文和触区仍按安全矩形布置。
const rootStyle = document.documentElement.style;
rootStyle.setProperty("--match-board-art", `url("${CITY_ART_URLS.terrain}")`);
rootStyle.setProperty("--match-table-art", `url("${CITY_ART_URLS.table}")`);

if (isTauri()) {
  await installAndroidSafeArea(window);
} else {
  // 开发页沿用环境安全区，左右翼与 APK 共用同一宽度规则。
  const sizeRail = () =>
    rootStyle.setProperty("--seat-rail-width", `${seatRailWidth(window.innerWidth)}px`);
  sizeRail();
  window.addEventListener("resize", sizeRail);
}

// window.__dafung 单次辅助调试桥。
installDebugHooks();

// 扩展包装载(#378,ADR-0022):先于首帧——单机/联机同一路径,任何引擎构造前
// 全场技能池在开局前即包含已启用的扩展;零包环境为空表,行为与无扩展完全一致。
await loadInstalledExtensionPackages();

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
