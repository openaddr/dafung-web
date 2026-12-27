// 按实际收付定格余额、铜钱起点和归账声音。跨批只保留尚在交接的回执。
import type { CityRewardReceipt } from "@dafung/core/engine/city-damage";
import { eventSeat } from "@dafung/core/engine/event-tiers";
import type { GameEvent } from "@dafung/core/engine/game-events";
import type { TreasureRecord } from "@dafung/core/engine/player-record";
import type { SeatPresentationState } from "@dafung/core/protocol/seat-record";
import {
  addReward,
  addStrikeReward,
  recordCapitalLoss,
  type CardAim,
  type CityIncome,
  type PendingPayment,
  type StrikeLoss,
} from "./city-strike";
import type { createMarchExtractor } from "./march-extract";
import { nextReceiptIndex } from "./settlement-receipt";
import type {
  CashArrivalCue,
  CashPresentationEvent,
  JinnangSettlement,
  LevyPayment,
  MarchRoll,
  PassiveSkillCue,
  SellerCash,
  TreasureDelivery,
} from "./presentation";

export interface CashCursors {
  /** 按实际收款席跨批续接，权威末笔到达时一次交接。 */
  cityIncome: CityIncome | null;
  cityRewards: Map<string, CashArrivalCue>;
}

export type BatchState = SeatPresentationState & {
  /** 有批首公开局面时顺推余额和持有，首份摘要只有批尾局面。 */
  previousPlayers?: SeatPresentationState["players"] | null;
};

/** 银两飞行与音效共用金额来源。都城补给附铜钱雨。 */
function cashMotion(
  state: SeatPresentationState,
  seat: number,
  atTile: number,
  delta: number,
  supply: boolean,
  sound?: CashPresentationEvent["sound"],
): CashPresentationEvent {
  return {
    kind: supply ? "supplyRain" : "cashDelta",
    playerId: state.players[seat].id,
    amount: delta,
    from: { tileIndex: atTile },
    ...(sound === undefined ? {} : { sound }),
  };
}

function cashChangeSound(
  ev: Extract<GameEvent, { kind: "cashChanged" }>,
  cursors: CashCursors,
): CashPresentationEvent["sound"] {
  const transfer = ev.counterpartSeat !== undefined;
  if (ev.delta === 0) return undefined;
  if (ev.delta < 0) return transfer ? undefined : "pay";
  if (ev.reason === "supply") {
    if (ev.seat === null || ev.cashAfter === undefined || !Number.isFinite(ev.cashAfter))
      throw new Error("都城补给缺少席位或入账余额");
    return {
      event: "coin",
      supply: {
        seat: ev.seat,
        turn: ev.turn,
        amount: ev.delta,
        cashBefore: ev.cashAfter - ev.delta,
      },
    };
  }
  if (ev.cityReward !== undefined) return cityRewardCue(ev.cityReward, cursors);
  return { event: transfer ? "cashTransfer" : "coin" };
}

function recordIncome(
  state: SeatPresentationState,
  event: Extract<GameEvent, { kind: "cashChanged" }>,
  cursors: CashCursors,
) {
  const { round, delta, cashAfter, cityIncomePropertyId, lastCityIncome } = event;
  if (
    !cityIncomePropertyId ||
    cashAfter === undefined ||
    !Number.isFinite(cashAfter) ||
    !Number.isFinite(delta) ||
    delta <= 0 ||
    typeof lastCityIncome !== "boolean"
  )
    throw new Error("守城收益缺少实收或末笔标记");
  const seat = eventSeat(state.players, event);
  const { id, guohao } = state.players[seat];
  const prior = cursors.cityIncome;
  if (prior && prior.round !== round) throw new Error("上一轮守城收益缺少末笔回执");
  const rewards = prior === null ? [] : prior.rewards.map((item) => ({ ...item }));
  addReward(rewards, {
    seat,
    playerId: id,
    guohao,
    amount: delta,
    cashBefore: cashAfter - delta,
    cashAfter,
  });
  const receipt = {
    kind: "cityIncome",
    turn: event.turn,
    round,
    complete: lastCityIncome,
    rewards,
  } as const;
  cursors.cityIncome = lastCityIncome ? null : receipt;
  return receipt;
}

function cityRewardCue(reward: CityRewardReceipt, cursors: CashCursors): CashArrivalCue {
  let cue = cursors.cityRewards.get(reward.propertyId);
  if (cue === undefined) {
    cue = { event: "coin" };
    cursors.cityRewards.set(reward.propertyId, cue);
  }
  return cue;
}

