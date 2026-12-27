import { useLayoutEffect, useRef } from "react";

/** 对局按决策点挂载，暂收时牌也留在原处。阅读位置跟随长按查阅的牌，
 * 继续翻动后改跟视野中央的牌，与准备出售哪一件无关。 */
export function useTreasureShelf() {
  const shelf = useRef<HTMLDivElement>(null);
  const browsed = useRef<HTMLElement | null>(null);

  useLayoutEffect(() => {
    const viewport = shelf.current!.querySelector<HTMLElement>(
      '[data-slot="scroll-area-viewport"]',
    )!;
    const context = viewport.querySelector<HTMLElement>(".treasure-trade-context")!;
    const cards = viewport.querySelector<HTMLElement>(".treasure-trade-cards")!;
    let { clientWidth, clientHeight, scrollHeight, scrollTop } = viewport;
    const changed = () =>
      clientWidth !== viewport.clientWidth ||
      clientHeight !== viewport.clientHeight ||
      scrollHeight !== viewport.scrollHeight;

    function remember() {
      // 换行截短卷尾、暂收隐藏和位置补偿本身也会触发 scroll。
      if (!viewport.clientHeight || changed() || scrollTop === viewport.scrollTop) return;
      scrollTop = viewport.scrollTop;
      browsed.current = null;
      if (scrollTop === 0) return;
      const bounds = viewport.getBoundingClientRect();
      const top = Math.max(bounds.top, context.getBoundingClientRect().bottom);
      const x = (bounds.left + bounds.right) / 2;
      const y = (top + bounds.bottom) / 2;
      let nearest = Infinity;
      for (const card of cards.querySelectorAll<HTMLElement>("[data-treasure-id]")) {
        const rect = card.getBoundingClientRect();
        if (rect.bottom <= top || rect.top >= bounds.bottom) continue;
        const distance = Math.hypot(rect.left + rect.width / 2 - x, rect.top + rect.height / 2 - y);
        if (distance < nearest) {
          nearest = distance;
          browsed.current = card;
        }
      }
    }

    const resize = new ResizeObserver(() => {
      if (!viewport.clientHeight || !changed()) return;
      ({ clientWidth, clientHeight, scrollHeight } = viewport);
      const card = browsed.current;
      if (card !== null) {
        const bounds = viewport.getBoundingClientRect();
        const top =
          getComputedStyle(context).position === "sticky"
            ? context.getBoundingClientRect().bottom
            : bounds.top;
        const rect = card.getBoundingClientRect();
        if (rect.top < top || rect.bottom > bounds.bottom)
          viewport.scrollTop += (rect.top + rect.bottom - top - bounds.bottom) / 2;
      }
      scrollTop = viewport.scrollTop;
    });
    resize.observe(viewport);
    resize.observe(cards);
    resize.observe(context);
    viewport.addEventListener("scroll", remember);
    return () => {
      resize.disconnect();
      viewport.removeEventListener("scroll", remember);
    };
  }, []);

  return { shelf, browsed };
}
