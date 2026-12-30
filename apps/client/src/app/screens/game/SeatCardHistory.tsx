// 组件收口：沿用玩家详情的页签与滚动区，公开记录断档时用 Base UI Button 重试。
import { Button } from "@base-ui/react/button";
import { useContext, useMemo } from "react";
import type { SeatBoard } from "@dafung/core/protocol/seat-queries";
import { waitingForTurn, type PublicActionGroup } from "@app/fx/public-actions";
import { seatCardEntries } from "@app/fx/seat-card-history";
import { InkBreathe, SealEmpty } from "@app/screens/shared/ArtifactEmpty";
import { CityInspectionContext } from "./city-inspection";
import { CitySettlementPanel } from "./CitySettlementPanel";
import { TESTIDS } from "./testids";

export function SeatCardHistory({
  seat,
  board,
  groups,
}: {
  seat: number;
  board: SeatBoard;
  groups: readonly PublicActionGroup[];
}) {
  const inspection = useContext(CityInspectionContext);
  if (!inspection) throw new Error("玩家用牌缺少本局公开记录");
  const { turn, log, logFailure } = inspection;
  const entries = useMemo(
    () => seatCardEntries(seat, board.seats, groups, turn),
    [seat, board.seats, groups, turn],
  );
  const waiting = waitingForTurn(groups, log, turn);
  return (
    <section
      aria-label={`${board.seats[seat].guohao}的近期公开用牌`}
      className="zl-cards"
      data-testid={TESTIDS.seatCardHistory}
    >
      <p>最近五个实际回合 · 识破、过河拆桥、制衡</p>
      {entries.map(({ id, turn, targets, owners, receipts }) => (
        <article key={id}>
          <h3>
            第 {turn} 回合
            {targets && (
              <span>
                目标 {targets}
                {owners && `（${owners}）`}
              </span>
            )}
          </h3>
          <CitySettlementPanel readout={receipts} seatBoard={board} />
        </article>
      ))}
      {logFailure ? (
        <div role="alert">
          {logFailure.message}
          <Button className="note-btn" onClick={logFailure.retry}>
            重试
          </Button>
        </div>
      ) : waiting ? (
        <InkBreathe title="正在同步用牌记录" />
      ) : (
        entries.length === 0 && (
          <div className="zl-empty">
            <SealEmpty char="牌" title="暂无相关用牌" note="暂无相关用牌" />
          </div>
        )
      )}
    </section>
  );
}
