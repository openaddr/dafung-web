import { tileIndexOfProperty } from "@dafung/core/engine/board";
import { eventSeat } from "@dafung/core/engine/event-tiers";
import { fullDefenseOf } from "@dafung/core/engine/defense";
import { formatCityDamageLoss, type CityDamageOrigin } from "@dafung/core/engine/city-damage";
import type { BroadcastEvent } from "@dafung/core/engine/broadcast-record";
import type { GameEvent } from "@dafung/core/engine/game-events";
import type { HoldingRecord, TreasureRecord } from "@dafung/core/engine/player-record";
import type { SeatPresentationState } from "@dafung/core/protocol/seat-record";
import type { ArrivalContext } from "./presentation";
import { cityHit, cityTakeover, type CityDamage, type CityDecision } from "./city-strike";
import type { BroadcastNotice, BroadcastResponse } from "./broadcast-notice";
import type { PaymentEvent } from "./skill-income";

interface CityCash {
  seat: number;
  amount: number;
}

type CityRewardKind = "damage" | "conquest" | "pool";
type CityPayment = CityCash &
  (
    | { kind: "purchase" | CityRewardKind }
    | { kind: "capitalLoss"; toTreasury: boolean }
    | { kind: "expansion"; cashAfter: number }
  );

interface SettledHolding extends Pick<HoldingRecord, "level" | "defense" | "burning" | "shield"> {
  seat: number;
}

export function cityLevelReading(level: number, defense: number) {
  return `${level}级 ${defense}/${fullDefenseOf(level)}`;
}

export function tradeCityLevel(level: number) {
  return `${level.toLocaleString("zh-CN-u-nu-hanidec")}级`;
}

export function cityDamageComparison(
  { ownerDamage, sourceDamage }: CityDecision,
  owner: string,
  source: string | null,
) {
  return `${owner} ${ownerDamage}` + (sourceDamage === null ? "" : ` · ${source} ${sourceDamage}`);
}

export function cityDecisionReading(decision: CityDecision, owner: string, source: string | null) {
  return `${owner}${decision.reason} · ${cityDamageComparison(decision, owner, source)}`;
}

export interface CitySettlementRow {
  readonly kind: "city";
  readonly arrival: ArrivalContext | null;
  readonly tileIndex: number;
  readonly actorSeat: number | null;
  readonly change: string;
  /** 当击公开城况。攻陷也保留交割前的受击城主和原防御值。 */
  readonly damage?: CityDamage;
  /** 多城摘要逐城标明这次实扣，降级或易主后不能用余防反推。 */
  readonly damageLoss?: string;
  /** 升降级的前值来自本笔回执，升级截顶时无法从新值反推。 */
  readonly previous?: Pick<HoldingRecord, "level" | "defense">;
  readonly conquest?: {
    formerOwner: number;
    previousDefense: number;
    reason: ReturnType<typeof cityTakeover>["reason"];
    decision: CityDecision | null;
  };
  /** null 表示城池归无主。只报告实扣为零或补报银两时省略持有态。 */
  readonly holding?: SettledHolding | null;
  readonly cash: readonly CityPayment[];
  readonly origin?: CityDamageOrigin;
  readonly resumedPayment?: true;
}

export interface RoundSettlement {
  readonly kind: "round";
  readonly number: number;
  readonly complete: boolean;
  readonly cash: readonly (CityCash & { tileIndex: number; level: number })[];
}

export interface LandingCashSettlement extends CityCash {
  readonly kind: "landingCash";
  readonly reason: "stock" | "supply";
  readonly arrival: ArrivalContext | null;
}

export interface TreasureTradeSettlement {
  readonly kind: "trade";
  readonly arrival: ArrivalContext | null;
  readonly buyerSeat: number;
  readonly sellerSeat: number;
  readonly treasure: TreasureRecord;
  readonly price: number;
  readonly income: readonly { seat: number; skill: string; amount: number }[];
}

export interface BankruptcySettlement {
  readonly kind: "bankruptcy";
  readonly seat: number;
  readonly amountPaid: number;
  readonly saleProceeds: number;
  readonly cashAfter: number;
}

