import { useLayoutEffect, useRef } from "react";

interface ShelfSelection {
  visible: boolean;
  previewUpgrade: boolean;
  hasTreasure: boolean;
  reducedMotion: boolean;
}

function shelfElements(root: HTMLElement) {
  const viewport = root.querySelector<HTMLElement>('[data-slot="scroll-area-viewport"]')!;
  const context = viewport.querySelector<HTMLElement>(".treasure-trade-context")!;
  return { viewport, context };
}

/** 对局按决策点挂载，暂收时牌也留在原处。阅读位置跟随长按查阅的牌，
 * 继续翻动后改跟视野中央的牌，与准备出售哪一件无关。 */
export function useTreasureShelf({
  visible,
  previewUpgrade,
  hasTreasure,
  reducedMotion,
}: ShelfSelection) {
  const shelf = useRef<HTMLDivElement>(null);
  const browsed = useRef<HTMLElement | null>(null);
  const previous = useRef<Pick<ShelfSelection, "previewUpgrade" | "hasTreasure"> | null>(null);

  // 新交易只在预选齐全时露出城况。其后只响应选中公道买卖或首次补齐珍宝。
  useLayoutEffect(() => {
    if (!visible) return;
    const before = previous.current;
    previous.current = { previewUpgrade, hasTreasure };
    const reveal =
      before === null
        ? hasTreasure
        : !before.previewUpgrade || (!before.hasTreasure && hasTreasure);
    if (!previewUpgrade || !reveal) return;
    const { viewport, context } = shelfElements(shelf.current!);
    if (context.getBoundingClientRect().bottom <= viewport.getBoundingClientRect().bottom) return;
    // 城况位于卷尾。只滚动这一层，保留报价与操作的位置。
    viewport.scrollTo({
      top: viewport.scrollHeight - viewport.clientHeight,
      behavior: before === null || reducedMotion ? "instant" : "smooth",
    });
  }, [visible, previewUpgrade, hasTreasure, reducedMotion]);

  useLayoutEffect(() => {
    const { viewport, context } = shelfElements(shelf.current!);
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
      const bottom = Math.min(bounds.bottom, context.getBoundingClientRect().top);
      const x = (bounds.left + bounds.right) / 2;
      const y = (bounds.top + bottom) / 2;
      let nearest = Infinity;
      for (const card of cards.querySelectorAll<HTMLElement>("[data-treasure-id]")) {
        const rect = card.getBoundingClientRect();
        if (rect.bottom <= bounds.top || rect.top >= bottom) continue;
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
        const bottom =
          getComputedStyle(context).position === "sticky"
            ? context.getBoundingClientRect().top
            : bounds.bottom;
        const rect = card.getBoundingClientRect();
        if (rect.top < bounds.top || rect.bottom > bottom)
          viewport.scrollTop += (rect.top + rect.bottom - bounds.top - bottom) / 2;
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
