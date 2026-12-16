declare global {
  interface Window {
    readonly DafungSafeArea: {
      current(): string | null;
      record(snapshot: string): void;
      projected(generation: number): void;
      remeasure(width: number, height: number, density: number): void;
    };
  }
}

type Bounds = Pick<DOMRect, "top" | "right" | "bottom" | "left">;
type Insets = Bounds & { visible: boolean };
interface AndroidMeasurement {
  generation: number;
  display: { width: number; height: number; rotation: number; multiWindow: boolean };
  density: number;
  fontScale: number;
  root: Bounds;
  view: Bounds;
  status: Insets;
  navigation: Insets;
  caption: Insets;
  gestures: Insets;
  ime: Insets;
  cutout: Insets & { rects: Bounds[]; waterfallLeft: number };
}

type AndroidWindow = EventTarget & {
  ResizeObserver: typeof ResizeObserver;
  visualViewport:
    | (EventTarget & Pick<VisualViewport, "width" | "height" | "offsetLeft" | "offsetTop">)
    | null;
} & Pick<
    Window,
    "DafungSafeArea" | "devicePixelRatio" | "matchMedia" | "innerWidth" | "innerHeight"
  >;

function pageViewport(host: AndroidWindow, visual: NonNullable<AndroidWindow["visualViewport"]>) {
  return {
    width: host.innerWidth,
    height: host.innerHeight,
    dpr: host.devicePixelRatio,
    visualWidth: visual.width,
    visualHeight: visual.height,
    offsetLeft: visual.offsetLeft,
    offsetTop: visual.offsetTop,
  };
}

// 布局视口以整数报告，排除不足一个 CSS 像素的取整差。
const excess = (distance: number) => (distance >= 1 ? distance : 0);

function projectInsets(screen: AndroidMeasurement, page: ReturnType<typeof pageViewport>) {
  const { root, view, density, status, caption, navigation, gestures, cutout, ime } = screen;
  const { width, height, visualWidth, visualHeight, offsetLeft, offsetTop } = page;
  const bars = [status, caption, navigation, ime];
  const covered = [...bars, cutout];
  // 只让出仍进入 WebView 的部分。同一侧的系统栏、手势条和键盘相互覆盖。
  const outside = {
    left: view.left - root.left,
    top: view.top - root.top,
    right: root.right - view.right + excess((view.right - view.left) / density - width) * density,
    bottom:
      root.bottom - view.bottom + excess((view.bottom - view.top) / density - height) * density,
  };
  // 输入法可能只压缩可视视口。它与原生剩余遮挡取并集，不能各留一份。
  const clipped = {
    left: offsetLeft,
    top: offsetTop,
    right: excess(width - visualWidth - offsetLeft),
    bottom: excess(height - visualHeight - offsetTop),
  };
  function margin(edge: keyof Bounds, sources: Insets[]) {
    const occupied = Math.max(
      0,
      ...sources.filter((source) => source.visible).map((source) => source[edge]),
    );
    return Math.max(clipped[edge], (occupied - outside[edge]) / density);
  }
  const touch = [...covered, gestures];
  const top = margin("top", touch);
  const right = margin("right", touch);
  const bottom = margin("bottom", touch);
  const left = margin("left", touch);
  const visibleBottom = margin("bottom", covered);
  const seatBottom = Math.max(bottom, visibleBottom + 28);
  const rail = seatRailWidth(width - left - right);

  // 只在实测的单个左缺口上下停靠。横向先让出返回手势，再向席位借不足一枚按钮的宽度。
  const start = margin("left", [...bars, gestures]);
  const overlap = Math.max(0, start + 40 - left);
  const hole = cutout.rects[0];
  const leftTools =
    cutout.visible &&
    cutout.rects.length === 1 &&
    cutout.waterfallLeft === 0 &&
    left > start &&
    hole.right > outside.left &&
    hole.right <= cutout.left &&
    (hole.top - outside.top) / density >= top + 60 &&
    (hole.bottom - outside.top) / density <= height - seatBottom - 60 &&
    rail - overlap >= 74;
  return {
    top,
    right,
    bottom,
    left,
    visibleBottom,
    seatBottom,
    rail,
    leftTools,
    toolsStart: start,
    toolsOverlap: leftTools ? overlap : 0,
  };
}

export function seatRailWidth(width: number) {
  return Math.min(112, Math.max(82, width * 0.12));
}

/** 首个可操作画面必须有原生读数。装好监听再取当前值，首次布局先后抵达都能接上。 */
export function installAndroidSafeArea(host: AndroidWindow): Promise<void> {
  return new Promise((ready) => watchAndroidSafeArea(host, ready));
}