type SettlementEntry = (
  | CitySettlementRow
  | RoundSettlement
  | LandingCashSettlement
  | TreasureTradeSettlement
  | BankruptcySettlement
  | (BroadcastNotice & { readonly kind: "notice"; readonly response?: BroadcastResponse })
) & {
  /** 与技能收入共用付款事件。城况分拍揭晓时仍只查这笔事件对应的可见行。 */
  readonly payment?: PaymentEvent;
};

export type CitySettlementReadout = readonly (SettlementEntry & {
  readonly id: number;
  readonly turn: number;
})[];

/** 沙盘与交易回执只认已揭晓的交割。 */
export function deliveredTreasure(receipts: CitySettlementReadout) {
  return receipts.find((row) => row.kind === "trade");
}

interface CitySettlementCursor {
  readout: CitySettlementReadout | null;
  /** 攻陷等交割再成行。成行后以本行动内固定的行号接收逐笔收付。 */
  conquest?: CityDamage;
  paymentIndex?: number;
  nextEntry: number;
  arrival: ArrivalContext | null;
  visit: (ArrivalContext & { sellerSeat: number }) | null;
  saleProceeds: number;
}

export function createCitySettlementCursor(): CitySettlementCursor {
  return {
    readout: null,
    nextEntry: 0,
    arrival: null,
    visit: null,
    saleProceeds: 0,
  };
}

type TreasureTrade = Extract<GameEvent, { kind: "treasureTraded" }>;

function appendEntry(cursor: CitySettlementCursor, turn: number, entry: SettlementEntry): void {
  cursor.readout = [...(cursor.readout ?? []), { ...entry, id: cursor.nextEntry++, turn }];
}

export function recordMatchNotice(
  cursor: CitySettlementCursor,
  turn: number,
  notice: BroadcastNotice,
  response?: BroadcastResponse,
): void {
  appendEntry(cursor, turn, {
    kind: "notice",
    ...notice,
    ...(response !== undefined && { response }),
  });
}

export function recordTreasureTrade(
  cursor: CitySettlementCursor,
  payment: TreasureTrade,
  treasure: TreasureRecord,
): void {
  const { buyerSeat, sellerSeat, turn, price } = payment;
  // 得宝技能在交割之前派发，只将本次付款对应的技能实收随宝交付。
  const income = (cursor.readout ?? []).flatMap((row) => {
    if (row.kind !== "notice" || row.trigger?.gain?.transfer !== payment) return [];
    if (row.figure?.kind !== "money" || row.seat === null)
      throw new Error("得宝收益缺少收款席或金额");
    return [{ seat: row.seat, skill: row.trigger.name, amount: row.figure.amount }];
  });
  const { visit } = cursor;
  const arrival =
    visit !== null &&
    visit.turn === turn &&
    visit.seat === buyerSeat &&
    visit.sellerSeat === sellerSeat
      ? { seat: visit.seat, turn: visit.turn, tileIndex: visit.tileIndex }
      : null;
  appendEntry(cursor, turn, {
    kind: "trade",
    arrival,
    buyerSeat,
    sellerSeat,
    treasure,
    price,
    payment,
    income,
  });
}

function damageChange(event: CityDamage, losses: string): string {
  const { impact } = event;
  const prefix =
    event.origin !== "burning"
      ? ""
      : event.burning === null && (impact === "hit" || impact === null)
        ? "燃烧结束，"
        : "燃烧到期，";
  if (impact === "demolished")
    return `${prefix}${event.previousLevel} → ${event.level} 级 · ${losses}`;
  if (impact === "capitalBreached") return `${prefix}都城被攻陷 · ${losses}`;
  if (impact === null) return `${prefix}${losses}`;
  return `${prefix}防御 ${event.previousDefense} → ${event.defense} · ${losses}`;
}

/** 引擎逐城结清再处理下一击。开疆拓土也随购地发放，只有接城人的这笔才归攻陷。 */
export function paymentForHit(
  event: Extract<GameEvent, { kind: "cashChanged" }>,
  hit: CityDamage,
  successor: number | null | undefined,
) {
  const receipt = event.cityCashLoss ?? event.cityReward;
  if (receipt?.propertyId !== hit.propertyId || event.turn !== hit.turn) return false;
  if (event.reason === "trend-expansion")
    return hit.impact === "conquest" && successor === event.seat;
  if (event.reason === "city-damage" && hit.sourceSeat !== event.seat)
    throw new Error(`即时奖励与伤害来源不符：${hit.propertyId}`);
  return true;
}

