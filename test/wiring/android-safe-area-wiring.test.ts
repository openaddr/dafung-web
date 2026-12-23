// 验证 Android 窗口读数到 CSS 的投影和重测请求。系统实际遮挡和触区在 APK 核对。
import { afterEach, beforeEach, expect, it } from "bun:test";
import { installAndroidSafeArea } from "@app/android-safe-area";
import { MOBILE_VIEWPORTS } from "../../scripts/mobile-viewports";
import { ensureHappyDom, releaseHappyDom } from "./happy-dom-register";

beforeEach(ensureHappyDom);
afterEach(releaseHappyDom);

const { width, height }: { width: number; height: number } = MOBILE_VIEWPORTS.standard;

it("接线测试使用安卓横屏标准视口", () => {
  expect([window.innerWidth, window.innerHeight]).toEqual([844, 390]);
});

function landscape(density: number) {
  const right = width * density;
  const bottom = height * density;
  const hidden = { visible: false, top: 0, right: 0, bottom: 0, left: 0 };
  return {
    generation: 0,
    immersive: false,
    density,
    display: { width: right, height: bottom, rotation: 0, multiWindow: false },
    fontScale: 1,
    root: { left: 0, top: 0, right, bottom },
    status: { ...hidden, visible: true, top: 24 * density },
    navigation: { ...hidden, visible: true, right: 48 * density },
    caption: hidden,
    tappable: hidden,
    gestures: { ...hidden, visible: true, right: 48 * density },
    cutout: {
      ...hidden,
      rects: [] as Array<{ left: number; top: number; right: number; bottom: number }>,
      waterfallLeft: 0,
    },
    ime: { ...hidden },
    view: { left: 0, top: 0, right, bottom },
  };
}

it("横屏两种密度下手势区只留一次，隐藏的系统栏不继续占用触区", async () => {
  for (const density of [1.5, 3]) {
    const screen = landscape(density);
    screen.navigation.right = 0;
    screen.navigation.bottom = 24 * density;
    screen.gestures = {
      visible: true,
      left: 18 * density,
      right: 18 * density,
      top: 0,
      bottom: 30 * density,
    };
    const host = webView(density, () => JSON.stringify(screen));
    await installAndroidSafeArea(host);
    const margins = () =>
      ["top", "right", "bottom", "left"].map((edge) =>
        document.documentElement.style.getPropertyValue(`--safe-${edge}`),
      );
    expect(margins()).toEqual(["24px", "18px", "30px", "18px"]);
    screen.status.visible = screen.navigation.visible = false;
    host.dispatchEvent(new Event("dafung-safe-area"));
    expect(margins()).toEqual(["0px", "18px", "30px", "18px"]);
    expect(document.documentElement.style.getPropertyValue("--visible-bottom")).toBe("0px");
  }
});

it("对局隐藏状态栏后收回顶部下拉手势的空带，仍保留真实挖孔、窗口标题和下沿手势", async () => {
  const screen = landscape(2);
  screen.immersive = true;
  screen.status.visible = false;
  screen.gestures.top = 82;
  screen.gestures.bottom = 48;
  const host = webView(2, () => JSON.stringify(screen));
  await installAndroidSafeArea(host);
  const edge = (name: string) => document.documentElement.style.getPropertyValue("--safe-" + name);
  expect(edge("top")).toBe("0px");
  expect(edge("bottom")).toBe("24px");
  screen.cutout.visible = true;
  screen.cutout.top = 32;
  host.dispatchEvent(new Event("dafung-safe-area"));
  expect(edge("top")).toBe("16px");
  screen.caption = { ...screen.caption, visible: true, top: 52 };
  host.dispatchEvent(new Event("dafung-safe-area"));
  expect(edge("top")).toBe("26px");
  screen.immersive = false;
  host.dispatchEvent(new Event("dafung-safe-area"));
  expect(edge("top")).toBe("41px");
});