function watchAndroidSafeArea(host: AndroidWindow, ready: () => void) {
  const visual = host.visualViewport;
  if (visual === null) throw new Error("安卓 WebView 缺少可视视口");
  let measuredDensity = host.devicePixelRatio;
  let previous = "";
  let projected = 0;
  let layout: ResizeObserver | undefined;
  const sync = () => {
    const current = host.DafungSafeArea.current();
    if (current === null) return; // 首次布局尚未完成，原生端量完会发通知。
    const screen: AndroidMeasurement = JSON.parse(current);
    const { view, density } = screen;
    const viewport = pageViewport(host, visual);
    const width = view.right - view.left;
    const height = view.bottom - view.top;
    const validSize =
      viewport.width > 0 &&
      viewport.height > 0 &&
      viewport.visualHeight > 0 &&
      viewport.visualWidth > 0;
    const sameDensity =
      Math.abs(density - viewport.dpr) * Math.max(viewport.width, viewport.height) < 1;
    const missingWidth = width / density - viewport.width;
    const missingHeight = height / density - viewport.height;
    const imeHeight = screen.ime.visible ? screen.ime.bottom / density : 0;
    // 页面高于 WebView 时，键盘只能解释 adjustResize 已实际收回的下沿。
    const bottomGap = Math.max(0, (screen.root.bottom - view.bottom) / density);
    const pageTooTall = missingHeight + Math.min(imeHeight, bottomGap) <= -1;
    const resized = Math.abs(missingWidth) >= 1 || pageTooTall || missingHeight - imeHeight >= 1;
    // 先改尺寸再改密度时，WebView 124 的 DPR 已更新，布局却可能仍按旧 DPR 计算。
    // 等两端密度一致后只检查一次。CSS 视口取整产生的不足一像素偏差无需重测。
    if (density !== measuredDensity && sameDensity && validSize) {
      measuredDensity = density;
      if (resized) host.DafungSafeArea.remeasure(width, height, density);
    }
    // 旧比例会让两个轴等比失配。键盘压缩高度时不能把正在输入的焦点移走。
    const oldScale =
      Math.abs(missingWidth) >= 1 &&
      Math.abs(missingHeight) >= 1 &&
      Math.abs(viewport.width * height - viewport.height * width) < Math.max(width, height);
    // 窗口和页面可能先后改变，两个轴不一定等比。用 WebView 自身的矩形，
    // 键盘仅能解释纵向差额，分屏、翻向和密度变化依然要等新宽度到位。
    const bars = [screen.status, screen.navigation, screen.caption, screen.cutout].filter(
      (bar) => bar.visible,
    );
    const inset = (edge: keyof Bounds) => Math.max(0, ...bars.map((bar) => bar[edge])) / density;
    const staleLayout =
      screen.generation !== projected &&
      (missingWidth <= -1 ||
        pageTooTall ||
        missingWidth - inset("left") - inset("right") >= 1 ||
        missingHeight - inset("top") - Math.max(inset("bottom"), imeHeight) >= 1);
    const aligned = validSize && sameDensity && !oldScale && !staleLayout;
    const safe = projectInsets(screen, viewport);
    const snapshot = JSON.stringify({ screen, viewport, safe, aligned });
    if (previous === snapshot) return;
    previous = snapshot;
    host.DafungSafeArea.record(snapshot);
    if (layout) layout.disconnect();
    if (!aligned) {
      // 换窗期间原生端已拦住旧触点。inert 会让输入框失焦并收起键盘。
      document.body.inert =
        !screen.ime.visible && !(document.activeElement instanceof HTMLInputElement);
      return;
    }
    const style = document.documentElement.style;
    for (const edge of ["top", "right", "bottom", "left"] as const)
      style.setProperty(`--safe-${edge}`, `${safe[edge]}px`);
    style.setProperty("--visible-bottom", `${safe.visibleBottom}px`);
    style.setProperty("--seat-bottom", `${safe.seatBottom}px`);
    style.setProperty("--seat-rail-width", `${safe.rail}px`);
    style.setProperty("--left-tools-start", `${safe.toolsStart}px`);
    style.setProperty("--left-tools-overlap", `${safe.toolsOverlap}px`);
    document.documentElement.toggleAttribute("data-left-tools", safe.leftTools);
    const { display } = screen;
    document.documentElement.toggleAttribute(
      "data-portrait-display",
      !display.multiWindow && display.height > display.width,
    );
    document.body.inert = false;
    // 键盘在输入框取得焦点后才出现，按新滚动区把当前输入框露全。
    const focused = document.activeElement;
    if (focused instanceof HTMLInputElement) focused.scrollIntoView({ block: "nearest" });
    if (screen.generation !== projected) {
      // 此时只写了样式。等本轮布局及沙盘的 ResizeObserver 同步重排后再交给 WebView。
      layout = new host.ResizeObserver((_, observer) => {
        observer.disconnect();
        projected = screen.generation;
        host.DafungSafeArea.projected(projected);
      });
      layout.observe(document.documentElement);
    }
    ready();
  };
  host.addEventListener("dafung-safe-area", sync);
  host.addEventListener("resize", sync);
  host.addEventListener("pageshow", sync);
  document.addEventListener("visibilitychange", sync);
  visual.addEventListener("resize", sync);
  visual.addEventListener("scroll", sync);
  // CSS 视口等宽等高时，DPR 变化不一定触发 resize。
  function watchResolution() {
    host
      .matchMedia(`(resolution: ${host.devicePixelRatio}dppx)`)
      .addEventListener("change", watchResolution, { once: true });
    sync();
  }
  watchResolution();
}
