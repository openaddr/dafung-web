import type { SeatPlayer } from "@dafung/core/protocol/seat-record";
import type { CitySettlementReadout, CitySettlementRow } from "./city-settlement";
import { settlementCash } from "./settlement-reading";
import type { StrikePlayback } from "./city-strike";
import type { PublicAction, PublicActionGroup } from "./public-actions";
import type { ActionProgress, CapitalSupply, SeatChange } from "./presentation";
import { revealedCityAction } from "./city-damage-history";

export interface CashPlayback {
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

/** 同一笔交易的两端一起入账。变卖、技能和竞赛奖金只取实收行。 */
export function receiptCash(row: CitySettlementReadout[number]) {
  switch (row.kind) {
    case "city":
    case "round":
      return row.cash;
    case "notice":
      return row.figure?.kind === "money" && row.seat !== null
        ? [{ seat: row.seat, amount: row.figure.amount }]
        : [];
    case "landingCash":
      return [row];
    case "trade":
    case "bankruptcy":
      return settlementCash(row);
  }
}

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
    // 都城失守先扣银、再派渔利，最后分池。合并揭晓城池奖励时不能继续扣回此前的技能实收。
    const payment = row.trigger?.loss?.payment;
    if (payment?.kind === "cashChanged" && payment.cityCashLoss)
      return shown.receipts.some(
        (city) =>
          city.kind === "city" &&
          city.payment === payment &&
          city.cash.some((item) => item.kind === "capitalLoss"),
      );
    return !changes.some(({ seq }) => seq === row.seq);
  });
  return receipts.length === shown.receipts.length ? shown : { ...shown, receipts };
}

/** 从副本中排除尚未公开的实付与实收。城损可只揭晓扣款，守城收益可跨批。
 * 同席同额也按原行动的回执行号区分，不用当前余额猜测哪一笔已经到账。 */
function pendingCash(
  action: PublicAction,
  shown: PublicAction | null,
  hold: HoldCash,
  deferred: Set<CitySettlementRow["cash"][number]>,
) {
  const visible: CitySettlementReadout = shown === null ? [] : shown.receipts;
  const pendingCitySeats = new Set<number>();
  for (const row of action.receipts) {
    const paid = visible.find((entry) => entry.id === row.id);
    if (paid === row) continue;
    if (row.kind === "city" || row.kind === "round") {
      const released = paid?.kind === "city" || paid?.kind === "round" ? paid.cash : [];
      for (const item of row.cash) {
        // 连营先得奖再误伤己都时，保旗只报实扣。余额按原城序等前一笔到账，一起显示净额。
        if (released.some((entry) => entry === item)) {
          if (!("kind" in item) || !pendingCitySeats.has(item.seat)) continue;
          deferred.add(item);
        }
        if (row.kind === "city") pendingCitySeats.add(item.seat);
        hold(item.seat, item.amount, row);
      }
    } else if (!paid) for (const { seat, amount } of receiptCash(row)) hold(seat, amount, row);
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
  const deferred = new Set<CitySettlementRow["cash"][number]>();
  const pendingCashRounds = new Set<number>();
  let prizeCashPending = false;
  if (
    !state.progress &&
    !state.playback.pending.length &&
    !state.changes.length &&
    !state.supplies.length
  )
    return { groups, heldBalances, deferred, pendingCashRounds, prizeCashPending };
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
      if (shown !== action) pendingCash(action, shown, hold, deferred);
      if (shown) actions.push(shown);
    }
    return { ...group, actions };
  });
  return { groups: visible, heldBalances, deferred, pendingCashRounds, prizeCashPending };
}
