import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from "react";

interface BroadcastAnchor {
  actionId: number;
  /** 固定状态行变化时，锚点仍使用屏内的纵坐标。 */
  top: number;
  order: readonly number[];
}

function actionRows(viewport: HTMLElement) {
  return new Map(
    Array.from(viewport.querySelectorAll<HTMLLIElement>("li[data-broadcast-action]"), (row) => [
      Number(row.dataset.broadcastAction),
      row,
    ]),
  );
}

function closestRetainedAction(anchor: BroadcastAnchor, rows: ReturnType<typeof actionRows>) {
  const { actionId, order } = anchor;
  if (rows.has(actionId)) return actionId;
  const index = order.indexOf(actionId);
  for (let distance = 1; distance < order.length; distance++) {
    const newer = order[index - distance];
    const older = order[index + distance];
    if (rows.has(newer)) return newer;
    if (rows.has(older)) return older;
  }
  return Array.from(rows.keys()).at(-1);
}

/** GameScreen 按局挂载，切出播报时保留正在看的动作。 */
export function useBroadcastReading(
  viewportRef: RefObject<HTMLDivElement | null>,
  active: boolean,
) {
  const [reading, setReading] = useState(false);
  const [expandedAction, setExpandedAction] = useState<number | null>(null);
  const anchor = useRef<BroadcastAnchor | null>(null);
  const lastScrollTop = useRef(0);
  const getViewport = useCallback(() => {
    const viewport = viewportRef.current;
    if (viewport === null) throw new Error("播报阅读缺少右栏正文");
    return viewport;
  }, [viewportRef]);

  const rememberScroll = useCallback(() => {
    if (!active) return;
    const viewport = getViewport();
    // 补偿、模式切换和归顶也会派发 scroll。处理真正移动了正文的事件。
    if (viewport.scrollTop === lastScrollTop.current) return;
    lastScrollTop.current = viewport.scrollTop;
    if (viewport.scrollTop <= 0 && expandedAction === null) {
      anchor.current = null;
      setReading(false);
      return;
    }
    const bounds = viewport.getBoundingClientRect();
    const rows = actionRows(viewport);
    for (const [actionId, row] of rows) {
      const rect = row.getBoundingClientRect();
      if (rect.bottom > bounds.top && rect.top < bounds.bottom) {
        anchor.current = {
          actionId,
          top: rect.top,
          order: Array.from(rows.keys()),
        };
        setReading(true);
        return;
      }
    }
  }, [active, expandedAction, getViewport]);

  const changeExpandedAction = (actionId: number, open: boolean) => {
    if (!active) return;
    const viewport = getViewport();
    const rows = actionRows(viewport);
    const row = rows.get(actionId);
    if (row === undefined) throw new Error(`播报缺少动作 ${actionId}`);
    lastScrollTop.current = viewport.scrollTop;
    anchor.current = {
      actionId,
      top: row.getBoundingClientRect().top,
      order: Array.from(rows.keys()),
    };
    setReading(true);
    setExpandedAction(open ? actionId : null);
  };

  const restore = useCallback(() => {
    const viewport = viewportRef.current;
    // 首次挂载时，播报正文的布局 effect 早于外层视口 ref，此时从顶部开始。
    if (!active || viewport === null || !viewport.hasAttribute("data-broadcast-scroll")) return;
    const saved = anchor.current;
    if (saved === null) {
      if (viewport.scrollTop !== 0) viewport.scrollTop = 0;
    } else {
      const rows = actionRows(viewport);
      const actionId = closestRetainedAction(saved, rows);
      if (expandedAction !== null && !rows.has(expandedAction)) setExpandedAction(null);
      if (actionId !== undefined) {
        const row = rows.get(actionId)!;
        const scrollTop = viewport.scrollTop;
        const bounds = viewport.getBoundingClientRect();
        const rect = row.getBoundingClientRect();
        const desiredTop =
          saved.top >= bounds.bottom || saved.top + rect.height <= bounds.top
            ? bounds.top
            : saved.top;
        if (rect.top !== desiredTop) viewport.scrollTop = scrollTop + rect.top - desiredTop;
        anchor.current = {
          actionId,
          top: rect.top + scrollTop - viewport.scrollTop,
          order: Array.from(rows.keys()),
        };
      }
    }
    lastScrollTop.current = viewport.scrollTop;
  }, [active, expandedAction, viewportRef]);

  useLayoutEffect(() => {
    if (!active || !reading) return;
    const viewport = getViewport();
    const history = viewport.querySelector(".recent-broadcast");
    if (history === null) throw new Error("播报阅读缺少历史条目区");
    const observer = new ResizeObserver(restore);
    observer.observe(viewport);
    observer.observe(history);
    return () => observer.disconnect();
  }, [active, getViewport, reading, restore]);

  const returnToLatest = () => {
    anchor.current = null;
    setExpandedAction(null);
    setReading(false);
    restore();
    getViewport().focus({ preventScroll: true });
  };

  return { reading, expandedAction, rememberScroll, changeExpandedAction, restore, returnToLatest };
}
