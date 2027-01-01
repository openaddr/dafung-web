import type { SeatBoard } from "@dafung/core/protocol/seat-queries";
import type { SeatSnapshot } from "@dafung/core/protocol/seat-record";
import type { CitySettlementReadout } from "./city-settlement";
import { settlementCash } from "./settlement-reading";
import type { PublicAction, PublicActionGroup } from "./public-actions";
import { orderedCashReceipts, skillPayment, type PaymentEvent } from "./skill-income";
import { activeSkillById } from "@dafung/core/engine/skills";

type Row = CitySettlementReadout[number];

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
  group: PublicActionGroup,
  action: PublicAction,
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
  const paidRows = new Map<PaymentEvent, Row>();
  for (const row of receipts) if (row.payment) paidRows.set(row.payment, row);
  const card = source.kind === "jinnang" ? `${actor} · ${source.cardId}` : null;
  // 识破、反识破与原计共用行动号。处变不惊随各自的宣布触发，原计结算仍归原出牌人。
  let announced = card;
  for (const [row, part] of orderedCashReceipts(receipts)) {
    switch (row.kind) {
      case "notice": {
        if (row.response?.kind === "played")
          announced = `${name(row.response.seat)} · ${row.response.cardId}`;
        if (group.kind === "opening" && row.seat === seat) {
          // 建都不派发通用改银。开局回执的 id 即公开日志行号，落印前不展示。
          const { amount } = log[row.id];
          const { capitalIndex, isBankrupt } = board.seats[seat];
          if (amount !== undefined && (capitalIndex >= 0 || isBankrupt))
            add(row, amount, "建都", row.text, capitalIndex >= 0 ? capitalIndex : undefined);
          break;
        }
        if (row.seat !== seat || row.figure?.kind !== "money") break;
        const { amount } = row.figure;
        if (row.cashReason === "skill") {
          if (!row.trigger) throw new Error("技能收支缺少同席触发回执");
          const { name: skill, tileIndex, moment, gain } = row.trigger;
          if (moment === "JinnangAnnounced") {
            if (announced === null) throw new Error(`${skill}缺少指定本席的锦囊`);
            add(row, amount, skill, announced);
            break;
          }
          const paid = skillPayment(row.trigger);
          const payment = paid && paidRows.get(paid);
          if (paid && !payment) throw new Error(`${skill}缺少本次行动的付款明细`);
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
          else if (gain?.transfer?.kind === "treasureStolen")
            add(
              row,
              amount,
              skill,
              `${name(gain.seat)}从${name(gain.transfer.victimSeat)}窃得${gain.treasure.name}`,
            );
          else if (gain?.prizeNumber !== undefined)
            add(
              row,
              amount,
              skill,
              `${name(gain.seat)}领取竞赛珍宝 · 第 ${gain.prizeNumber} 件${gain.treasure.name}`,
            );
          else if (gain && action.exploration)
            add(
              row,
              amount,
              skill,
              `${name(gain.seat)}在${action.exploration.cityName}探得${gain.treasure.name}`,
              action.exploration.tileIndex,
            );
          else if (tileIndex !== undefined)
            add(row, amount, skill, `${actor}经过${board.cities[tileIndex].tile.name}`, tileIndex);
          else if (moment === "DieRolled" && action.march)
            add(row, amount, skill, `${actor}掷 ${action.march.die} 点`);
          else if (moment === "TurnStart" && group.seat !== undefined)
            add(row, amount, skill, `${name(group.seat)}回合开始`);
          else add(row, amount, skill, card ?? `触发「${skill}」`);
        } else if (row.cashReason === "levyAll" && source.kind === "jinnang") {
          const payments = receipts.filter(
            (item) => item.kind === "notice" && item.cashReason === "levyAll",
          );
          add(row, amount, source.cardId, `${actor} · ${source.cardId}`, undefined, payments);
        } else add(row, amount, row.title, row.text, row.soldCity);
        break;
      }
      case "city": {
        const payment = row.cash[part];
        if (payment.seat !== seat) break;
        const origin =
          row.origin === "burning" && row.actorSeat !== null
            ? `${name(row.actorSeat)}施火 · 燃烧到期`
            : source.kind === "jinnang"
              ? `${actor} · ${source.cardId}`
              : source.kind === "skill"
                ? `${actor} · ${activeSkillById(source.skillId).name}`
                : row.change;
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
        break;
      }
      case "landingCash":
        if (row.seat === seat)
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
      case "bankruptcy": {
        const paid = settlementCash(row).find((payment) => payment.seat === seat);
        if (!paid) break;
        if (row.kind === "bankruptcy") add(row, paid.amount, "清偿", name(seat), undefined, [row]);
        else
          add(
            row,
            paid.amount,
            `${row.buyerSeat === seat ? `向${name(row.sellerSeat)}买入` : `卖给${name(row.buyerSeat)}`} · ${row.treasure.name}`,
            `${name(row.buyerSeat)}向${name(row.sellerSeat)}购买${row.treasure.name}`,
            row.arrival?.tileIndex,
            [row],
          );
        break;
      }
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
    }
  }
  // 认破产时没有珍宝成交。债主只收实际余银，零余额不列一笔假收支。
  const sweep = action.bankruptcy;
  if (sweep) {
    const payment = settlementCash(sweep).find((entry) => entry.seat === seat);
    if (!payment) return rows;
    const destination = sweep.creditorSeat === null ? "银行" : name(sweep.creditorSeat);
    add(
      receipts.at(-1)!,
      payment.amount,
      "破产清算",
      `${name(sweep.seat)}余银转给${destination}`,
      action.visit?.tileIndex,
    );
  }
  return rows;
}
