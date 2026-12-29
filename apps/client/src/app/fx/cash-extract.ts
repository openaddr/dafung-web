// 按实际收付定格余额、铜钱起点和归账声音。跨批只保留尚在交接的回执。
import { tileIndexOfProperty } from "@dafung/core/engine/board";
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
  type CityDamage,
  type CityIncome,
  type PendingPayment,
  type StrikeLoss,
} from "./city-strike";
import { paymentForHit } from "./city-settlement";
import type { createMarchExtractor } from "./march-extract";
import type { TreasureTrades } from "./treasure-receipts";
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

/** 一次失银会依次派发多席渔利。只认各次触发前最近的实际支出，买城没有失银时机。 */
function triggeringLoss(state: BatchState, events: readonly GameEvent[], i: number) {
  for (let j = i - 1; j >= 0 && events[j].turn === events[i].turn; j--) {
    const event = events[j];
    if (event.kind === "cashChanged" && event.delta < 0)
      return {
        seat: eventSeat(state.players, event),
        amount: -event.delta,
        ...(event.cityCashLoss && {
          capital: tileIndexOfProperty(state.board, event.cityCashLoss.propertyId),
        }),
      };
    if (event.kind === "treasureTraded") return { seat: event.buyerSeat, amount: event.price };
    if (event.kind === "assetLiquidated") {
      // 银行债先变卖，再派发失银，最后才公开清偿回执。托管珍宝在失银前已有交割。
      const paid = events.slice(i).find((item) => item.kind === "bankruptcySettled");
      if (paid?.turn !== event.turn || paid.creditor !== null) throw new Error("缺少银行清偿回执");
      return { seat: eventSeat(state.players, paid), amount: paid.amountPaid };
    }
  }
  throw new Error("渔利缺少触发失银的回执");
}