it("三键导航隐藏后同侧虚拟按键不再占栏宽，切回边缘手势仍需避让", async () => {
  const screen = landscape(1.5);
  screen.immersive = true;
  screen.tappable = { ...screen.navigation };
  screen.navigation.visible = false;
  const host = webView(1.5, () => JSON.stringify(screen));
  await installAndroidSafeArea(host);
  const right = () => document.documentElement.style.getPropertyValue("--safe-right");
  expect(right()).toBe("0px");
  screen.tappable.right = 0;
  screen.gestures.right = 27;
  host.dispatchEvent(new Event("dafung-safe-area"));
  expect(right()).toBe("18px");
  screen.navigation.visible = true;
  host.dispatchEvent(new Event("dafung-safe-area"));
  expect(right()).toBe("48px");
});

function webView(devicePixelRatio: number, current: () => string | null) {
  const requests: Array<{ width: number; height: number; density: number }> = [];
  const measurements: unknown[] = [];
  const projected: number[] = [];
  const layouts = new Set<() => void>();
  return Object.assign(new EventTarget(), {
    devicePixelRatio,
    innerWidth: width,
    innerHeight: height,
    visualViewport: Object.assign(new EventTarget(), {
      width,
      height,
      offsetLeft: 0,
      offsetTop: 0,
    }),
    requests,
    measurements,
    projected,
    layout() {
      for (const notify of layouts) notify();
    },
    ResizeObserver: class extends window.ResizeObserver {
      private notify: () => void;
      constructor(callback: ResizeObserverCallback) {
        super(callback);
        this.notify = () => callback([], this);
      }
      override observe() {
        layouts.add(this.notify);
      }
      override disconnect() {
        layouts.delete(this.notify);
      }
    },
    DafungSafeArea: {
      current,
      projected(generation: number) {
        projected.push(generation);
      },
      record(snapshot: string) {
        measurements.push(JSON.parse(snapshot));
      },
      remeasure(width: number, height: number, density: number) {
        requests.push({ width, height, density });
      },
    },
    matchMedia: window.matchMedia.bind(window),
  });
}

it("同一窗口升到 320 dpi 时，新密度完成排版后才交还触摸", async () => {
  const screen = landscape(1);
  const host = webView(1, () => JSON.stringify(screen));
  await installAndroidSafeArea(host);
  screen.generation++;
  screen.density = host.devicePixelRatio = 2;
  screen.status.top = 48;
  screen.gestures.right = screen.navigation.right = 96;
  host.innerWidth = host.visualViewport.width = 422;
  host.innerHeight = host.visualViewport.height = 195;
  host.dispatchEvent(new Event("dafung-safe-area"));
  expect(host.projected).toEqual([]);
  host.layout();

  expect(host.projected).toEqual([1]);
  expect(host.requests).toEqual([]);
});

it("改档时不把旧视口交给原生绘制，连续翻向只提交最后一次排版", async () => {
  const screen = landscape(1);
  const host = webView(1, () => JSON.stringify(screen));
  const resize = (w: number, h: number) => {
    host.innerWidth = host.visualViewport.width = w;
    host.innerHeight = host.visualViewport.height = h;
    host.dispatchEvent(new Event("resize"));
  };
  screen.view.right = screen.root.right = 932;
  screen.view.bottom = screen.root.bottom = 430;
  resize(932, 430);
  await installAndroidSafeArea(host);
  host.layout();
  expect(host.projected).toEqual([]);

  screen.generation = 1;
  screen.view.right = screen.root.right = 854;
  screen.view.bottom = screen.root.bottom = 378;
  host.dispatchEvent(new Event("dafung-safe-area"));
  host.layout();
  expect(host.measurements.at(-1)).toMatchObject({ aligned: false });
  expect(host.projected).toEqual([]);

  resize(854, 378);
  screen.generation = 2;
  screen.navigation.left = screen.gestures.left = 48;
  screen.navigation.right = screen.gestures.right = 0;
  host.dispatchEvent(new Event("dafung-safe-area"));
  expect(host.projected).toEqual([]);
  host.layout();
  expect(host.projected).toEqual([2]);
  expect(document.documentElement.style.getPropertyValue("--safe-left")).toBe("48px");
});

