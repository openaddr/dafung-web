import type { SeatBoard } from "@dafung/core/protocol/seat-queries";
import type { SeatSnapshot } from "@dafung/core/protocol/seat-record";
import type { CitySettlementReadout } from "./city-settlement";
import type { BroadcastAction, BroadcastGroup } from "./recent-broadcast";
import type { SeatChange, CapitalSupply } from "./presentation";
import { activeSkillById } from "@dafung/core/engine/skills";

type Row = CitySettlementReadout[number];

/** 横征可逐席触发渔利，按最近的实付查。托管交割先有成交行，银行债则在渔利之后才发布清偿。 */
function triggeringPayment(receipts: CitySettlementReadout, index: number) {
  for (let i = index - 1; i >= 0; i--) {
    const item = receipts[i];
    if (
      (item.kind === "trade" && item.price > 0) ||
      (item.kind === "landingCash" && item.reason === "stock" && item.amount < 0) ||
      (item.kind === "notice" &&
        item.cashReason === "levyAll" &&
        item.figure?.kind === "money" &&
        item.figure.amount < 0) ||
      (item.kind === "city" &&
        item.cash.some((pay) => pay.kind === "capitalLoss" && pay.amount < 0))
    )
      return item;
  }
  for (let i = index + 1; i < receipts.length; i++) {
    const item = receipts[i];
    if (item.kind === "bankruptcy" && item.amountPaid > 0) return item;
  }
  throw new Error("渔利缺少触发失银的回执");
}

export interface CashEntry {
  id: string;
  actionId: number;
  round: number;
  turn: number;
  reason: string;
  amount: number;
  city?: number;
  detail: string;
  receipts: CitySettlementReadout;
}

