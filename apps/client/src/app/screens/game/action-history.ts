import { firstLiveTurn, readPublicActions, type PublicActionGroup } from "@app/fx/public-actions";
import type { Board } from "@dafung/core/engine/board";
import type { SeatSnapshot } from "@dafung/core/protocol/seat-record";
import { useCallback, useLayoutEffect, useState } from "react";

interface Archive {
  firstTurn: number;
  through: number;
  groups: readonly PublicActionGroup[];
}

const NO_GROUPS: readonly PublicActionGroup[] = [];

/** 播报与席位收支按需补读同一份按席日志。各自的阅读范围随各自的视图保存。 */
export function useActionHistory(active: boolean, snapshot: SeatSnapshot, board: Board) {
  const [archive, setArchive] = useState<Archive | null>(null);
  const [failure, setFailure] = useState<{ gap: boolean; message: string } | null>(null);
  const latestFirst = firstLiveTurn(snapshot.turnNumber);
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
        const page = readPublicActions(snapshot, board, archive.through + 1, latestFirst - 1);
        setArchive({
          firstTurn,
          through: latestFirst - 1,
          groups: page.concat(archive.groups),
        });
      } else {
        const previousFirst = firstLiveTurn(firstTurn - 1);
        const page = readPublicActions(snapshot, board, previousFirst, firstTurn - 1);
        setArchive({
          firstTurn: previousFirst,
          through: latestFirst - 1,
          groups: archive === null ? page : archive.groups.concat(page),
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