/** 只沿公开收支移动余额。清算交割前已变卖的资产计入付款前余额。 */
function balancesBefore(
  state: BatchState,
  events: readonly GameEvent[],
  start: number,
  seats: Iterable<number>,
) {
  const before = state.previousPlayers;
  const players = before == null ? state.players : before;
  const balances = new Map<number, number>();
  for (const seat of seats) balances.set(seat, players[seat].cash);
  // 权威批从批首顺推。只有批末公开资料的首份摘要从尾部扣回尚未揭晓的变化。
  const changes = before == null ? events.slice(start).reverse() : events.slice(0, start);
  const add = (seat: number, delta: number) => {
    const cash = balances.get(seat);
    if (cash !== undefined) balances.set(seat, before == null ? cash - delta : cash + delta);
  };
  for (const event of changes) {
    if (event.kind === "cashChanged") add(eventSeat(players, event), event.delta);
    if (event.kind === "capitalSelected") add(eventSeat(players, event), -event.cost);
    if (event.kind === "propertyBought") add(eventSeat(players, event), -event.price);
    if (event.kind === "assetLiquidated") add(eventSeat(players, event), event.amount);
    if (event.kind === "treasureTraded") {
      add(event.buyerSeat, -event.price);
      add(event.sellerSeat, event.price);
    }
    if (event.kind === "bankruptcySettled" || event.kind === "bankruptcySwept") {
      const seat = eventSeat(players, event);
      if (before == null) {
        // 倒查时，付给城主的清偿已由 treasureTraded 扣回，只有银行债单独还原。
        if (event.kind === "bankruptcySwept") throw new Error("破产扫账缺少批首余额");
        if (event.creditor === null) add(seat, -event.amountPaid);
        continue;
      }
      if (balances.has(seat))
        balances.set(seat, event.kind === "bankruptcySettled" ? event.cashAfter : 0);
      if (event.creditor && balances.has(event.creditor.seat))
        balances.set(event.creditor.seat, event.creditor.cashAfter);
    }
  }
  return balances;
}

/** 横征按首笔实扣前的读数遮住本组变化，绝不按人数推算。 */
function levyPayment(
  state: BatchState,
  events: readonly GameEvent[],
  start: number,
  end: number,
  sellerChanges: readonly SellerCash[],
  aim?: CardAim,
): LevyPayment {
  const amounts = new Map<number, number>();
  const payers = new Set<number>();
  for (const event of events.slice(start, end + 1)) {
    if (event.kind !== "cashChanged" || event.delta === 0) continue;
    const seat = eventSeat(state.players, event);
    if (event.reason === "levyAll" && event.delta < 0) payers.add(seat);
    amounts.set(seat, (amounts.get(seat) ?? 0) + event.delta);
  }
  const balances = balancesBefore(state, events, start, amounts.keys());
  const first = events[start];
  return {
    kind: "levy",
    turn: first.turn,
    first,
    balances,
    changes: amounts,
    aim,
    payers,
    sellerChanges,
  };
}