/** 只从已经揭晓的回执取每笔实收实付。城池归属和交易双方都用当时的座次。 */
export function seatCashEntries(
  seat: number,
  board: SeatBoard,
  group: BroadcastGroup,
  action: BroadcastAction,
  pending: readonly SeatChange[],
  supplies: readonly CapitalSupply[],
  log: SeatSnapshot["log"],
) {
  const rows: CashEntry[] = [];
  const name = (index: number) => board.seats[index].guohao;
  const { source, receipts } = action;
  const actor = source.seat === null ? "" : name(source.seat);
  function add(
    row: Row,
    amount: number,
    reason: string,
    detail: string,
    city?: number,
    facts: CitySettlementReadout = [],
    part = 0,
  ) {
    if (amount === 0) return;
    rows.push({
      id: `${action.id}/${row.id}/${part}`,
      actionId: action.id,
      round: group.round,
      turn: row.turn,
      reason,
      detail,
      amount,
      city,
      receipts: facts,
    });
  }
  for (const [i, row] of receipts.entries()) {
    switch (row.kind) {
      case "notice": {
        if (group.kind === "opening" && row.seat === seat) {
          // 建都不派发通用改银。开局回执的 id 即公开日志行号，落印前不展示。
          const { amount } = log[row.id];
          const { capitalIndex, isBankrupt } = board.seats[seat];
          if (amount !== undefined && (capitalIndex >= 0 || isBankrupt))
            add(row, amount, "建都", row.text, capitalIndex >= 0 ? capitalIndex : undefined);
          break;
        }
        if (row.seat !== seat || row.figure?.kind !== "money") break;
        if (pending.some(({ seq }) => seq === row.seq)) break;
        const { amount } = row.figure;
        if (row.cashReason === "skill") {
          const next = receipts[i + 1];
          if (next?.kind !== "notice" || next.seat !== seat || !next.trigger)
            throw new Error("技能收支缺少同席触发回执");
          const { name: skill, tileIndex, moment } = next.trigger;
          const card = source.kind === "jinnang" ? `${actor} · ${source.cardId}` : null;
          const payment =
            moment === "CashLost"
              ? triggeringPayment(receipts, i)
              : moment === "TreasureGained"
                ? receipts.find((item) => item.kind === "trade")
                : undefined;
          if (payment?.kind === "trade")
            add(
              row,
              amount,
              skill,
              `${name(payment.buyerSeat)}购得${payment.treasure.name}`,
              payment.arrival?.tileIndex,
              [payment],
            );
          else if (payment?.kind === "landingCash")
            add(row, amount, skill, "商市行情", undefined, [payment]);
          else if (payment?.kind === "notice" && card)
            add(row, amount, skill, card, undefined, [payment]);
          else if (payment?.kind === "city")
            add(row, amount, skill, card ?? payment.change, payment.tileIndex, [payment]);
          else if (payment?.kind === "bankruptcy")
            add(row, amount, skill, "银行清偿", undefined, [payment]);
          else if (tileIndex !== undefined)
            add(row, amount, skill, `${actor}经过${board.cities[tileIndex].tile.name}`, tileIndex);
          else if (moment === "DieRolled" && action.march)
            add(row, amount, skill, `${actor}掷 ${action.march.die} 点`);
          else if (moment === "TurnStart" && group.seat !== undefined)
            add(row, amount, skill, `${name(group.seat)}回合开始`);
          else add(row, amount, skill, card ?? next.title);
        } else if (row.cashReason === "levyAll" && source.kind === "jinnang") {
          const payments = receipts.filter(
            (item) => item.kind === "notice" && item.cashReason === "levyAll",
          );
          add(row, amount, source.cardId, `${actor} · ${source.cardId}`, undefined, payments);
        } else add(row, amount, row.title, row.text, row.soldCity);
        break;
      }
      case "city": {
        if (
          pending.some(
            ({ purchase }) =>
              purchase?.propertyId === board.cities[row.tileIndex].property.id &&
              purchase.turn === row.turn,
          )
        )
          break;
        const origin =
          row.origin === "burning" && row.actorSeat !== null
            ? `${name(row.actorSeat)}施火 · 燃烧到期`
            : source.kind === "jinnang"
              ? `${actor} · ${source.cardId}`
              : source.kind === "skill"
                ? `${actor} · ${activeSkillById(source.skillId).name}`
                : row.change;
        for (const [part, payment] of row.cash.entries()) {
          if (payment.seat !== seat) continue;
          const label = {
            purchase: "购地",
            damage: "即时奖励",
            conquest: "攻陷奖励",
            pool: "结算分池",
            expansion: "开疆拓土",
            capitalLoss: "都城失银",
          }[payment.kind];
          const owner = row.damage?.seat;
          add(
            row,
            payment.amount,
            label,
            owner == null ? origin : `${origin} · ${name(owner)}守城`,
            row.tileIndex,
            [row],
            part,
          );
        }
        break;
      }
      case "landingCash":
        if (row.seat === seat && !supplies.some((s) => s.seat === seat && s.turn === row.turn))
          add(
            row,
            row.amount,
            row.reason === "supply" ? "都城补给" : "商市行情",
            name(seat),
            row.arrival?.tileIndex,
            [row],
          );
        break;
      case "trade":
        if (row.buyerSeat === seat || row.sellerSeat === seat)
          add(
            row,
            row.buyerSeat === seat ? -row.price : row.price,
            `${row.buyerSeat === seat ? `向${name(row.sellerSeat)}买入` : `卖给${name(row.buyerSeat)}`} · ${row.treasure.name}`,
            `${name(row.buyerSeat)}向${name(row.sellerSeat)}购买${row.treasure.name}`,
            row.arrival?.tileIndex,
            [row],
          );
        break;
      case "round": {
        const cash = row.cash.filter((payment) => payment.seat === seat);
        if (cash.length)
          add(
            row,
            cash.reduce((sum, payment) => sum + payment.amount, 0),
            "守城收益",
            `第 ${row.number} 轮结算`,
            cash.length === 1 ? cash[0].tileIndex : undefined,
            [{ ...row, cash }],
          );
        break;
      }
      case "bankruptcy":
        if (row.seat === seat && !receipts.some((item) => item.kind === "trade"))
          add(row, -row.amountPaid, "清偿", name(seat), undefined, [row]);
        break;
    }
  }
  // 认破产时没有珍宝成交。债主只收实际余银，零余额不列一笔假收支。
  const sweep = action.bankruptcy;
  if (sweep && (sweep.seat === seat || sweep.creditorSeat === seat)) {
    const destination = sweep.creditorSeat === null ? "银行" : name(sweep.creditorSeat);
    add(
      receipts.at(-1)!,
      sweep.seat === seat ? -sweep.sweptCash : sweep.sweptCash,
      "破产清算",
      `${name(sweep.seat)}余银转给${destination}`,
      action.visit?.tileIndex,
    );
  }
  return rows;
}