it("窗口排版期间可视宽度又改变，不能抢在迟到的 resize 通知前放行", async () => {
  const screen = landscape(1);
  const host = webView(1, () => JSON.stringify(screen));
  await installAndroidSafeArea(host);
  screen.generation = 1;
  screen.view.right = screen.root.right = host.innerWidth = host.visualViewport.width = 640;
  screen.view.bottom = screen.root.bottom = host.innerHeight = host.visualViewport.height = 320;
  host.dispatchEvent(new Event("dafung-safe-area"));

  host.visualViewport.width = 639;
  host.layout();
  expect(host.projected).toEqual([]);

  host.visualViewport.width = 640;
  host.visualViewport.dispatchEvent(new Event("resize"));
  host.layout();
  expect(host.projected).toEqual([1]);
});

it("同尺寸回前台等页面可见后的排版再交还触屏，快速切回只提交最后一次", async () => {
  const screen = landscape(1);
  const host = webView(1, () => JSON.stringify(screen));
  await installAndroidSafeArea(host);
  const visibility = (value: DocumentVisibilityState) => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value });
    document.dispatchEvent(new Event("visibilitychange"));
  };
  visibility("hidden");
  screen.generation++;
  host.dispatchEvent(new Event("dafung-safe-area"));
  host.layout();
  expect(host.projected).toEqual([]);
  visibility("visible");
  host.layout();
  expect(host.projected).toEqual([1]);

  // 先收到可见通知，原生随后才更新；新排版还没提交就又离开。
  visibility("hidden");
  visibility("visible");
  screen.generation++;
  host.dispatchEvent(new Event("dafung-safe-area"));
  visibility("hidden");
  host.layout();
  expect(host.projected).toEqual([1]);
  screen.generation++;
  visibility("visible");
  host.layout();
  expect(host.projected).toEqual([1, 3]);
});

it("系统强制竖屏给出横向小窗时仍提示横屏，分屏和自然横屏平板不误判", async () => {
  const screen = landscape(1);
  const host = webView(1, () => JSON.stringify(screen));
  screen.view.right = screen.root.right = host.innerWidth = host.visualViewport.width = 390;
  screen.view.bottom = screen.root.bottom = host.innerHeight = host.visualViewport.height = 180;
  screen.display = { width: 1080, height: 2400, rotation: 0, multiWindow: false };
  await installAndroidSafeArea(host);
  const portrait = () => document.documentElement.hasAttribute("data-portrait-display");
  expect(portrait()).toBe(true);
  screen.display.multiWindow = true;
  host.dispatchEvent(new Event("dafung-safe-area"));
  expect(portrait()).toBe(false);
  screen.display = { width: 2560, height: 1600, rotation: 0, multiWindow: false };
  host.dispatchEvent(new Event("dafung-safe-area"));
  expect(portrait()).toBe(false);
});

it("首次可操作前对齐左缺口与手势，翻到右侧或上下放不下工具时立即撤销左侧触区", async () => {
  const screen = landscape(2);
  screen.navigation.visible = false;
  screen.gestures = { visible: true, left: 36, right: 36, top: 0, bottom: 48 };
  screen.cutout.visible = true;
  screen.cutout.left = 88;
  screen.cutout.rects = [{ left: 0, top: 280, right: 88, bottom: 500 }];
  let measured = false;
  const host = webView(2, () => (measured ? JSON.stringify(screen) : null));
  let firstTouch: string | undefined;
  const ready = installAndroidSafeArea(host).then(() => {
    firstTouch = document.documentElement.style.getPropertyValue("--safe-left");
  });
  await Promise.resolve();
  expect(firstTouch).toBeUndefined();
  measured = true;
  const root = document.documentElement;
  host.dispatchEvent(new Event("dafung-safe-area"));
  await ready;
  expect(firstTouch).toBe("44px");
  expect(root.hasAttribute("data-left-tools")).toBe(true);
  expect(root.style.getPropertyValue("--left-tools-start")).toBe("18px");
  expect(root.style.getPropertyValue("--left-tools-overlap")).toBe("14px");
  screen.cutout.rects[0].top = 160;
  host.dispatchEvent(new Event("dafung-safe-area"));
  expect(root.hasAttribute("data-left-tools")).toBe(false);
  screen.cutout.left = 0;
  screen.cutout.right = 88;
  screen.cutout.rects = [{ left: 1600, top: 280, right: 1688, bottom: 500 }];
  host.dispatchEvent(new Event("dafung-safe-area"));
  expect(root.hasAttribute("data-left-tools")).toBe(false);
  expect(root.style.getPropertyValue("--safe-left")).toBe("18px");
  expect(root.style.getPropertyValue("--safe-right")).toBe("44px");
  expect(root.style.getPropertyValue("--left-tools-overlap")).toBe("0px");
});

