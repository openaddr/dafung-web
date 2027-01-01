import { tileIndexOfProperty } from "@dafung/core/engine/board";
import type { BroadcastEvent } from "@dafung/core/engine/broadcast-record";
import { eventSeat } from "@dafung/core/engine/event-tiers";
import type { GameEvent } from "@dafung/core/engine/game-events";
import { skillById } from "@dafung/core/engine/skills";
import type { SeatPresentationState } from "@dafung/core/protocol/seat-record";
import { nextReceiptIndex } from "./settlement-receipt";
import type { PassiveSkillCue } from "./presentation";
import type { treasureTransfers, TreasureGain } from "./treasure-receipts";

type Cash = Extract<GameEvent, { kind: "cashChanged" }>;
type Trigger = Extract<BroadcastEvent, { kind: "skillFired" }>;
export type PaymentEvent = Extract<
  GameEvent,
  { kind: "cashChanged" | "treasureTraded" | "bankruptcySettled" }
>;

/** 付款回执本身标识这一次实扣。同席、同额、同回合也可能发生多次。 */
export interface CashLoss {
  readonly kind: "loss";
  readonly payment: PaymentEvent;
  readonly seat: number;
  readonly guohao: string;
  readonly amount: number;
  readonly tileIndex?: number;
  readonly capital?: string;
}

export interface SkillIncome {
  readonly trigger: Trigger;
  readonly loss?: CashLoss;
  readonly gain?: TreasureGain;
  /** 交易、横征可借用稍后的汇总铜钱。实时队列由原始收入指定技名，不用席位与金额猜测。 */
  cue?: PassiveSkillCue;
}

export type SkillIncomes = ReadonlyMap<Cash, SkillIncome>;

interface PendingSale {
  seat: number | null;
  turn: number;
  pending: { cash: Cash; trigger: Trigger }[];
}

function missingBankSettlement(sale: PendingSale): Error {
  return new Error(`${skillById(sale.pending[0].trigger.skillId).name}缺少银行清偿回执`);
}

function cashLoss(state: SeatPresentationState, payment: PaymentEvent): CashLoss {
  const seat =
    payment.kind === "treasureTraded" ? payment.buyerSeat : eventSeat(state.players, payment);
  const amount =
    payment.kind === "treasureTraded"
      ? payment.price
      : payment.kind === "bankruptcySettled"
        ? payment.amountPaid
        : -payment.delta;
  const loss = { kind: "loss", payment, seat, guohao: state.players[seat].guohao, amount } as const;
  if (payment.kind !== "cashChanged" || !payment.cityCashLoss) return loss;
  const tileIndex = tileIndexOfProperty(state.board, payment.cityCashLoss.propertyId);
  return { ...loss, tileIndex, capital: state.board.at(tileIndex).name };
}

/** 时机同步派发，逐席先落账再报告触发。只让本次连续派发共用同一笔实付。
 * 银行债先变卖、派发，最后发布清偿；托管交割已在派发前公布实际成交。 */
export function collectSkillIncomes(
  state: SeatPresentationState,
  events: readonly BroadcastEvent[],
  transfers: ReturnType<typeof treasureTransfers>,
): SkillIncomes {
  const incomes = new Map<Cash, SkillIncome>();
  let gained: Extract<GameEvent, { kind: "treasureGained" }> | undefined;
  let loss: CashLoss | undefined;
  let sale: PendingSale | undefined;
  for (let i = 0; i < events.length; i++) {
    const event = events[i];
    if (event.kind === "trendContestChanged") continue;
    const item = gained;
    gained = event.kind === "treasureGained" ? event : undefined;
    // 百业兴旺在交割和派发之间给卖家补牌。洗回只在实时批，摸空也写入公开记录。
    if (
      loss?.payment.kind === "treasureTraded" &&
      event.seat === loss.payment.sellerSeat &&
      (event.kind === "jinnangReshuffled" ||
        event.kind === "jinnangExhausted" ||
        (event.kind === "jinnangDrawn" && event.origin === "trend-trade"))
    )
      continue;
    if (event.kind === "cashChanged" && event.reason === "skill" && event.delta > 0) {
      const next = nextReceiptIndex(events, i);
      const trigger = events[next];
      if (
        trigger?.kind === "skillFired" &&
        trigger.seat === event.seat &&
        trigger.turn === event.turn
      ) {
        i = next;
        if (trigger.moment === "CashLost") {
          if (sale && sale.turn === event.turn) sale.pending.push({ cash: event, trigger });
          else if (loss && loss.payment.turn === event.turn) incomes.set(event, { trigger, loss });
          else throw new Error(`${skillById(trigger.skillId).name}缺少触发付款回执`);
          continue;
        }
        if (trigger.moment === "TreasureGained") {
          if (
            !item ||
            item.seat !== event.seat ||
            item.turn !== event.turn ||
            item.round !== event.round
          )
            throw new Error(`${skillById(trigger.skillId).name}缺少得宝回执`);
          const gain = {
            seat: eventSeat(state.players, item),
            treasure: item.treasure,
            transfer: transfers.transferredGains.get(item),
            prizeNumber: transfers.prizeNumbers.get(item),
          };
          incomes.set(event, { trigger, gain });
        } else incomes.set(event, { trigger });
      }
    }
    if (sale && sale.pending.length > 0) {
      if (
        event.kind !== "bankruptcySettled" ||
        event.creditor !== null ||
        event.seat !== sale.seat ||
        event.turn !== sale.turn ||
        event.amountPaid <= 0
      )
        throw missingBankSettlement(sale);
      const paid = cashLoss(state, event);
      for (const { cash, trigger } of sale.pending) incomes.set(cash, { trigger, loss: paid });
    }
    sale =
      event.kind === "assetLiquidated"
        ? { seat: event.seat, turn: event.turn, pending: [] }
        : undefined;
    loss =
      (event.kind === "cashChanged" &&
        event.delta < 0 &&
        (event.reason === "levyAll" ||
          event.reason === "stock" ||
          event.cityCashLoss !== undefined)) ||
      (event.kind === "treasureTraded" && event.price > 0)
        ? cashLoss(state, event)
        : undefined;
  }
  if (sale && sale.pending.length) throw missingBankSettlement(sale);
  return incomes;
}