export function cashKind(reason: string): CityRewardKind {
  switch (reason) {
    case "city-damage":
      return "damage";
    case "city-conquest":
      return "conquest";
    case "city-conquest-pool":
      return "pool";
    default:
      throw new Error(`城池结算：未知奖励类型 ${reason}`);
  }
}

/** 同次行动的结算可以跨技能选择续发。城况随每条事件定格，到账仅按权威回执追加。 */
export function collectCitySettlement(
  cursor: CitySettlementCursor,
  state: SeatPresentationState,
  event: BroadcastEvent,
  previousEvent: BroadcastEvent | undefined,
): void {
  const readout = cursor.readout ?? [];
  const add = (entry: SettlementEntry) => appendEntry(cursor, event.turn, entry);
  const tile = (propertyId: string) => tileIndexOfProperty(state.board, propertyId);
  const seat = () => eventSeat(state.players, event);
  const eventArrival =
    cursor.arrival?.turn === event.turn && cursor.arrival.seat === event.seat
      ? cursor.arrival
      : null;
  const addCity = (
    propertyId: string,
    row: Omit<CitySettlementRow, "kind" | "tileIndex" | "arrival">,
  ) => {
    const tileIndex = tile(propertyId);
    const arrival = eventArrival?.tileIndex === tileIndex ? eventArrival : null;
    cursor.paymentIndex = readout.length;
    add({ kind: "city", tileIndex, arrival, ...row });
  };
  switch (event.kind) {
    case "marchArrived":
    case "capitalHalt":
      cursor.arrival = { seat: seat(), turn: event.turn, tileIndex: event.tileIndex };
      break;
    case "landingResolved":
      if (event.treasureVisitor !== null) {
        cursor.visit = {
          seat: seat(),
          sellerSeat: event.treasureVisitor.ownerIdx,
          turn: event.turn,
          tileIndex: tile(event.treasureVisitor.propertyId),
        };
      }
      break;
    case "turnEnded":
      cursor.arrival = null;
      cursor.visit = null;
      break;
    case "propertyBought": {
      const { level, defense, burning } = event.holding;
      const buyer = seat();
      addCity(event.propertyId, {
        actorSeat: buyer,
        change: "购地完成",
        holding: { seat: buyer, level, defense, burning },
        cash: [{ seat: buyer, amount: -event.price, kind: "purchase" }],
      });
      break;
    }
    case "propertyUpgraded": {
      const { level, defense, burning, shield } = event.holding;
      const owner = seat();
      addCity(event.propertyId, {
        actorSeat: owner,
        change: `升至 ${event.newLevel} 级`,
        previous: { level: event.previous.level, defense: event.previous.defense },
        holding: { seat: owner, level, defense, burning, shield },
        cash: [],
      });
      break;
    }
    case "propertyDamaged": {
      const damage = cityHit(state, event, previousEvent);
      // 攻陷后的归属和防御由紧随扣防的易主事件报告。
      if (event.impact === "conquest") {
        cursor.conquest = damage;
        break;
      }
      const { level, defense, burning, shield } = event;
      const damageLoss = formatCityDamageLoss(event);
      addCity(event.propertyId, {
        actorSeat: event.sourceSeat,
        change: damageChange(damage, damageLoss),
        damage,
        damageLoss,
        ...(event.impact === "demolished" && {
          previous: { level: event.previousLevel, defense: event.previousDefense },
        }),
        holding: {
          seat: seat(),
          level,
          defense,
          burning,
          shield: shield === null ? undefined : shield,
        },
        cash: [],
        origin: event.origin,
      });
      break;
    }
    case "assetTransferred": {
      if (event.conquest === undefined) break;
      const damage = cursor.conquest;
      if (previousEvent?.kind !== "propertyDamaged" || !damage)
        throw new Error(`城池攻陷缺少实扣回执：${event.propertyId}`);
      cursor.conquest = undefined;
      const { holding, toSeat } = event;
      const { ownerGuohao, decision, reason } = cityTakeover(state, damage, event);
      const conquest = {
        formerOwner: seat(),
        previousDefense: damage.previousDefense,
        reason,
        decision,
      };
      const losses = formatCityDamageLoss(damage);
      const prefix = event.conquest === "burning" ? "燃烧到期，" : "";
      if (toSeat === null) {
        addCity(event.propertyId, {
          actorSeat: damage.sourceSeat,
          damage,
          change: `${prefix}被攻陷，城池回到无主 · ${losses}`,
          damageLoss: losses,
          conquest,
          holding: null,
          cash: [],
          origin: event.conquest,
        });
        break;
      }
      if (holding === null) throw new Error("城池攻陷：接手者缺少持有记录");
      const { level, defense, burning } = holding;
      addCity(event.propertyId, {
        actorSeat: damage.sourceSeat,
        damage,
        change: `${prefix}被攻陷，${ownerGuohao}成为新城主${decision ? "（" + decision.reason + "）" : ""} · ${losses}`,
        damageLoss: losses,
        conquest,
        holding: { seat: toSeat, level, defense, burning },
        cash: [],
        origin: event.conquest,
      });
      break;
    }
    case "assetLiquidated":
      cursor.saleProceeds += event.amount;
      break;
    case "bankruptcySettled": {
      add({
        kind: "bankruptcy",
        ...(event.creditor === null && { payment: event }),
        seat: seat(),
        amountPaid: event.amountPaid,
        saleProceeds: cursor.saleProceeds,
        cashAfter: event.cashAfter,
      });
      cursor.saleProceeds = 0;
      break;
    }
    case "cashChanged": {
      const cityPayment = event.cityCashLoss ?? event.cityReward;
      if (event.cityIncomePropertyId !== undefined) {
        if (event.cityIncomeLevel === undefined) throw new Error("守城收益缺少结算等级");
        const payment = {
          seat: seat(),
          tileIndex: tile(event.cityIncomePropertyId),
          level: event.cityIncomeLevel,
          amount: event.delta,
        };
        const round = readout.find(
          (entry) => entry.kind === "round" && entry.number === event.round,
        );
        if (round?.kind === "round") {
          cursor.readout = readout.map((entry) =>
            entry === round
              ? {
                  ...round,
                  complete: event.lastCityIncome === true,
                  cash: [...round.cash, payment],
                }
              : entry,
          );
        } else {
          add({
            kind: "round",
            number: event.round,
            complete: event.lastCityIncome === true,
            cash: [payment],
          });
        }
      } else if (cityPayment !== undefined) {
        const cash = { seat: seat(), amount: event.delta };
        const payment: CityPayment =
          event.cityCashLoss !== undefined
            ? { ...cash, kind: "capitalLoss", toTreasury: event.cityCashLoss.toTreasury }
            : event.reason === "trend-expansion"
              ? { ...cash, kind: "expansion", cashAfter: cityPayment.cashAfter }
              : { ...cash, kind: cashKind(event.reason) };
        const { propertyId } = cityPayment;
        const tileIndex = tile(propertyId);
        const row = cursor.paymentIndex === undefined ? undefined : readout[cursor.paymentIndex];
        const paid = payment.kind === "capitalLoss" && { payment: event };
        if (
          row?.kind === "city" &&
          row.tileIndex === tileIndex &&
          (row.damage
            ? paymentForHit(event, row.damage, row.holding?.seat)
            : row.resumedPayment === true || payment.kind === "expansion")
        ) {
          cursor.readout = readout.map((entry) =>
            entry === row ? { ...row, ...paid, cash: [...row.cash, payment] } : entry,
          );
        } else {
          // 重连摘要可能已包含扣防。随后收到银两变动时补报此城的金额。
          addCity(propertyId, {
            ...paid,
            actorSeat: null,
            change: payment.kind === "capitalLoss" ? "都城攻陷" : "城池奖励",
            cash: [payment],
            resumedPayment: true,
          });
        }
      } else if (event.reason === "stock" || event.reason === "supply") {
        add({
          kind: "landingCash",
          ...(event.delta < 0 && { payment: event }),
          reason: event.reason,
          arrival: event.reason === "supply" ? eventArrival : null,
          seat: seat(),
          amount: event.delta,
        });
      }
      break;
    }
  }
}
