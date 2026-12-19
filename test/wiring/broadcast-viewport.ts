import { spyOn } from "bun:test";
import { act } from "react";

// 只向真实滚动处理器提供正文、行高和顶部占位变化，实际遮挡和惯性由安卓验收。
export function measureBroadcast(viewport: HTMLElement, statusHeight = () => 0) {
  const rows = () =>
    Array.from(viewport.querySelectorAll<HTMLElement>("li[data-broadcast-action]"));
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
          const height = row.querySelector('[aria-expanded="true"]') === null ? 40 : 320;
          if (row === this) return new DOMRect(0, top, 250, height);
          top += height;
        }
      }
      return getRect.call(this);
    },
  );
  return {
    rows,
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