/** 城损与实收只按本批命中配对。卖家读数从上批仍在途的交割接续。 */
export function createCashExtractor(
  state: BatchState,
  events: readonly GameEvent[],
  cursors: CashCursors & {
    readonly jinnang: (JinnangSettlement & { aim: CardAim }) | null;
    readonly marchRoll: MarchRoll | null;
  },
  march: Pick<ReturnType<typeof createMarchExtractor>, "tokens" | "tokenAnchor" | "recordSupply">,
  pendingPayments: readonly PendingPayment[],
) {
  const { tokens, tokenAnchor } = march;
  const hits = new Map<string, StrikeLoss>();
  let paidSkill: Extract<GameEvent, { kind: "skillFired" }> | undefined;
  // 横征逐席扣款时先派发失银技能，最后一笔才是出牌席的汇总款。
  let levyCollector: number | undefined;
  let levyBonus: { cash: CashPresentationEvent; skill: PassiveSkillCue } | undefined;
  // 只续记交割仍在途的卖家。横征逐席实扣与收款席的汇总铜钱同拍揭晓。
  const sellerBalances = new Map<number, number>();
  for (const row of pendingPayments)
    if (row.kind === "treasureTraded" || row.kind === "sellerChange")
      sellerBalances.set(row.sellerSeat, row.sellerCashAfter);
  let levyPayments: SellerCash[] = [];
  let levyStart: number | undefined;
  function levyReceipt(end: number, skill?: PassiveSkillCue): CashArrivalCue {
    if (levyStart === undefined) throw new Error("横征汇总款缺少对应实扣");
    const levy = levyPayment(state, events, levyStart, end, levyPayments, cursors.jinnang?.aim);
    levyStart = undefined;
    const payments = levyPayments;
    levyPayments = [];
    return {
      event: "cashTransfer",
      levy,
      ...(skill && { skill }),
      ...(payments.length > 0 && { sellerCash: payments }),
    };
  }

  function balanceBefore(i: number, seat: number): number {
    return balancesBefore(state, events, i, [seat]).get(seat)!;
  }

  function trade(ev: TreasureDelivery, i: number, treasure: TreasureRecord): CashPresentationEvent {
    if (!Number.isSafeInteger(ev.sellerCashAfter) || ev.sellerCashAfter < ev.price)
      throw new Error(`珍宝交割卖家余额无效：${ev.treasureId}`);
    sellerBalances.set(ev.sellerSeat, ev.sellerCashAfter);
    const buyerCashBefore = balanceBefore(i, ev.buyerSeat);
    // 交易发生在访客停驻的城，城主本人的棋子可能远在别处。
    const tileIndex = tokens[ev.buyerSeat].position;
    return cashMotion(state, ev.sellerSeat, tileIndex, ev.price, false, {
      event: "cashTransfer",
      gainSeal: { tileIndex, char: "得", tone: "gold" },
      sellerCash: [{ ...ev, payment: ev, treasure, buyerCashBefore }],
    });
  }

  function changed(
    ev: Extract<GameEvent, { kind: "cashChanged" }>,
    i: number,
  ): CashPresentationEvent | CityIncome | undefined {
    const seat = eventSeat(state.players, ev);
    const cashBefore = sellerBalances.get(seat);
    let change: SellerCash | undefined;
    if (cashBefore !== undefined && ev.delta !== 0) {
      if (ev.reason === "levyAll" || ev.reason === "skill") {
        const sellerCashAfter = cashBefore + ev.delta;
        sellerBalances.set(seat, sellerCashAfter);
        change = {
          kind: "sellerChange",
          turn: ev.turn,
          sellerSeat: seat,
          cashBefore,
          sellerCashAfter,
        };
      } else sellerBalances.delete(seat);
    }
    if (ev.reason === "city-income") return recordIncome(state, ev, cursors);
    // 在同批同城的命中上累计实收。权威回执仍逐项写入播报和战报。
    const payment = ev.cityCashLoss ?? ev.cityReward;
    const hit = payment && hits.get(payment.propertyId);
    if (hit && ev.cityCashLoss) {
      recordCapitalLoss(hit, ev);
      return;
    }
    if (hit) {
      addStrikeReward(state, hit, ev);
      return;
    }
    if (ev.reason === "levyAll") {
      // 实扣为零时不触发失银，整张零实收也没有汇总事件。
      if (ev.delta < 0) levyStart ??= i;
      levyCollector = ev.delta < 0 ? ev.counterpartSeat : undefined;
      if (ev.delta < 0 && levyCollector === undefined) throw new Error("横征扣款缺少收款席");
      if (change) levyPayments.push(change);
      if (ev.delta > 0 && levyBonus) {
        if (levyBonus.skill.seat !== seat) throw new Error("横征汇总款与收款席不符");
        // 共用该席已定格的技能起点。交接响一次，技能读数保留自身实收。
        levyBonus.cash.amount += ev.delta;
        levyBonus.cash.sound = levyReceipt(i, levyBonus.skill);
        levyBonus = undefined;
        return;
      }
    }
    const cash = cashMotion(
      state,
      seat,
      tokens[seat].position,
      ev.delta,
      ev.reason === "supply",
      ev.reason === "levyAll" && ev.delta > 0 ? levyReceipt(i) : cashChangeSound(ev, cursors),
    );
    // 时机派发器在效果落账后立即报告触发。只把同席紧邻的技能实收交给该枚铜钱。
    const next = events[nextReceiptIndex(events, i)];
    if (
      ev.reason === "skill" &&
      next?.kind === "skillFired" &&
      next.seat === seat &&
      next.turn === ev.turn &&
      cash.sound &&
      cash.sound !== "pay"
    ) {
      paidSkill = next;
      const skill = {
        kind: "passiveSkill",
        seat,
        skillId: next.skillId,
        cash: ev.delta,
      } as const;
      // 交割派发的技能收入另飞一枚。横征收款席的渔利仍与汇总款同枚交接。
      cash.sound = {
        ...cash.sound,
        skill,
        ...(next.skillId === "chubianbujing" && cursors.jinnang && { jinnang: cursors.jinnang }),
      };
      if (next.skillId === "shengougolei") {
        const roll = cursors.marchRoll;
        if (roll?.turn !== ev.turn) throw new Error("深沟高垒收入缺少本次行军");
        cash.sound = { ...cash.sound, passedCityMarch: roll };
      }
      if (seat === levyCollector && next.moment === "CashLost") {
        if (change) levyPayments.push(change);
        levyBonus = { cash, skill };
      } else if (change) cash.sound = { ...cash.sound, sellerCash: [change] };
      cash.from = tokenAnchor(seat);
    }
    if (cash.kind === "supplyRain") {
      const supply = cash.sound && cash.sound !== "pay" ? cash.sound.supply : undefined;
      march.recordSupply(ev.turn, seat, supply);
    }
    return cash;
  }

  return {
    balanceBefore,
    trade,
    changed,
    get paidSkill() {
      return paidSkill;
    },
    recordHit(propertyId: string, loss: StrikeLoss) {
      cursors.cityRewards.delete(propertyId);
      hits.set(propertyId, loss);
    },
    liquidation(seat: number, amount: number) {
      return cashMotion(state, seat, tokens[seat].position, amount, false);
    },
  };
}
