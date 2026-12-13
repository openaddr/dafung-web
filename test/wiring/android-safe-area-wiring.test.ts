// 验证 Android 窗口读数到 CSS 的投影和重测请求。系统实际遮挡和触区在 APK 核对。
import { expect, it } from "bun:test";
import { installAndroidSafeArea } from "@app/android-safe-area";
import { MOBILE_VIEWPORTS } from "../../scripts/mobile-context";
import { ensureHappyDom, releaseHappyDom } from "./happy-dom-register";

const { width, height }: { width: number; height: number } = MOBILE_VIEWPORTS.standard;

function landscape(density: number) {
  const right = width * density;
  const bottom = height * density;
  return {
    density,
    safe: { left: 0, top: 24 * density, right: right - 48 * density, bottom },
    view: { left: 0, top: 0, right, bottom },
  };
}

function webView(devicePixelRatio: number, current: () => string | null) {
  const requests: Array<{ width: number; height: number; density: number }> = [];
  return Object.assign(new EventTarget(), {
    devicePixelRatio,
    innerWidth: width,
    innerHeight: height,
    requests,
    DafungSafeArea: {
      current,
      remeasure(width: number, height: number, density: number) {
        requests.push({ width, height, density });
      },
    },
    matchMedia: window.matchMedia.bind(window),
  });
}

it("WebView 124 初始安全区为零时读取已到达的系统栏，横屏换向后替换旧边距", async () => {
  ensureHappyDom();
  try {
    const screen = landscape(2);
    const host = webView(screen.density, () => JSON.stringify(screen));
    const style = document.documentElement.style;
    const insets = () =>
      ["top", "right", "bottom", "left"].map((edge) => style.getPropertyValue(`--safe-${edge}`));
    for (const edge of ["top", "right", "bottom", "left"])
      style.setProperty(`--safe-${edge}`, "0px");
    installAndroidSafeArea(host);
    expect(insets()).toEqual(["24px", "48px", "0px", "0px"]);

    screen.safe = { ...screen.safe, left: 48 * screen.density, right: screen.view.right };
    host.dispatchEvent(new Event("dafung-safe-area"));
    expect(insets()).toEqual(["24px", "0px", "0px", "48px"]);
  } finally {
    await releaseHappyDom();
  }
});

it("先改尺寸再从 320 降到 160 dpi，像素比更新后仅重测一次滞留在半宽半高的视口", async () => {
  ensureHappyDom();
  try {
    let screen = landscape(2);
    const host = webView(screen.density, () => JSON.stringify(screen));
    const resolution = window.matchMedia("(resolution: 2dppx)");
    host.matchMedia = () => resolution;
    installAndroidSafeArea(host);

    // 原生窗口已缩小，WebView 先用原来的 2 倍像素比排版。
    host.innerWidth = width / 2;
    host.innerHeight = height / 2;
    host.dispatchEvent(new Event("resize"));
    screen = landscape(1);
    host.dispatchEvent(new Event("dafung-safe-area"));
    const style = document.documentElement.style;
    expect(style.getPropertyValue("--safe-top")).toBe("24px");
    expect(style.getPropertyValue("--safe-right")).toBe("48px");
    expect(host.requests).toEqual([]);

    // 同局诊断此时仍为半宽半高，DPR 变化没有再带来 resize。
    host.devicePixelRatio = 1;
    resolution.dispatchEvent(new Event("change"));
    expect(host.requests).toEqual([{ width, height, density: 1 }]);
    host.dispatchEvent(new Event("dafung-safe-area"));
    host.innerWidth = width;
    host.innerHeight = height;
    host.dispatchEvent(new Event("resize"));
    expect(host.requests).toHaveLength(1);
    expect(style.getPropertyValue("--safe-right")).toBe("48px");

    // 换回时原生和页面已对齐，保留现有布局。
    host.devicePixelRatio = 2;
    screen = landscape(2);
    host.dispatchEvent(new Event("dafung-safe-area"));
    expect(host.requests).toHaveLength(1);
  } finally {
    await releaseHappyDom();
  }
});

it("键盘只让出仍与 WebView 重叠的部分，收起后恢复手势条留白", async () => {
  ensureHappyDom();
  try {
    const screen = {
      density: 1,
      safe: { left: 32, top: 24, right: width, bottom: 160 },
      view: { left: 32, top: 24, right: width, bottom: 210 },
    };
    let current: string | null = null;
    const host = webView(1, () => current);
    installAndroidSafeArea(host);
    const update = () => {
      current = JSON.stringify(screen);
      host.dispatchEvent(new Event("dafung-safe-area"));
      const style = document.documentElement.style;
      return ["top", "left", "bottom"].map((edge) => style.getPropertyValue(`--safe-${edge}`));
    };
    expect(update()).toEqual(["0px", "0px", "50px"]);
    screen.view.bottom = 152;
    expect(update()).toEqual(["0px", "0px", "0px"]);
    screen.view.bottom = height;
    screen.safe.bottom = height - 24;
    expect(update()).toEqual(["0px", "0px", "24px"]);
    expect(host.requests).toEqual([]);
  } finally {
    await releaseHappyDom();
  }
});
