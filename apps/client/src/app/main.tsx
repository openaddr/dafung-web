// React 层入口(react-rewrite 分支)。
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { isTauri } from "@tauri-apps/api/core";
import { installAndroidSafeArea } from "./android-safe-area";
import { App } from "./App";
import { installDebugHooks } from "./controllers/registry";
import { loadInstalledExtensionPackages } from "./extensions/loader";
import "./styles/app.css";
// 纯 opacity 演出原语(fx-fade-in/out、fx-breathe)单源,全屏共用一次导入
import "./styles/motion.css";

if (isTauri()) installAndroidSafeArea(window);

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
  </StrictMode>,
);
