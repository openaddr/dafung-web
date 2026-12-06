const SCROLL_AREA_VIEWPORT = '[data-slot="scroll-area-viewport"]';

export interface SkillCardReadingOrigin {
  trigger: HTMLElement;
  viewport: HTMLElement;
  restoreScroll: () => void;
}

/** 固定进入牌文前的位置。页内详情和 Base UI 弹层各自接管焦点。 */
export function captureSkillCardReadingOrigin(
  trigger: HTMLElement,
  {
    scrollFrom = trigger,
    includeMatchPanel = false,
  }: { scrollFrom?: HTMLElement; includeMatchPanel?: boolean } = {},
): SkillCardReadingOrigin {
  const selector = includeMatchPanel
    ? `[data-peek-scroll], ${SCROLL_AREA_VIEWPORT}`
    : SCROLL_AREA_VIEWPORT;
  const viewport = scrollFrom.closest<HTMLElement>(selector);
  if (viewport === null) throw new Error("技能查阅入口缺少滚动视口");
  const scrollTop = viewport.scrollTop;
  return {
    trigger,
    viewport,
    restoreScroll: () => {
      viewport.scrollTop = scrollTop;
    },
  };
}