it("WebView 124 初始安全区为零时读取已到达的系统栏，横屏换向后替换旧边距", async () => {
  const screen = landscape(2);
  const host = webView(screen.density, () => JSON.stringify(screen));
  const style = document.documentElement.style;
  const insets = () =>
    ["top", "right", "bottom", "left"].map((edge) => style.getPropertyValue(`--safe-${edge}`));
  for (const edge of ["top", "right", "bottom", "left"]) style.setProperty(`--safe-${edge}`, "0px");
  await installAndroidSafeArea(host);
  expect(insets()).toEqual(["24px", "48px", "0px", "0px"]);

  screen.navigation.left = screen.gestures.left = 48 * screen.density;
  screen.navigation.right = screen.gestures.right = 0;
  host.dispatchEvent(new Event("dafung-safe-area"));
  expect(insets()).toEqual(["24px", "0px", "0px", "48px"]);
});

it("先改尺寸再从 320 降到 160 dpi，像素比更新后仅重测一次滞留在半宽半高的视口", async () => {
  let screen = landscape(2);
  const host = webView(screen.density, () => JSON.stringify(screen));
  const resolution = window.matchMedia("(resolution: 2dppx)");
  host.matchMedia = () => resolution;
  await installAndroidSafeArea(host);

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
  expect(document.body.inert).toBe(true);

  // 同局诊断此时仍为半宽半高，DPR 变化没有再带来 resize。
  host.devicePixelRatio = 1;
  resolution.dispatchEvent(new Event("change"));
  expect(host.requests).toEqual([{ width, height, density: 1 }]);
  host.dispatchEvent(new Event("dafung-safe-area"));
  expect(document.body.inert).toBe(true);
  host.innerWidth = width;
  host.innerHeight = height;
  host.dispatchEvent(new Event("resize"));
  expect(host.requests).toHaveLength(1);
  expect(document.body.inert).toBe(false);
  expect(style.getPropertyValue("--safe-right")).toBe("48px");

  // 换回时原生和页面已对齐，保留现有布局。
  host.devicePixelRatio = 2;
  screen = landscape(2);
  host.dispatchEvent(new Event("dafung-safe-area"));
  expect(host.requests).toHaveLength(1);
});

it("降到 160 dpi 的重测中间帧不交接，右栏等完整窗口和可视视口同时恢复", async () => {
  let screen = landscape(2);
  const host = webView(2, () => JSON.stringify(screen));
  await installAndroidSafeArea(host);
  screen = landscape(1);
  screen.generation = 27;
  host.devicePixelRatio = 1;
  host.innerWidth = host.visualViewport.width = 422;
  host.innerHeight = host.visualViewport.height = 195;
  host.dispatchEvent(new Event("dafung-safe-area"));
  expect(host.requests).toEqual([{ width, height, density: 1 }]);

  // WebView 收回再放开一个物理像素。三键导航本身不改变内容宽度。
  host.innerWidth = host.visualViewport.width = 843;
  host.innerHeight = host.visualViewport.height = 390;
  host.dispatchEvent(new Event("resize"));
  host.layout();
  expect(host.projected).toEqual([]);

  host.innerWidth = 844;
  host.dispatchEvent(new Event("resize"));
  host.layout();
  expect(host.projected).toEqual([]);
  host.visualViewport.width = 844;
  host.visualViewport.dispatchEvent(new Event("resize"));
  host.layout();
  expect(host.projected).toEqual([27]);
  expect(document.documentElement.style.getPropertyValue("--safe-right")).toBe("48px");
});

