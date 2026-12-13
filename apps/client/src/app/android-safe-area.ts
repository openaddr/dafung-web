declare global {
  interface Window {
    readonly DafungSafeArea: {
      current(): string | null;
      remeasure(width: number, height: number, density: number): void;
    };
  }
}

type Bounds = Pick<DOMRect, "top" | "right" | "bottom" | "left">;
type AndroidWindow = EventTarget &
  Pick<Window, "DafungSafeArea" | "devicePixelRatio" | "matchMedia" | "innerWidth" | "innerHeight">;

export function installAndroidSafeArea(host: AndroidWindow) {
  let measuredDensity = host.devicePixelRatio;
  function sync() {
    const current = host.DafungSafeArea.current();
    if (current === null) return; // 首次布局尚未完成，原生端量完会发通知。
    const { safe, view, density }: { safe: Bounds; view: Bounds; density: number } =
      JSON.parse(current);
    // 先改尺寸再改密度时，WebView 124 的 DPR 已更新，布局却可能仍按旧 DPR 计算。
    // 等两端密度一致后只检查一次。CSS 视口取整产生的不足一像素偏差无需重测。
    if (
      density !== measuredDensity &&
      density === host.devicePixelRatio &&
      host.innerWidth > 0 &&
      host.innerHeight > 0
    ) {
      measuredDensity = density;
      const width = view.right - view.left;
      const height = view.bottom - view.top;
      if (
        Math.abs(width / density - host.innerWidth) >= 1 ||
        Math.abs(height / density - host.innerHeight) >= 1
      ) {
        host.DafungSafeArea.remeasure(width, height, density);
      }
    }
    // 只扣实际进入 WebView 的遮挡。系统已经移开或缩短的部分不再向内累加。
    const px = (distance: number) => `${Math.max(0, distance) / density}px`;
    const style = document.documentElement.style;
    style.setProperty("--safe-top", px(safe.top - view.top));
    style.setProperty("--safe-right", px(view.right - safe.right));
    style.setProperty("--safe-bottom", px(view.bottom - safe.bottom));
    style.setProperty("--safe-left", px(safe.left - view.left));
    // 键盘在输入框取得焦点后才出现，按新滚动区把当前输入框露全。
    const focused = document.activeElement;
    if (focused instanceof HTMLInputElement) focused.scrollIntoView({ block: "nearest" });
  }
  host.addEventListener("dafung-safe-area", sync);
  host.addEventListener("resize", sync);
  // CSS 视口等宽等高时，DPR 变化不一定触发 resize。
  function watchResolution() {
    host
      .matchMedia(`(resolution: ${host.devicePixelRatio}dppx)`)
      .addEventListener("change", watchResolution, { once: true });
    sync();
  }
  watchResolution();
}
