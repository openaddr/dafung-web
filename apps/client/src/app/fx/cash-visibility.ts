import type { SeatPlayer } from "@dafung/core/protocol/seat-record";
import type { CitySettlementReadout } from "./city-settlement";
import { settlementCash } from "./settlement-reading";
import type { StrikePlayback } from "./city-strike";
import type { PublicAction, PublicActionGroup } from "./public-actions";
import type { ActionProgress, CapitalSupply, SeatChange } from "./presentation";
import { revealedCityAction } from "./city-damage-history";

interface CashPlayback {
  playback: StrikePlayback;
  progress: ActionProgress | null;
  changes: readonly SeatChange[];
  supplies: readonly CapitalSupply[];
}

type HoldCash = (
  seat: number,
  amount: number,
  receipt: CitySettlementReadout[number] | null,
) => void;

function visibleCashAction(
  action: PublicAction,
  { playback, progress, changes, supplies }: CashPlayback,
) {
  const shown = revealedCityAction(action, playback, progress, changes);
  if (!shown) return null;
  const { income } = playback;
  if (income && !income.complete) {
    const row = action.receipts.find((row) => row.kind === "round" && row.number === income.round);
    if (row?.kind === "round" && !shown.receipts.includes(row)) {
      // 查过本轮的一部分，下一批只等尚未揭晓的城。每城每轮只结算一次。
      const paid = row.cash.findIndex(({ tileIndex }) => tileIndex === income.throughTile);
      if (paid < 0) throw new Error("已揭晓的守城收益缺少末城");
      return {
        ...shown,
        receipts: [
          ...shown.receipts,
          { ...row, complete: false, cash: row.cash.slice(0, paid + 1) },
        ],
      };
    }
  }
  const receipts = shown.receipts.filter((row) => {
    if (row.kind === "landingCash" && row.reason === "supply")
      return !supplies.some((item) => item.seat === row.seat && item.turn === row.turn);
    if (row.kind !== "notice" || row.figure?.kind !== "money") return true;
    return !changes.some(({ seq }) => seq === row.seq);
  });
  return receipts.length === shown.receipts.length ? shown : { ...shown, receipts };
}

/** 从副本中排除尚未公开的实付与实收。城损可只揭晓扣款，守城收益可跨批。
 * 同席同额也按原行动的回执行号区分，不用当前余额猜测哪一笔已经到账。 */
function pendingCash(action: PublicAction, shown: PublicAction | null, hold: HoldCash) {
  const visible: CitySettlementReadout = shown === null ? [] : shown.receipts;
  const pendingCitySeats = new Set<number>();
  for (const row of action.receipts) {
    const paid = visible.find((entry) => entry.id === row.id);
    if (paid === row) continue;
    if (row.kind === "city" || row.kind === "round") {
      const released = paid?.kind === "city" || paid?.kind === "round" ? paid.cash : [];
      for (const item of row.cash) {
        // 连营先得奖再误伤己都时，保旗只报实扣。余额按原城序等前一笔到账，一起显示净额。
        const wait = row.kind === "city" && pendingCitySeats.has(item.seat);
        if (!wait && released.some((entry) => entry === item)) continue;
        if (row.kind === "city") pendingCitySeats.add(item.seat);
        hold(item.seat, item.amount, row);
      }
    } else if (!paid) {
      switch (row.kind) {
        case "notice":
          if (row.figure?.kind === "money" && row.seat !== null)
            hold(row.seat, row.figure.amount, row);
          break;
        case "landingCash":
          hold(row.seat, row.amount, row);
          break;
        case "trade":
        case "bankruptcy":
          for (const { seat, amount } of settlementCash(row)) hold(seat, amount, row);
          break;
      }
    }
  }
  const sweep = action.bankruptcy;
  if (sweep && !shown?.bankruptcy)
    for (const { seat, amount } of settlementCash(sweep)) hold(seat, amount, null);
}

/** 余额、待结算和明细只读这一份揭晓结果。即使同席收支正好相抵，仍保留待结算状态。 */
export function readCashVisibility(
  groups: readonly PublicActionGroup[],
  players: readonly Pick<SeatPlayer, "cash">[],
  state: CashPlayback,
) {
  const heldBalances = new Map<number, number>();
  const pendingCashRounds = new Set<number>();
  let prizeCashPending = false;
  if (
    !state.progress &&
    !state.playback.pending.length &&
    !state.changes.length &&
    !state.supplies.length
  )
    return { groups, heldBalances, pendingCashRounds, prizeCashPending };
  const visible = groups.map((group) => {
    const hold: HoldCash = (seat, amount, receipt) => {
      if (amount === 0) return;
      const current = heldBalances.get(seat);
      heldBalances.set(seat, (current === undefined ? players[seat].cash : current) - amount);
      // 实际回合内的收付与守城收益在锁榜前结算。领奖和其触发的技能只改变余额。
      if (group.kind === "turn" || receipt?.kind === "round") pendingCashRounds.add(group.round);
      if (receipt?.kind === "notice" && receipt.cashReason === "contest-prize")
        prizeCashPending = true;
    };
    const actions: PublicAction[] = [];
    for (const action of group.actions) {
      const shown = visibleCashAction(action, state);
      if (shown !== action) pendingCash(action, shown, hold);
      if (shown) actions.push(shown);
    }
    return { ...group, actions };
  });
  return { groups: visible, heldBalances, pendingCashRounds, prizeCashPending };
}