it("输入期间分屏缩窄要等新宽度，键盘压低视口不阻止提交也不打断输入", async () => {
  const screen = landscape(1);
  const host = webView(1, () => JSON.stringify(screen));
  await installAndroidSafeArea(host);
  const input = document.body.appendChild(document.createElement("input"));
  input.focus();
  screen.ime.visible = true;
  screen.ime.bottom = 180;
  host.innerHeight = host.visualViewport.height = height - 180;
  screen.generation = 1;
  screen.view.right = screen.root.right = 640;
  host.dispatchEvent(new Event("dafung-safe-area"));
  host.layout();
  expect(host.projected).toEqual([]);
  expect(document.body.inert).toBe(false);

  host.innerWidth = host.visualViewport.width = 640;
  host.dispatchEvent(new Event("resize"));
  host.layout();
  expect(host.projected).toEqual([1]);
  expect(document.activeElement).toBe(input);
});

it("键盘展开时上下分屏变矮，旧页面超过根窗口不能交接", async () => {
  const screen = landscape(1);
  const host = webView(1, () => JSON.stringify(screen));
  screen.ime.visible = true;
  screen.ime.bottom = 180;
  screen.root.bottom = screen.view.bottom = host.innerHeight = host.visualViewport.height = 400;
  await installAndroidSafeArea(host);
  screen.generation = 1;
  screen.root.bottom = screen.view.bottom = 320;
  host.dispatchEvent(new Event("dafung-safe-area"));
  host.layout();
  expect(host.projected).toEqual([]);

  host.innerHeight = host.visualViewport.height = 320;
  host.dispatchEvent(new Event("resize"));
  host.layout();
  expect(host.projected).toEqual([1]);

  // 旧系统实际缩短了 WebView，布局视口仍在根窗口内。
  screen.generation = 2;
  screen.view.bottom = host.visualViewport.height = 140;
  host.dispatchEvent(new Event("dafung-safe-area"));
  host.layout();
  expect(host.projected).toEqual([1, 2]);
});

it("键盘只让出仍与 WebView 重叠的部分，收起后恢复手势条留白", async () => {
  const screen = landscape(1);
  screen.navigation.visible = false;
  screen.gestures = { visible: true, left: 32, top: 0, right: 0, bottom: 24 };
  screen.ime.visible = true;
  screen.ime.bottom = height - 160;
  screen.view = { left: 32, top: 24, right: width, bottom: 210 };
  let current: string | null = null;
  const host = webView(1, () => current);
  const ready = installAndroidSafeArea(host);
  const update = (layoutHeight: number) => {
    host.innerWidth = host.visualViewport.width = width - 32;
    host.innerHeight = host.visualViewport.height = layoutHeight;
    current = JSON.stringify(screen);
    host.dispatchEvent(new Event("dafung-safe-area"));
    const style = document.documentElement.style;
    return ["top", "left", "bottom"].map((edge) => style.getPropertyValue(`--safe-${edge}`));
  };
  expect(update(186)).toEqual(["0px", "0px", "50px"]);
  await ready;
  // 除了原生 WebView 已少的高度，页面视口又自行减少了 20，余下只让 30。
  expect(update(166)).toEqual(["0px", "0px", "30px"]);
  host.visualViewport.height = 110;
  host.visualViewport.dispatchEvent(new Event("resize"));
  expect(document.documentElement.style.getPropertyValue("--safe-bottom")).toBe("56px");
  expect(host.measurements.at(-1)).toMatchObject({
    viewport: { width: 812, height: 166, visualHeight: 110 },
    safe: { bottom: 56 },
  });
  screen.view.bottom = 152;
  expect(update(128)).toEqual(["0px", "0px", "0px"]);
  screen.view.bottom = height;
  screen.ime.visible = false;
  expect(update(366)).toEqual(["0px", "0px", "24px"]);
  expect(host.requests).toEqual([]);
});
