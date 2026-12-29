import type { WarlordDetails } from "@dafung/core/protocol/seat-queries";
import {
  pendingCities,
  pendingStrikeCash,
  type CityStrike,
  type PendingPayment as Payment,
  type StrikePlayback,
} from "./city-strike";
import type { PresentationEvent } from "./presentation";
import type { BroadcastAction } from "./recent-broadcast";

export type StrikeAlignment =
  | "input"
  | "align"
  | "reduce"
  | "roundSkillDraft"
  | { payments: StrikePlayback["pending"] };

/** 珍宝页、四签与已打开的玩家详情只读已交接的公开资产。
 * 同一件宝物可能连续转手，倒序撤回未揭晓的交割。入托管时卖家已经离手。 */
export function visibleTradePlayers(players: WarlordDetails[], playback: StrikePlayback) {
  const trades = playback.pending.filter((row) => row.kind === "treasureTraded").reverse();
  if (!trades.length) return players;
  return players.map((player, seat) => {
    if (!trades.some((row) => row.buyerSeat === seat || row.sellerSeat === seat)) return player;
    let { treasures } = player;
    for (const trade of trades) {
      if (trade.buyerSeat === seat)
        treasures = treasures.filter((item) => item.id !== trade.treasureId);
      if (trade.sellerSeat === seat && !trade.fromReserve)
        treasures = [...treasures, trade.treasure];
    }
    return { ...player, treasures, cash: pendingStrikeCash(playback, seat)! };
  });
}

/** 公开指向在每次出牌时单独定格，同一原窗的后续响应沿用。 */
function strikeKey(strike: CityStrike) {
  if (strike.fireSource?.aim) return strike.fireSource.aim.lines;
  return strike.aim ? strike.aim.lines : strike;
}

function paymentKey(row: Payment) {
  if (row.kind === "strikeResult") return strikeKey(row.strike);
  if (row.kind === "levy" && row.aim) return row.aim.lines;
  return row;
}

/** 终止信号只随这一笔实效存活。连发同名、合批或跨窗都按对象身份区分。 */
const readings = new WeakMap<object, AbortController>();
/** 快查可以单独交还排在后面的行动，不推快其他城的播放进度。 */
export function inspectedStrike(strike: CityStrike) {
  return readings.get(strikeKey(strike))?.signal.aborted === true;
}

function reading(key: object) {
  let value = readings.get(key);
  if (!value) {
    value = new AbortController();
    readings.set(key, value);
  }
  return value;
}

export function settlementSignal(event: PresentationEvent): AbortSignal | undefined {
  if (event.strike) return reading(strikeKey(event.strike)).signal;
  if (event.kind === "publicCards" && event.aim) return reading(event.aim.lines).signal;
  if (event.kind === "jinnangPlayed") return reading(event.lines).signal;
  if (event.kind === "cityIncome") return reading(event).signal;
  if (event.kind === "cashDelta" && event.sound && event.sound !== "pay") {
    const payment = event.sound.levy ?? event.sound.sellerCash?.[0];
    if (payment) return reading(paymentKey(payment)).signal;
  }
  return undefined;
}

export function inspectedPayments(action: BroadcastAction, pending: StrikePlayback["pending"]) {
  // 后一击的城况以同城前一击为起点。倒查到所看的一笔才收相关前序，
  // 同城尚未轮到的后续行动及中途其他城的独立收付保持原次序。
  const tiles = new Set<number>();
  const strikes = new Set<CityStrike>();
  if (action.strike) {
    for (let i = pending.length - 1; i >= 0; i--) {
      const row = pending[i];
      if (row.kind !== "strikeResult") continue;
      const cities = pendingCities(row);
      if (
        row.strike !== action.strike.target &&
        !cities.some(({ strike }) => tiles.has(strike.tileIndex))
      )
        continue;
      strikes.add(row.strike);
      for (const { strike } of cities) tiles.add(strike.tileIndex);
    }
  }
  return pending.filter((row) => {
    switch (row.kind) {
      case "levy":
        return row.first === action.levy?.first;
      case "treasureTraded":
        return row.payment === action.trade?.payment;
      case "strikeResult":
        return strikes.has(row.strike);
      case "cityIncome":
        return action.receipts.some(
          (entry) => entry.kind === "round" && entry.number === row.round,
        );
      case "sellerChange":
        return false;
    }
  });
}

export function settlePayments(playback: StrikePlayback, payments: readonly Payment[]) {
  const settled = new Set(payments);
  for (const row of payments) {
    reading(paymentKey(row)).abort();
    if (row.kind === "levy") for (const change of row.sellerChanges) settled.add(change);
  }
  // 只把后笔实收记入前面仍在等候的起始余额。后面的各笔原本已含这笔收付。
  const inspected = new WeakMap<Payment, ReadonlyMap<number, number>>();
  const amounts = new Map<number, number>();
  const add = (seat: number, amount: number) =>
    amounts.set(seat, (amounts.get(seat) ?? 0) + amount);
  const income = payments.filter((row) => row.kind === "cityIncome").at(-1);
  for (let i = playback.pending.length - 1; i >= 0; i--) {
    const row = playback.pending[i];
    if (!settled.has(row)) {
      const offsets = new Map(playback.inspected?.get(row));
      for (const [seat, amount] of amounts) offsets.set(seat, (offsets.get(seat) ?? 0) + amount);
      if (offsets.size) inspected.set(row, offsets);
      continue;
    }
    if (row.kind === "levy") row.changes.forEach((amount, seat) => add(seat, amount));
    if (row.kind === "treasureTraded") {
      add(row.sellerSeat, row.price);
      add(row.buyerSeat, -row.price);
    }
    // 横征中的卖家变动已在实扣里。同轮守城回执逐笔累加，只读本次最后一份。
    if (row === income) for (const reward of income.rewards) add(reward.seat, reward.amount);
    for (const { loss } of pendingCities(row)) {
      if (loss.capitalLoss) add(loss.owner, -loss.capitalLoss.amount);
      for (const reward of loss.rewards) add(reward.seat, reward.amount);
    }
  }
  return { inspected, pending: playback.pending.filter((row) => !settled.has(row)), income };
}
