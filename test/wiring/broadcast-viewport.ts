import { spyOn } from "bun:test";
import { act } from "react";

// 只向真实滚动处理器提供正文、行高和顶部占位变化，实际遮挡和惯性由安卓验收。
export function measureBroadcast(viewport: HTMLElement, statusHeight = () => 0) {
  const rows = () =>
    Array.from(viewport.querySelectorAll<HTMLElement>("li[data-broadcast-action]"));
  const height = (row: HTMLElement) => (row.querySelector('[aria-expanded="true"]') ? 320 : 40);
  const railTop = 76;
  const bottom = railTop + 269;
  const getRect = HTMLElement.prototype.getBoundingClientRect;
  const measure = spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      const viewportTop = railTop + statusHeight();
      if (this === viewport) return new DOMRect(0, viewportTop, 250, bottom - viewportTop);
      if (this.matches(".broadcast-turn-heading")) return new DOMRect(0, viewportTop, 250, 30);
      if (viewport.contains(this) && this.matches("li[data-broadcast-action]")) {
        let top = viewportTop - viewport.scrollTop;
        for (const row of rows()) {
          if (row === this) return new DOMRect(0, top, 250, height(row));
          top += height(row);
        }
      }
      return getRect.call(this);
    },
  );
  return {
    rows,
    // WebView 在旧回合移出、正文变短时立即夹紧滚动量，scroll 事件可以稍后才到。
    limitScroll() {
      let top = viewport.scrollTop;
      Object.defineProperties(viewport, {
        scrollHeight: { get: () => rows().reduce((sum, row) => sum + height(row), 0) },
        clientHeight: { get: () => bottom - railTop - statusHeight() },
        scrollTop: {
          get() {
            top = Math.max(0, Math.min(top, viewport.scrollHeight - viewport.clientHeight));
            return top;
          },
          set(value: number) {
            top = value;
          },
        },
      });
    },
    offset: (row: HTMLElement) =>
      row.getBoundingClientRect().top - viewport.getBoundingClientRect().top,
    scroll: (top: number) =>
      act(() => {
        viewport.scrollTop = top;
        viewport.dispatchEvent(new Event("scroll"));
      }),
    [Symbol.dispose]: () => measure.mockRestore(),
  };
}
