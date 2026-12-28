import { tileIndexOfProperty } from "@dafung/core/engine/board";
import { eventSeat } from "@dafung/core/engine/event-tiers";
import { fullDefenseOf } from "@dafung/core/engine/defense";
import { formatCityDamageLoss, type CityDamageOrigin } from "@dafung/core/engine/city-damage";
import type { BroadcastEvent } from "@dafung/core/engine/broadcast-record";
import type { GameEvent } from "@dafung/core/engine/game-events";
import type { HoldingRecord, TreasureRecord } from "@dafung/core/engine/player-record";
import type { SeatPresentationState } from "@dafung/core/protocol/seat-record";
import type { ArrivalContext } from "./presentation";
import { cityTakeover, type CityDecision } from "./city-strike";
import type { BroadcastNotice, BroadcastResponse } from "./broadcast-notice";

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
  /** 多城摘要逐城标明这次实扣，降级或易主后不能用余防反推。 */
  readonly damageLoss?: string;
  /** 升降级的前值来自本笔回执，升级截顶时无法从新值反推。 */
  readonly previous?: Pick<HoldingRecord, "level" | "defense">;
  readonly conquest?: {
    formerOwner: number;
    previousDefense: number;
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
  readonly cash: readonly (CityCash & { tileIndex: number })[];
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
}

export interface BankruptcySettlement {
  readonly kind: "bankruptcy";
  readonly seat: number;
  readonly amountPaid: number;
  readonly saleProceeds: number;
  readonly cashAfter: number;
}

type SettlementEntry =
  | CitySettlementRow
  | RoundSettlement
  | LandingCashSettlement
  | TreasureTradeSettlement
  | BankruptcySettlement
  | (BroadcastNotice & { readonly kind: "notice"; readonly response?: BroadcastResponse });

export type CitySettlementReadout = readonly (SettlementEntry & {
  readonly id: number;
  readonly turn: number;
})[];

interface CitySettlementCursor {
  readout: CitySettlementReadout | null;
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

type CityDamage = Extract<GameEvent, { kind: "propertyDamaged" }>;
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
  { buyerSeat, sellerSeat, turn, price }: TreasureTrade,
  treasure: TreasureRecord,
): void {
  const { visit } = cursor;
  const arrival =
    visit !== null &&
    visit.turn === turn &&
    visit.seat === buyerSeat &&
    visit.sellerSeat === sellerSeat
      ? { seat: visit.seat, turn: visit.turn, tileIndex: visit.tileIndex }
      : null;
  appendEntry(cursor, turn, { kind: "trade", arrival, buyerSeat, sellerSeat, treasure, price });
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

function cashKind(reason: string): CityRewardKind {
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
      // 攻陷后的归属和防御由紧随扣防的易主事件报告。
      if (event.impact === "conquest") break;
      const { level, defense, burning, shield } = event;
      const damageLoss = formatCityDamageLoss(event);
      addCity(event.propertyId, {
        actorSeat: event.sourceSeat,
        change: damageChange(event, damageLoss),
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
      if (
        previousEvent?.kind !== "propertyDamaged" ||
        previousEvent.impact !== "conquest" ||
        previousEvent.propertyId !== event.propertyId
      )
        throw new Error(`城池攻陷缺少实扣回执：${event.propertyId}`);
      const { holding, toSeat } = event;
      const { ownerGuohao, decision } = cityTakeover(state, previousEvent, event);
      const conquest = {
        formerOwner: seat(),
        previousDefense: previousEvent.previousDefense,
        decision,
      };
      const losses = formatCityDamageLoss(previousEvent);
      const prefix = event.conquest === "burning" ? "燃烧到期，" : "";
      if (toSeat === null) {
        addCity(event.propertyId, {
          actorSeat: previousEvent.sourceSeat,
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
        actorSeat: previousEvent.sourceSeat,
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
        const payment = {
          seat: seat(),
          tileIndex: tile(event.cityIncomePropertyId),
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
        const row = readout.filter((entry) => entry.kind !== "notice").at(-1);
        if (
          row?.kind === "city" &&
          row.tileIndex === tileIndex &&
          (row.origin !== undefined || row.resumedPayment === true || payment.kind === "expansion")
        ) {
          cursor.readout = readout.map((entry) =>
            entry === row ? { ...row, cash: [...row.cash, payment] } : entry,
          );
        } else {
          // 重连摘要可能已包含扣防。随后收到银两变动时补报此城的金额。
          addCity(propertyId, {
            actorSeat: null,
            change: payment.kind === "capitalLoss" ? "都城攻陷" : "城池奖励",
            cash: [payment],
            resumedPayment: true,
          });
        }
      } else if (event.reason === "stock" || event.reason === "supply") {
        add({
          kind: "landingCash",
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
