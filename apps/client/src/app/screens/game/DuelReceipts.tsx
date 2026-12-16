import { getController } from "@app/controllers/registry";
import { AwaitingDuel } from "@app/fx/DuelSignsOverlay";
import { useFxStore } from "@app/fx/fxStore";
import type { MatchStatistics } from "@dafung/core/engine/match-statistics";
import { pindianValue, type PindianRoll } from "@dafung/core/engine/pindian";
import type { SeatBoard } from "@dafung/core/protocol/seat-queries";
import { useMemo } from "react";
import { createPortal } from "react-dom";
import { useStore } from "zustand";
import { pindianPoints } from "./TreasureExploration";

/** 活窗及重连按已公开的拼点记录还原留在幕上的签。播报中各次重掷由新到旧排列。 */
export function LiveDuel({ board, rolls }: { board: SeatBoard; rolls?: readonly PindianRoll[] }) {
  const controller = getController();
  if (controller === null) throw new Error("决胜拼点缺少当前对局");
  const groups = useStore(controller.broadcasts);
  const pending = useFxStore((s) => s.pendingDuels);
  const ties = useMemo(() => {
    // 与播报按同一批原骰的身份揭晓，连平时不以点数猜测轮次。
    const hidden = new Set(pending.map(({ forVictory }) => forVictory!.rolls));
    const duels: MatchStatistics["duels"] = [];
    for (const { actions } of groups)
      for (const { duel } of actions)
        if (duel?.winnerSeat === null && !hidden.has(duel.sides)) duels.push(duel);
    return duels.reverse();
  }, [groups, pending]);
  if (rolls === undefined)
    return ties.length > 0
      ? createPortal(
          <div className="duel-history">
            <DuelReceipts board={board} duels={ties} />
          </div>,
          document.body,
        )
      : null;
  return (
    <div className="duel-live">
      <AwaitingDuel rolls={rolls} board={board} ties={ties} />
      <DuelReceipts board={board} duels={ties} />
    </div>
  );
}

export function DuelReceipts({
  board,
  duels,
}: {
  board: SeatBoard;
  duels: MatchStatistics["duels"];
}) {
  if (duels.length === 0) return null;
  return (
    <ol className="duel-receipts" aria-label="决胜拼点记录" reversed>
      {[...duels].reverse().map((duel, index) => {
        const attempt = duels.length - index;
        const tied = duel.winnerSeat === null;
        const highest = Math.max(...duel.sides.map(({ roll, bonus }) => pindianValue(roll, bonus)));
        return (
          <li key={attempt}>
            <span>第 {attempt} 次</span>
            {tied && <span className="duel-tie">平</span>}
            {duel.sides.map(({ seat, roll, bonus }) => {
              const leading = tied
                ? pindianValue(roll, bonus) === highest
                : seat === duel.winnerSeat;
              return (
                <span key={seat} data-leading={leading}>
                  {board.seats[seat].guohao} {pindianPoints(roll, bonus)}
                  {leading && <span className="sr-only">{tied ? "，重掷" : "，获胜"}</span>}
                </span>
              );
            })}
          </li>
        );
      })}
    </ol>
  );
}
