// happy-dom 按接线测试文件局部注册,afterAll 释放(ADR-0065)。
// 全局 preload 会改变 useMarch.animateMove 的无 DOM 快路,污染无浏览器测试。
// Bun 跨文件共享模块注册表,以 GlobalRegistrator.isRegistered 为准;ensure/release 须成对。
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { Window as HappyDomWindow } from "happy-dom";
import { act } from "react";
import { readFileSync } from "node:fs";
import { MOBILE_VIEWPORTS } from "../../scripts/mobile-viewports";

const fxStyles = readFileSync(
  new URL("../../apps/client/src/app/fx/fx.css", import.meta.url),
  "utf8",
);

/** 记录画心交给 2D 画布的图源和取景，不模拟像素。棋盘用自己的平台替身。 */
export const cardPaints = new WeakMap<
  HTMLCanvasElement,
  { image: HTMLImageElement; rect: number[] }
>();

/** happy-dom 在 resize 时派发媒体查询变化。调用方在卸载后还原本例的设备偏好。 */
export function changeMotion(value: "reduce" | "no-preference"): void {
  act(() => {
    (window as unknown as HappyDomWindow).happyDOM.settings.device.prefersReducedMotion = value;
    window.dispatchEvent(new Event("resize"));
  });
}

/** 本文件运行时装上 happy-dom 全局(document/window/navigator/…,幂等):
 *  在 beforeAll 调;IS_REACT_ACT_ENVIRONMENT 供 react act() 驱动渲染。 */
export function ensureHappyDom(): void {
  if (!GlobalRegistrator.isRegistered) {
    // 演出队列跨文件持有取消信号。注册前后统一用 Bun 的构造器，避免 AbortSignal.any 混用两种信号。
    const { AbortController, AbortSignal } = globalThis;
    GlobalRegistrator.register(MOBILE_VIEWPORTS.standard);
    Object.assign(globalThis, { AbortController, AbortSignal });
    Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
      configurable: true,
      writable: true,
      value(this: HTMLCanvasElement, type: string) {
        if (type !== "2d" || !this.hasAttribute("role")) return null;
        return {
          drawImage: (image: HTMLImageElement, ...rect: number[]) => {
            cardPaints.set(this, { image, rect });
          },
        };
      },
    });
    // Happy DOM无字体资源加载器;接线层提供事件/Promise接口形状,不证明字形几何。
    // 真实字体、视口与像素交由用户在 APK 中验收。
    (document as unknown as { fonts: unknown }).fonts = Object.assign(new EventTarget(), {
      ready: Promise.resolve(),
      load: () => Promise.resolve([]),
    });
    // Bun不装载CSS副作用;表现挂载会读取落章弧变量,用生产样式提供同源值。
    // 接线层仍不据此断言几何或像素,release时随document一并销毁。
    const style = document.createElement("style");
    style.textContent = fxStyles;
    document.head.append(style);
  }
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
}

/** happy-dom 不排版，对局接线用标准横屏尺寸同步棋盘宿主矩阵。 */
export function ensureGameDom(): void {
  ensureHappyDom();
  const { width, height } = MOBILE_VIEWPORTS.standard;
  Object.defineProperties(SVGSVGElement.prototype, {
    clientWidth: { get: () => width, configurable: true },
    clientHeight: { get: () => height, configurable: true },
  });
}

/** 还原全局(在 afterAll 调):window 关闭、document 等还原缺席,后续测试文件
 *  回到 bun 原生无 DOM 形态。 */
export async function releaseHappyDom(): Promise<void> {
  if (GlobalRegistrator.isRegistered) {
    await GlobalRegistrator.unregister();
  }
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
}