/** 横征按首笔实扣前的读数遮住本组变化，绝不按人数推算。 */
function levyPayment(
  state: BatchState,
  events: readonly GameEvent[],
  start: number,
  end: number,
  sellerChanges: readonly SellerCash[],
  bonuses: LevyPayment["bonuses"],
  aim?: CardAim,
): LevyPayment {
  const amounts = new Map<number, number>();
  const collector = eventSeat(state.players, events[end]);
  const payers = new Set<number>();
  const receipts = new Map<number, { delta: number }>();
  // 首个实扣前的零额回执和本计一起揭晓。全员零额时没有实收，不会生成本组。
  while (start > 0) {
    const event = events[start - 1];
    if (event.kind !== "cashChanged" || event.reason !== "levyAll" || event.delta !== 0) break;
    start--;
  }
  for (const event of events.slice(start, end + 1)) {
    if (event.kind !== "cashChanged") continue;
    const seat = eventSeat(state.players, event);
    if (event.reason === "levyAll") {
      if (event.delta < 0) {
        if (event.counterpartSeat !== collector) throw new Error("横征汇总款与收款席不符");
        payers.add(seat);
      }
      receipts.set(seat, { delta: event.delta === 0 ? 0 : event.delta });
    }
    if (event.delta === 0) continue;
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
    receipts,
    bonuses,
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
    readonly trades: TreasureTrades;
  },
  march: Pick<ReturnType<typeof createMarchExtractor>, "tokens" | "tokenAnchor" | "recordSupply">,
  pendingPayments: readonly PendingPayment[],
) {
  const { tokens, tokenAnchor } = march;
  let current: { damage: CityDamage; loss: StrikeLoss } | undefined;
  let paidSkill: Extract<GameEvent, { kind: "skillFired" }> | undefined;
  const marchWaves = new Map<MarchRoll, object>();
  const deliveries = new Set(cursors.trades.values());
  const buyerSkills = new Map<TreasureRecord, PassiveSkillCue>();
  // 横征逐席扣款时先派发失银技能，最后一笔才是出牌席的汇总款。
  let levyBonuses: LevyPayment["bonuses"] = [];
  // 只续记交割仍在途的卖家。横征逐席实扣与收款席的汇总铜钱同拍揭晓。
  const sellerBalances = new Map<number, number>();
  for (const row of pendingPayments)
    if (row.kind === "treasureTraded" || row.kind === "sellerChange")
      sellerBalances.set(row.sellerSeat, row.sellerCashAfter);
  let levyPayments: SellerCash[] = [];
  let levyStart: number | undefined;
  function levyReceipt(end: number): CashArrivalCue {
    if (levyStart === undefined) throw new Error("横征汇总款缺少对应实扣");
    const levy = levyPayment(
      state,
      events,
      levyStart,
      end,
      levyPayments,
      levyBonuses,
      cursors.jinnang?.aim,
    );
    levyStart = undefined;
    levyBonuses = [];
    const payments = levyPayments;
    levyPayments = [];
    return {
      event: "cashTransfer",
      levy,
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
    // 权威先报告买家实际得宝和技能入账，随后才报告双方交割。只随这一件宝交接。
    const skill = buyerSkills.get(treasure);
    const buyerCashBefore = balanceBefore(i, ev.buyerSeat) - (skill ? skill.cash! : 0);
    // 交易发生在访客停驻的城，城主本人的棋子可能远在别处。
    const tileIndex = tokens[ev.buyerSeat].position;
    return cashMotion(state, ev.sellerSeat, tileIndex, ev.price, false, {
      event: "cashTransfer",
      ...(skill && { skill }),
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
    if (current && paymentForHit(ev, current.damage, current.loss.takeover?.toSeat)) {
      if (ev.cityCashLoss) recordCapitalLoss(current.loss, ev);
      else addStrikeReward(state, current.loss, ev);
      return;
    }
    if (ev.reason === "levyAll") {
      // 实扣为零时不触发失银，整张零实收也没有汇总事件。
      if (ev.delta < 0) levyStart ??= i;
      if (ev.delta < 0 && ev.counterpartSeat === undefined) throw new Error("横征扣款缺少收款席");
      if (change) levyPayments.push(change);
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
      const skill: PassiveSkillCue = {
        kind: "passiveSkill",
        seat,
        skillId: next.skillId,
        cash: ev.delta,
      };
      // 得陇望蜀只认本次实际入手的珍宝。
      if (next.moment === "TreasureGained") {
        const gain = events
          .slice(0, i)
          .reverse()
          .find((item) => item.kind === "treasureGained");
        if (!gain || gain.seat !== seat || gain.turn !== ev.turn)
          throw new Error("得陇望蜀缺少得宝回执");
        skill.source = { kind: "treasure", treasure: gain.treasure };
        if (deliveries.has(gain.treasure)) {
          buyerSkills.set(gain.treasure, skill);
          return;
        }
      }
      cash.sound = {
        ...cash.sound,
        skill,
        ...(next.skillId === "chubianbujing" && cursors.jinnang && { jinnang: cursors.jinnang }),
      };
      cash.from = tokenAnchor(seat);
      if (next.moment === "CashLost") {
        const loss = triggeringLoss(state, events, i);
        const { capital } = loss;
        skill.source = {
          kind: "loss",
          guohao: state.players[loss.seat].guohao,
          amount: loss.amount,
          ...(capital !== undefined && { capital: state.board.at(capital).name }),
        };
        cash.from = capital === undefined ? tokenAnchor(loss.seat) : { tileIndex: capital };
        if (levyStart !== undefined) {
          if (change) levyPayments.push(change);
          levyBonuses.push({ skill, playerId: cash.playerId, from: cash.from });
          return;
        }
      }
      if (next.moment === "JinnangAnnounced") {
        const card = events
          .slice(0, i)
          .reverse()
          .find((item) => item.kind === "jinnangAnnounced");
        if (!card || card.turn !== ev.turn || !card.targetSeats.includes(seat))
          throw new Error("处变不惊缺少指定本席的锦囊");
        const actor = eventSeat(state.players, card);
        skill.source = { kind: "card", cardId: card.cardId, guohao: state.players[actor].guohao };
        cash.from = tokenAnchor(actor);
      }
      if (next.moment === "MarchPassedCity" || next.moment === "DieRolled") {
        const roll = cursors.marchRoll;
        if (roll?.turn !== ev.turn) throw new Error("技能收入缺少本次行军");
        if (!marchWaves.has(roll)) marchWaves.set(roll, {});
        cash.sound = { ...cash.sound, marchWave: marchWaves.get(roll) };
        if (next.moment === "MarchPassedCity") {
          if (!next.propertyId) throw new Error("深沟高垒收入缺少途经城池");
          const tileIndex = tileIndexOfProperty(state.board, next.propertyId);
          skill.source = {
            kind: "city",
            tileIndex,
            name: state.board.at(tileIndex).name,
            march: roll,
          };
          cash.from = { tileIndex };
        } else {
          skill.source = { kind: "die", die: roll.die, guohao: state.players[roll.seat].guohao };
          cash.from = tokenAnchor(roll.seat);
        }
      }
      if (change) cash.sound = { ...cash.sound, sellerCash: [change] };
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
    recordHit(damage: CityDamage, loss: StrikeLoss) {
      cursors.cityRewards.delete(damage.propertyId);
      current = { damage, loss };
    },
    liquidation(seat: number, amount: number) {
      return cashMotion(state, seat, tokens[seat].position, amount, false);
    },
  };
}
