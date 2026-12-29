// 组件收口：按笔查原行动和城池用 Base UI Button，子窗沿用对局的 Dialog 与 ScrollArea。
import { Button } from "@base-ui/react/button";
import { useContext, useLayoutEffect, useMemo, useState } from "react";
import type { SeatBoard } from "@dafung/core/protocol/seat-queries";
import { Dialog, DialogContent, DialogTitle } from "@app/components/ui/dialog";
import { ScrollArea } from "@app/components/ui/scroll-area";
import { useFxStore } from "@app/fx/fxStore";
import { visibleBroadcast, visibleStrikeAction } from "@app/fx/recent-broadcast";
import { seatCashEntries, type CashEntry } from "@app/fx/seat-cash-history";
import { DialogPeekInspection } from "@app/hooks/dialog-stack";
import { RoundClose } from "@app/screens/shared/RoundClose";
import type { useBroadcastHistory } from "./broadcast-reading";
import { CityInspectionContext } from "./city-inspection";
import { CityQuickLookDialog } from "./CityQuickLook";
import { CitySettlementPanel, signedMoney } from "./CitySettlementPanel";
import { TESTIDS } from "./testids";

interface Lookup {
  board: SeatBoard;
  round: number;
  onInspectCity: (tileIndex: number) => void;
}

function Amount({ amount }: { amount: number }) {
  return (
    <strong className={amount > 0 ? "text-attr-cash" : "text-danger"}>{signedMoney(amount)}</strong>
  );
}

function CashAction({
  entry,
  board,
  round,
  onInspectCity,
  onClose,
}: Lookup & { entry: CashEntry; onClose: () => void }) {
  const [city, setCity] = useState<number | null>(null);
  const income = entry.receipts.find((row) => row.kind === "round");
  const cities = income
    ? income.cash.map(({ tileIndex }) => tileIndex)
    : entry.city === undefined
      ? []
      : [entry.city];
  return (
    <DialogPeekInspection.Provider value={onClose}>
      <Dialog open onOpenChange={(open) => !open && onClose()}>
        <DialogContent
          className="city-quick-dialog"
          data-testid={TESTIDS.cashAction}
          initialFocus={false}
        >
          <header className="zl-head">
            <DialogTitle className="zl-title">{entry.reason}</DialogTitle>
            <Amount amount={entry.amount} />
          </header>
          <RoundClose />
          <ScrollArea className="city-quick-dialog-body">
            <p>
              {entry.turn === 0 ? "开局" : `第 ${entry.round} 轮 · 第 ${entry.turn} 回合`} ·{" "}
              {entry.detail}
            </p>
            {entry.receipts.length > 0 && (
              <CitySettlementPanel readout={entry.receipts} seatBoard={board} />
            )}
            {cities.map((tile) => (
              <Button
                key={tile}
                type="button"
                className="note-btn zl-cash-city"
                aria-haspopup="dialog"
                onClick={() => {
                  onInspectCity(tile);
                  setCity(tile);
                }}
              >
                查看{board.cities[tile].tile.name}
              </Button>
            ))}
          </ScrollArea>
          {city !== null && (
            <CityQuickLookDialog
              returnTo="收支明细"
              city={board.cities[city]}
              seats={board.seats}
              round={round}
              onClose={() => setCity(null)}
            />
          )}
        </DialogContent>
      </Dialog>
    </DialogPeekInspection.Provider>
  );
}

export function SeatCashLedger({
  seat,
  board,
  round,
  history,
  onInspectCity,
}: Lookup & {
  seat: number;
  history: ReturnType<typeof useBroadcastHistory>["history"];
}) {
  const inspection = useContext(CityInspectionContext);
  if (!inspection) throw new Error("玩家收支缺少本局公开记录");
  const { groups, turn, playback, progress, logFailure, log } = inspection;
  const pending = useFxStore((s) => s.pendingSeatChanges);
  const supplies = useFxStore((s) => s.pendingSupplies);
  const [selected, setSelected] = useState<string | null>(null);
  const { firstTurn, waiting, loadEarlier, hasMore } = history;
  const failure =
    logFailure ??
    (history.failure === undefined ? null : { message: history.failure, retry: loadEarlier });
  // 六席、八席默认多取一页，至少跨过一圈座次。更早的公开记录按需接到末端。
  useLayoutEffect(() => {
    if (!failure && !waiting && hasMore && turn - firstTurn + 1 < board.seats.length) loadEarlier();
  }, [failure, waiting, hasMore, turn, firstTurn, board.seats.length, loadEarlier]);

  const entries = useMemo(() => {
    const seen = new Set<string>();
    const rows: CashEntry[] = [];
    for (const group of visibleBroadcast(groups.concat(history.groups), progress)) {
      if (seen.has(group.id)) continue;
      seen.add(group.id);
      for (const action of group.actions) {
        const visible = visibleStrikeAction(action, playback, progress?.seq);
        rows.push(...seatCashEntries(seat, board, group, visible, pending, supplies, log));
      }
    }
    return rows.sort((a, b) => b.turn - a.turn || a.actionId - b.actionId);
  }, [groups, history.groups, progress, playback, pending, supplies, seat, board, log]);
  const current = entries.find((entry) => entry.id === selected);
  return (
    <section aria-label="近期收支" data-testid={TESTIDS.cashLedger} className="zl-cash-ledger">
      {turn > 0 && (
        <p>{firstTurn === 1 ? `开局至第 ${turn} 回合` : `第 ${firstTurn} 至 ${turn} 回合`}</p>
      )}
      {entries.length === 0 && !failure && !waiting && <p>暂无收支</p>}
      {entries.map((entry) => (
        <Button
          key={entry.id}
          type="button"
          className="zl-payment"
          aria-haspopup="dialog"
          onClick={() => setSelected(entry.id)}
        >
          <span>{entry.turn === 0 ? "开局" : `第 ${entry.turn} 回合`}</span>
          <span>
            {entry.reason}
            {entry.city !== undefined && ` · ${board.cities[entry.city].tile.name}`}
          </span>
          <Amount amount={entry.amount} />
        </Button>
      ))}
      {failure ? (
        <div role="alert">
          {failure.message}
          <Button className="note-btn" onClick={failure.retry}>
            重试
          </Button>
        </div>
      ) : waiting ? (
        <p role="status">正在同步收支…</p>
      ) : (
        hasMore && (
          <Button className="note-btn" onClick={loadEarlier}>
            加载更早
          </Button>
        )
      )}
      {current && (
        <CashAction
          entry={current}
          board={board}
          round={round}
          onInspectCity={onInspectCity}
          onClose={() => setSelected(null)}
        />
      )}
    </section>
  );
}
