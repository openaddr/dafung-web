import { formatMoney } from "@dafung/core/engine/money";
import type { TreasureRecord } from "@dafung/core/engine/player-record";
import type { WarlordDetails } from "@dafung/core/protocol/seat-queries";
import {
  pendingCities,
  type CityStrike,
  type PendingPayment as Payment,
  type StrikePlayback,
} from "./city-strike";
import type { CitySettlementReadout } from "./city-settlement";
import type { PresentationEvent, SeatChange } from "./presentation";
import type { PublicCardsCue } from "./public-cards";
import type { PublicAction } from "./public-actions";

export type StrikeAlignment =
  | "input"
  | "align"
  | "reduce"
  | "roundSkillDraft"
  | { payments: StrikePlayback["pending"] };

/** 退场、战报和终榜都按本次清算读债主与余银。退宝时只列同一次交涉中已完成的升级。 */
export function bankruptcySummary(
  {
    creditorSeat,
    sweptCash,
    treasureCount,
    returned,
  }: Omit<NonNullable<PublicAction["bankruptcy"]>, "seat">,
  players: readonly { guohao: string }[],
  upgrade?: PublicAction["tradeUpgrade"],
) {
  const amount = formatMoney(sweptCash);
  const title = returned
    ? `破产 · ${returned.treasure.name}未成交`
    : creditorSeat === null
      ? `破产 · 余银 ${amount}归银行`
      : "破产";
  const secondary = [];
  if (creditorSeat !== null) {
    const held = treasureCount > 0 ? `、珍宝 ${treasureCount} 件` : "";
    secondary.push(`${players[creditorSeat].guohao}收余银 ${amount}${held}`);
  } else if (treasureCount > 0) secondary.push(`珍宝 ${treasureCount} 件销毁`);
  if (returned && upgrade) secondary.push(upgrade.retained);
  return { title, secondary: secondary.length ? secondary.join(" · ") : undefined };
}

/** 余额和收支共用交割的收付方向。托管清偿已计在成交里，只有银行债单列付款。 */
export function settlementCash(
  row:
    | Extract<CitySettlementReadout[number], { kind: "trade" | "bankruptcy" }>
    | NonNullable<PublicAction["bankruptcy"]>,
) {
  if ("sweptCash" in row) {
    const payments = [{ seat: row.seat, amount: -row.sweptCash }];
    if (row.creditorSeat !== null) payments.push({ seat: row.creditorSeat, amount: row.sweptCash });
    return payments;
  }
  if (row.kind === "trade")
    return [
      { seat: row.buyerSeat, amount: -row.price },
      { seat: row.sellerSeat, amount: row.price },
    ];
  return row.payment ? [{ seat: row.seat, amount: -row.amountPaid }] : [];
}

/** 同一件珍宝可能连续转手。实际回合内先出牌后落地，倒序撤回尚未揭晓的交接。
 * 窃玉偷香只随实际生效的牌面交接。已入托管的珍宝不再放回卖家手中。 */
export function visibleTreasurePlayers(
  players: WarlordDetails[],
  { pending }: StrikePlayback,
  cards: readonly PublicCardsCue[],
  changes: readonly SeatChange[],
) {
  const hidden: {
    turn: number;
    from: number | null;
    to: number | null;
    treasure: TreasureRecord;
  }[] = [];
  for (const { table, turn, reading } of cards) {
    if (table.kind !== "jinnang" || !table.theft || reading?.signal.aborted) continue;
    const { victimSeat, treasure } = table.theft;
    hidden.push({ turn, from: victimSeat, to: table.root.seat, treasure });
  }
  for (const row of pending) {
    if (row.kind !== "treasureTraded") continue;
    const { turn, buyerSeat, sellerSeat, fromReserve, treasure } = row;
    hidden.push({ turn, from: fromReserve ? null : sellerSeat, to: buyerSeat, treasure });
  }
  for (const { seat, prize, departure } of changes) {
    // 待交割的珍宝从未进过买家库存。倒旗前只撤回破产席自己原有的珍宝。
    if (departure)
      for (const treasure of departure.treasures)
        hidden.push({ turn: departure.turn, from: seat, to: departure.creditorSeat, treasure });
    if (!prize) continue;
    for (const treasure of prize.treasures)
      hidden.push({ turn: prize.turn, from: null, to: seat, treasure });
  }
  if (!hidden.length) return players;
  hidden.sort((a, b) => a.turn - b.turn).reverse();
  return players.map((player, seat) => {
    let { treasures } = player;
    for (const { from, to, treasure } of hidden) {
      if (to === seat) treasures = treasures.filter((item) => item.id !== treasure.id);
      if (from === seat) treasures = [...treasures, treasure];
    }
    return treasures === player.treasures ? player : { ...player, treasures };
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

/** 同一卖家紧接着可能还会被横征。按触发本笔实收的付款回执识别成交。 */
export function tradeIncomePayment(
  row: Extract<Payment, { kind: "sellerChange" }>,
  trade: PublicAction["trade"],
) {
  return trade !== undefined && row.payment === trade.payment;
}

export function inspectedPayments(action: PublicAction, pending: StrikePlayback["pending"]) {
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
        return tradeIncomePayment(row, action.trade);
    }
  });
}

export function settlePayments(playback: StrikePlayback, payments: readonly Payment[]) {
  const settled = new Set(payments);
  for (const row of payments) {
    reading(paymentKey(row)).abort();
    if (row.kind === "levy") for (const change of row.sellerChanges) settled.add(change);
  }
  const income = payments.filter((row) => row.kind === "cityIncome").at(-1);
  return { pending: playback.pending.filter((row) => !settled.has(row)), income };
}
