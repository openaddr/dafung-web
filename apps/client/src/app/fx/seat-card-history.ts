import type { SeatBoard } from "@dafung/core/protocol/seat-queries";
import { JINNANG_VERDICT } from "./broadcast-notice";
import { actionCounterChain, counterReadout } from "./counter-chain";
import { exchangeDiscard } from "./hand-draw";
import { liveTurnGroups, type PublicActionGroup } from "./public-actions";

/** 与收支共读已揭晓的实时组。识破按宣布时的目标查找，不从当前城主、手牌或应答推断。 */
export function seatCardEntries(
  seat: number,
  seats: SeatBoard["seats"],
  groups: readonly PublicActionGroup[],
  turn: number,
) {
  const { turns } = liveTurnGroups(groups, turn);
  const entries = [];
  for (const group of turns) {
    for (const action of group.actions) {
      const { source, draw } = action;
      const chain = actionCounterChain(action);
      if (chain) {
        if (
          chain.root.seat !== seat &&
          !chain.targetSeats.includes(seat) &&
          !chain.links.some(({ card }) => card.seat === seat)
        )
          continue;
      } else if (source.kind === "jinnang") {
        // 没有识破时只收过河拆桥的结算。无牌可弃也有回执，原计落空则只有上面的识破链。
        const related = action.receipts.some(
          (row) =>
            row.kind === "notice" &&
            row.outcome?.kind === "dismantle" &&
            (source.seat === seat || row.seat === seat),
        );
        if (!related) continue;
      } else if (source.seat !== seat || !exchangeDiscard(action)) continue;

      const owners =
        chain && action.declaredTargets?.kind === "city"
          ? chain.targetSeats.map((owner) => seats[owner].guohao).join("、")
          : null;
      const receipts = counterReadout(action, seats).map((row) => {
        if (row.kind !== "notice") return row;
        // 前一行已读出识破指向，末行只留原计判词和免去的效果。
        if (row.response?.kind === "voided" && row.response.result.kind === "whole") {
          const verdict = JINNANG_VERDICT[row.response.result.verdict];
          return { ...row, text: row.prevented ? `${verdict} · ${row.prevented}` : verdict };
        }
        if (draw?.origin === "exchange" && row.seq === draw.seq)
          return { ...row, text: `换入 ${draw.count} 张锦囊` };
        return row;
      });
      entries.push({ id: action.id, turn: group.turn, targets: action.targets, owners, receipts });
    }
  }
  return entries;
}
