// 战报条目和公开行号由座位查询提供，战报按最新优先呈现。
// 用户离开列表顶部后保留浏览范围，新条目插在上方，旧条目沿公开行号保留身份。
import { Button } from "@base-ui/react/button";
import { memo, useLayoutEffect, useMemo, useRef, useState } from "react";
import { playerColor, rgba } from "@dafung/core/engine/theme";
import {
  readWarReport,
  type WarReportEntry,
  type WarlordDetails,
} from "@dafung/core/protocol/seat-queries";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
  useDialogMinimize,
} from "@app/components/ui/dialog";
import { cityBurnTurnsRemaining } from "@app/components/board/city-scene";
import { RoundClose } from "@app/screens/shared/RoundClose";
import { InkBreathe } from "@app/screens/shared/ArtifactEmpty";
import { recordFrameWork } from "@app/frameDiag";
import type { ActionProgress } from "@app/fx/presentation";
import { useFxStore } from "@app/fx/fxStore";
import type { StrikePlayback } from "@app/fx/city-strike";
import { visibleWarReport, type BroadcastGroup } from "@app/fx/recent-broadcast";
import { useGameStore, type GameSnapshot } from "@app/store/gameStore";
import { TESTIDS } from "./testids";

/** 战报每次加载的条数。 */
const WAR_WINDOW = 100;

/** 按公开行号保留的首个可见条目。只测定位所需的行，避免长战报每次滑动遍历全表。 */
function readingAnchor(list: HTMLUListElement) {
  const top = list.getBoundingClientRect().top;
  let first = 0;
  let last = list.children.length - 1;
  while (first < last) {
    const middle = Math.floor((first + last) / 2);
    if (list.children[middle].getBoundingClientRect().bottom <= top) first = middle + 1;
    else last = middle;
  }
  const row = list.children[first];
  return { list, row, inset: row.getBoundingClientRect().top - top };
}

/** 关闭战报后继续累计已揭晓的未读行，等公开日志追上播报才更新已读位置。 */
export function useWarReport({
  snapshot,
  groups,
  playback,
  progress,
  winnerPending,
  open,
}: {
  snapshot: GameSnapshot;
  groups: readonly BroadcastGroup[];
  playback: StrikePlayback;
  progress: ActionProgress | null;
  winnerPending: boolean;
  open: boolean;
}) {
  // 已打开的战报也等判词。保留公开行号，未读数和跟读位置随同一条目更新。
  const reportEntries = useMemo(() => {
    const entries = readWarReport(snapshot.log);
    return winnerPending
      ? entries.filter(({ offset }) => snapshot.log[offset].category !== "victory")
      : entries;
  }, [snapshot.log, snapshot.logCount, winnerPending]);
  // 事件先到时，同一实际回合内也可能还有新的收付没有写到战报。
  const reportWaiting = useMemo(() => {
    if (!open) return false;
    let seq = -1;
    for (let i = snapshot.log.length - 1; i >= 0; --i) {
      const records = snapshot.log[i].broadcast;
      if (records !== undefined) {
        seq = records.at(-1)!.seq;
        break;
      }
    }
    return groups.some((group) => group.actions.some((action) => action.lastSeq > seq));
  }, [open, snapshot.log, snapshot.logCount, groups]);
  const changes = useFxStore((s) => s.pendingSeatChanges);
  const warReport = useMemo(() => {
    const visible = visibleWarReport(reportEntries, snapshot.log, groups, playback, progress);
    // 途经城的实收后紧接触发。实收行挂触发事实，下一行是该技能的简报。
    const pending = new Set(changes.filter((row) => row.passed).map((row) => row.seq + 1));
    if (!pending.size) return visible;
    const hidden = new Set<number>();
    for (const { offset } of visible) {
      if (
        snapshot.log[offset].broadcast?.some(
          (fact) =>
            fact.kind === "skillFired" &&
            fact.moment === "MarchPassedCity" &&
            pending.has(fact.seq),
        )
      ) {
        hidden.add(offset);
        hidden.add(offset + 1);
      }
    }
    return visible.filter(({ offset }) => !hidden.has(offset));
  }, [reportEntries, snapshot.log, groups, playback, progress, changes]);
  const [warReadOffset, setWarReadOffset] = useState(-1);
  const warUnread = useMemo(() => {
    const readIndex = warReport.findIndex(({ offset }) => offset === warReadOffset);
    return warReport.length - readIndex - 1;
  }, [warReport, warReadOffset]);
  return {
    entries: warReport,
    waiting: reportWaiting,
    unread: warUnread,
    onRead: setWarReadOffset,
  };
}

interface WarReportBodyProps {
  report: readonly WarReportEntry[];
  waiting: boolean;
  failure: { message: string; retry: () => void } | null;
  warlords: readonly WarlordDetails[];
  onRead: (offset: number) => void;
}

export const WarReportDrawer = memo(function WarReportDrawer({
  onClose,
  ...body
}: WarReportBodyProps & { onClose: () => void }) {
  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        data-testid={TESTIDS.logDrawer}
        initialFocus={false}
        className="settings-panel war-report-dialog"
      >
        <header className="settings-panel-heading" data-dialog-heading>
          <DialogTitle className="settings-panel-title">战报</DialogTitle>
        </header>
        <WarReportBody {...body} />
        <RoundClose testid={TESTIDS.modalClose} />
      </DialogContent>
    </Dialog>
  );
});

