import {
  firstBroadcastTurn,
  readBroadcastHistory,
  type BroadcastGroup,
} from "@app/fx/recent-broadcast";
import type { Board } from "@dafung/core/engine/board";
import type { SeatSnapshot } from "@dafung/core/protocol/seat-record";
import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from "react";

interface Archive {
  firstTurn: number;
  through: number;
  groups: readonly BroadcastGroup[];
}

const NO_GROUPS: readonly BroadcastGroup[] = [];

export function useBroadcastHistory(active: boolean, snapshot: SeatSnapshot, board: Board) {
  const [archive, setArchive] = useState<Archive | null>(null);
  const [failure, setFailure] = useState<{ gap: boolean; message: string } | null>(null);
  const latestFirst = firstBroadcastTurn(snapshot.turnNumber);
  const firstTurn = archive === null ? latestFirst : archive.firstTurn;
  const gap = archive !== null && archive.through < latestFirst - 1;
  const hasMore = firstTurn > 1 || gap;
  // 事件可先于公开日志到达。读到下一回合后，才知道上一回合的轮末账已齐。
  const tail = snapshot.log.at(-1);
  const waiting = hasMore && (tail === undefined || tail.turn < latestFirst);

  const beginReading = useCallback(() => {
    setArchive((current) =>
      current === null
        ? { firstTurn: latestFirst, through: latestFirst - 1, groups: NO_GROUPS }
        : current,
    );
  }, [latestFirst]);
  const reset = useCallback(() => {
    setArchive(null);
    setFailure(null);
  }, []);
  const loadEarlier = useCallback(() => {
    try {
      if (gap) {
        const page = readBroadcastHistory(snapshot, board, latestFirst - 1, archive.through + 1);
        setArchive({
          firstTurn,
          through: latestFirst - 1,
          groups: page.groups.concat(archive.groups),
        });
      } else {
        const page = readBroadcastHistory(snapshot, board, firstTurn - 1);
        setArchive({
          firstTurn: page.firstTurn,
          through: latestFirst - 1,
          groups: archive === null ? page.groups : archive.groups.concat(page.groups),
        });
      }
      // 补上实时窗口移出的回合后，原来翻页失败的重试入口仍指向原页。
      if (!gap || failure?.gap) setFailure(null);
    } catch (error) {
      beginReading();
      setFailure({ gap, message: error instanceof Error ? error.message : String(error) });
    }
  }, [archive, beginReading, board, failure, firstTurn, gap, latestFirst, snapshot]);
  // 阅读时固定旧端。实时窗口向前滑动或短断跨过多回合时，只补退出窗口的那一段。
  useLayoutEffect(() => {
    if (active && gap && !waiting && !failure?.gap) loadEarlier();
  }, [active, failure, gap, loadEarlier, waiting]);

  return {
    reading: archive !== null,
    beginReading,
    reset,
    history: {
      groups: archive === null ? NO_GROUPS : archive.groups,
      firstTurn,
      hasMore,
      waiting,
      failure: failure?.message,
      loadEarlier,
    },
  };
}

interface BroadcastAnchor {
  gameId: string;
  turn: number;
  actionId: number;
  /** 相对吸顶回合题头下沿。负数表示已读到这条行动的中段。 */
  offset: number;
}

function readingBounds(viewport: HTMLElement) {
  const { top, bottom } = viewport.getBoundingClientRect();
  const heading = viewport.querySelector(".broadcast-turn-heading")!;
  return { top: top + heading.getBoundingClientRect().height, bottom };
}

function rowAnchor(row: HTMLElement, top: number): BroadcastAnchor {
  const group = row.closest<HTMLElement>("[data-broadcast-turn]")!;
  return {
    gameId: group.dataset.broadcastGame!,
    turn: Number(group.dataset.broadcastTurn),
    actionId: Number(row.dataset.broadcastAction),
    offset: row.getBoundingClientRect().top - top,
  };
}

