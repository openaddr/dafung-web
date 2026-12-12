import { getController } from "@app/controllers/registry";
import type { MatchStatistics } from "@dafung/core/engine/match-statistics";
import { pindianValue } from "@dafung/core/engine/pindian";
import type { SeatBoard } from "@dafung/core/protocol/seat-queries";
import { useStore } from "zustand";
import { pindianPoints } from "./TreasureExploration";

/** 新窗在上方亮出原骰，下面留上一轮已公开的判词。 */
export function LatestDuelReceipt({ board }: { board: SeatBoard }) {
  const controller = getController();
  if (controller === null) throw new Error("决胜拼点缺少当前对局");
  const groups = useStore(controller.broadcasts);
  for (const { actions } of groups)
    for (const { duel } of actions)
      if (duel !== null) return <DuelReceipts board={board} duels={[duel]} />;
  return null;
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
    <ol className="duel-receipts" aria-label="决胜拼点记录">
      {[...duels].reverse().map((duel, index) => {
        const highest = Math.max(...duel.sides.map(({ roll, bonus }) => pindianValue(roll, bonus)));
        return (
          <li key={index}>
            {duel.winnerSeat === null && <span className="duel-tie">平</span>}
            {duel.sides.map(({ seat, roll, bonus }) => {
              const leading = pindianValue(roll, bonus) === highest;
              const points = `${board.seats[seat].guohao} ${pindianPoints(roll, bonus)}`;
              return (
                <span
                  key={seat}
                  data-leading={leading}
                  aria-label={leading ? `${points}，领先` : points}
                >
                  {points}
                </span>
              );
            })}
          </li>
        );
      })}
    </ol>
  );
}