function WarReportBody({ report, warlords, onRead, waiting, failure }: WarReportBodyProps) {
  const started = performance.now();
  const hidden = useDialogMinimize()!.hidden;
  const [windowSize, setWindowSize] = useState(WAR_WINDOW);
  const [readingStart, setReadingStart] = useState<number | null>(null);
  const anchor = useRef<ReturnType<typeof readingAnchor> | null>(null);
  const [expandedAll, setExpandedAll] = useState(false);

  const total = report.length;
  const windowStart = expandedAll ? 0 : Math.max(0, total - windowSize);
  const visibleStart = readingStart == null ? windowStart : Math.min(windowStart, readingStart);
  const entries = useMemo(() => report.slice(visibleStart).reverse(), [report, visibleStart]);
  useLayoutEffect(() => {
    const gameId = useGameStore.getState().snapshot?.gameId;
    if (gameId !== undefined) recordFrameWork(gameId, "reportCommitWait", started);
  });
  // 暂收和应答期间仍会补入条目。逐城结算有时只补中间行，最新行号不变。
  useLayoutEffect(() => {
    if (hidden) return;
    if (anchor.current === null) {
      if (!waiting && failure === null && entries.length > 0) onRead(entries[0].offset);
      return;
    }
    const { list, row, inset } = anchor.current;
    const restore = () => {
      const delta = row.getBoundingClientRect().top - list.getBoundingClientRect().top - inset;
      if (delta !== 0) list.scrollTop += delta;
    };
    // Base UI 重新挂入焦点栈时，Popup 可能还带着 hidden，此时行和视口的矩形都为零。
    const popup = list.closest("[hidden]");
    if (popup === null) return restore();
    const observer = new MutationObserver(() => {
      observer.disconnect();
      restore();
    });
    observer.observe(popup, { attributes: true, attributeFilter: ["hidden"] });
    return () => observer.disconnect();
  }, [hidden, entries, readingStart, onRead, waiting, failure]);

  // 行动方国号 → 玩家色(#495):国号局内唯一(setup-flow 非空校验),开局未定国号的
  // 空串不建键;查不到(无主行为 player=null)条目不出色条,不造假。
  const colorByGuohao = new Map(
    warlords.filter((p) => p.guohao !== "").map((p) => [p.guohao, rgba(playerColor(p.colorIndex))]),
  );

  const loadEarlier = () => {
    const nextStart = Math.max(0, visibleStart - WAR_WINDOW);
    setWindowSize(total - nextStart);
    if (readingStart != null) setReadingStart(nextStart);
    if (nextStart === 0) setExpandedAll(true);
  };

  return (
    <>
      {entries.length === 0 && !waiting && failure === null && (
        // 空态(#768 空态器物化):空白笺+虚线格——「一行小字」退役,一张待墨的
        // 空笺(三道虚线空行)表达「尚无战况」;语义走 role=status,视觉零文字。
        <div className="war-blank" role="status" aria-label="战报尚无条目">
          <i />
          <i />
          <i />
        </div>
      )}
      {entries.length > 0 && (
        <ul
          className="war-list"
          onScroll={(event) => {
            if (hidden || event.currentTarget.closest("[hidden]")) return;
            const reading = event.currentTarget.scrollTop > 0;
            anchor.current = reading ? readingAnchor(event.currentTarget) : null;
            setReadingStart((start) => (reading ? (start ?? visibleStart) : null));
          }}
        >
          {entries.map((e, i) => {
            const actorColor = e.player ? colorByGuohao.get(e.player) : undefined;
            const roundHead = i === 0 || entries[i - 1].round !== e.round;
            return (
              <li key={e.offset} className="war-item" data-round-start={roundHead || undefined}>
                {actorColor && (
                  <i className="war-color" aria-hidden="true" style={{ background: actorColor }} />
                )}
                <span className="war-round">{roundHead ? `第 ${e.round} 轮` : ""}</span>
                <span className="war-brief">
                  {e.brief}
                  {e.protection && (
                    <span className="block text-paper-dim">
                      {e.protection.burning !== null &&
                        `剩余 ${e.protection.burning.marks} 枚火焰标记，${cityBurnTurnsRemaining(e.protection.burning.progress)} 个实际回合后结算 · `}
                      第 {e.protection.readyRound} 轮可再次保城
                    </span>
                  )}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      <footer className="war-footer">
        {failure !== null ? (
          <div role="alert">
            {failure.message}
            <Button className="note-btn" onClick={failure.retry}>
              重试
            </Button>
          </div>
        ) : (
          waiting && <InkBreathe title="正在读取战报" />
        )}
        {visibleStart > 0 && (
          <Button data-testid={TESTIDS.logEarlier} onClick={loadEarlier} className="note-btn">
            加载更早
          </Button>
        )}
        <DialogClose className="note-btn">返回设置</DialogClose>
      </footer>
    </>
  );
}