function firstVisibleAnchor(viewport: HTMLElement) {
  const rows = viewport.querySelectorAll<HTMLElement>("li[data-broadcast-action]");
  if (!rows.length) return null;
  const bounds = readingBounds(viewport);
  let start = 0;
  let end = rows.length;
  while (start < end) {
    const mid = (start + end) >>> 1;
    if (rows[mid].getBoundingClientRect().bottom <= bounds.top) start = mid + 1;
    else end = mid;
  }
  const row = rows[start];
  return row && row.getBoundingClientRect().top < bounds.bottom ? rowAnchor(row, bounds.top) : null;
}

/** GameScreen 按局挂载，切出播报时保留正在看的动作。 */
export function useBroadcastReading(
  viewportRef: RefObject<HTMLDivElement | null>,
  active: boolean,
  snapshot: SeatSnapshot,
  board: Board,
) {
  const { reading, history, beginReading, reset } = useBroadcastHistory(active, snapshot, board);
  const [expandedAction, setExpandedAction] = useState<number | null>(null);
  const anchor = useRef<BroadcastAnchor | null>(null);
  const lastScrollTop = useRef<number | null>(0);
  useLayoutEffect(() => {
    // 应答和资源共用视口。切回时，它们留下的 scrollTop 与播报无关。
    if (!active) lastScrollTop.current = null;
  }, [active]);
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
      reset();
      return;
    }
    const visible = firstVisibleAnchor(viewport);
    if (visible !== null) {
      anchor.current = visible;
      if (!reading) beginReading();
    }
  }, [active, beginReading, expandedAction, getViewport, reading, reset]);

  const changeExpandedAction = (actionId: number, open: boolean) => {
    if (!active) return;
    const viewport = getViewport();
    const row = viewport.querySelector<HTMLElement>(`[data-broadcast-action="${actionId}"]`);
    if (row === null) throw new Error(`播报缺少动作 ${actionId}`);
    lastScrollTop.current = viewport.scrollTop;
    anchor.current = rowAnchor(row, readingBounds(viewport).top);
    beginReading();
    setExpandedAction(open ? actionId : null);
  };

  const restore = useCallback(() => {
    const viewport = viewportRef.current;
    // 首次挂载时，播报正文的布局 effect 早于外层视口 ref，此时从顶部开始。
    if (!active || viewport === null || !viewport.hasAttribute("data-broadcast-scroll")) return;
    // 实时组移出时正文会暂时变短。WebView 把原位置截到新底部，同拍开窗不能
    // 把这个位置记成另一行动。其余移动仍交给稍后到达的惯性滚动事件。
    const previous = lastScrollTop.current;
    if (previous !== null && viewport.scrollTop !== previous) {
      const bottom = viewport.scrollHeight - viewport.clientHeight;
      if (previous <= bottom || Math.abs(viewport.scrollTop - bottom) > 1) return;
    }
    const saved = anchor.current;
    if (saved === null) {
      if (viewport.scrollTop !== 0) viewport.scrollTop = 0;
    } else {
      const row = viewport.querySelector<HTMLElement>(
        `[data-broadcast-turn="${saved.turn}"] [data-broadcast-action="${saved.actionId}"]`,
      );
      // 实时组刚移出、历史尚未接上时，继续保留原锚点，绝不改挂相邻行动。
      if (row !== null && saved.gameId === snapshot.gameId) {
        const scrollTop = viewport.scrollTop;
        const bounds = readingBounds(viewport);
        const rect = row.getBoundingClientRect();
        const offset = rect.top - bounds.top;
        const desired =
          saved.offset >= bounds.bottom - bounds.top || saved.offset + rect.height <= 0
            ? 0
            : saved.offset;
        if (Math.abs(offset - desired) >= 1) {
          viewport.scrollTop = scrollTop + offset - desired;
          anchor.current = { ...saved, offset: offset + scrollTop - viewport.scrollTop };
        }
      }
    }
    lastScrollTop.current = viewport.scrollTop;
  }, [active, snapshot.gameId, viewportRef]);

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
    lastScrollTop.current = null;
    setExpandedAction(null);
    reset();
    restore();
    getViewport().focus({ preventScroll: true });
  };

  return {
    reading,
    history,
    expandedAction,
    rememberScroll,
    changeExpandedAction,
    restore,
    returnToLatest,
  };
}
