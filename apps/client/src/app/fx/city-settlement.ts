import { tileIndexOfProperty } from "@dafung/core/engine/board";
import { eventSeat, eventSeatPlayer } from "@dafung/core/engine/event-tiers";
import type { CityDamageOrigin } from "@dafung/core/engine/city-damage";
import type { GameEvent } from "@dafung/core/engine/game-events";
import type { CityBurning } from "@dafung/core/engine/model";
import type { SeatPresentationState } from "@dafung/core/protocol/seat-record";

interface CityCash {
  seat: number;
  amount: number;
}

interface CityPayment extends CityCash {
  kind: "purchase" | "damage" | "conquest" | "pool";
}

interface SettledHolding {
  seat: number;
  level: number;
  defense: number;
  burning: CityBurning | null;
}

export interface CitySettlementRow {
  readonly id: number;
  readonly tileIndex: number;
  readonly change: string;
  /** null 是归无主；未提供持有态的自动说明或恢复后到账只显示文字。 */
  readonly holding?: SettledHolding | null;
  readonly cash: readonly CityPayment[];
  readonly origin?: CityDamageOrigin;
  readonly resumedReward?: true;
}

export interface RoundSettlement {
  readonly number: number;
  readonly complete: boolean;
  readonly cash: readonly (CityCash & { tileIndex: number })[];
}

export interface CitySettlementReadout {
  readonly rows: readonly CitySettlementRow[];
  readonly rounds: readonly RoundSettlement[];
  readonly notice: string | null;
}

const EMPTY_READOUT: CitySettlementReadout = { rows: [], rounds: [], notice: null };

interface CitySettlementCursor {
  readout: CitySettlementReadout | null;
  nextRow: number;
}

export function createCitySettlementCursor(): CitySettlementCursor {
  return { readout: null, nextRow: 0 };
}

type CityDamage = Extract<GameEvent, { kind: "propertyDamaged" }>;

function damageChange(event: CityDamage): string {
  const prefix =
    event.origin !== "burning"
      ? ""
      : event.impact === "hit" && event.burning === null
        ? "燃烧结束，"
        : "燃烧到期，";
  if (event.impact === "demolished") return `${prefix}${event.previousLevel} → ${event.level} 级`;
  if (event.impact === "capitalBreached") return `${prefix}防御归零，都城仍由原城主持有`;
  return `${prefix}防御 ${event.previousDefense} → ${event.defense}`;
}

function cashKind(reason: string): CityPayment["kind"] {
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
  event: GameEvent,
  hasResultInBatch: boolean,
): void {
  const readout = cursor.readout ?? EMPTY_READOUT;
  const tile = (propertyId: string) => tileIndexOfProperty(state.board, propertyId);
  const seat = () => eventSeat(state.players, event);
  const addCity = (propertyId: string, row: Omit<CitySettlementRow, "tileIndex" | "id">) => {
    cursor.readout = {
      ...readout,
      rows: [...readout.rows, { ...row, tileIndex: tile(propertyId), id: cursor.nextRow++ }],
    };
  };

  switch (event.kind) {
    case "diceRolled":
    case "jinnangAnnounced":
    case "heroSkillActivated":
      if (!hasResultInBatch) cursor.readout = null;
      break;
    case "propertyBought": {
      const { level, defense, burning } = event.holding;
      const buyer = seat();
      addCity(event.propertyId, {
        change: "购地完成",
        holding: { seat: buyer, level, defense, burning },
        cash: [{ seat: buyer, amount: -event.price, kind: "purchase" }],
      });
      break;
    }
    case "propertyUpgraded": {
      const { level, defense, burning } = event.holding;
      addCity(event.propertyId, {
        change: `升至 ${event.newLevel} 级`,
        holding: { seat: seat(), level, defense, burning },
        cash: [],
      });
      break;
    }
    case "propertyRejected":
      addCity(event.propertyId, {
        change: event.reason === "maxed" ? "城池已满级" : "银两不足，本次未购地",
        cash: [],
      });
      break;
    case "propertyDamaged": {
      // 攻陷后的归属和防御由紧随扣防的易主事件报告。
      if (event.impact === "conquest") break;
      const { level, defense, burning } = event;
      addCity(event.propertyId, {
        change: damageChange(event),
        holding: { seat: seat(), level, defense, burning },
        cash: [],
        origin: event.origin,
      });
      break;
    }
    case "assetTransferred": {
      if (event.conquest === undefined) break;
      const { holding, toSeat } = event;
      const prefix = event.conquest === "burning" ? "燃烧到期，" : "";
      if (toSeat === null) {
        addCity(event.propertyId, {
          change: `${prefix}被攻陷，城池回到无主`,
          holding: null,
          cash: [],
          origin: event.conquest,
        });
        break;
      }
      if (holding === null) throw new Error("城池攻陷：接手者缺少持有记录");
      const { guohao } = eventSeatPlayer(state.players, toSeat, "攻陷接城");
      const { level, defense, burning } = holding;
      addCity(event.propertyId, {
        change: `${prefix}被攻陷，${guohao}成为新城主`,
        holding: { seat: toSeat, level, defense, burning },
        cash: [],
        origin: event.conquest,
      });
      break;
    }
    case "cashChanged": {
      if (event.cityIncomePropertyId !== undefined) {
        const lastRound = readout.rounds.at(-1);
        const existing = lastRound?.number === event.round ? lastRound : null;
        const payment = {
          seat: seat(),
          tileIndex: tile(event.cityIncomePropertyId),
          amount: event.delta,
        };
        const round: RoundSettlement = {
          number: event.round,
          complete: false,
          cash: existing === null ? [payment] : [...existing.cash, payment],
        };
        cursor.readout = {
          ...readout,
          rounds: [...(existing === null ? readout.rounds : readout.rounds.slice(0, -1)), round],
        };
      } else if (event.cityReward !== undefined) {
        const kind = cashKind(event.reason);
        const payment = { seat: seat(), amount: event.delta, kind };
        const { propertyId } = event.cityReward;
        const tileIndex = tile(propertyId);
        const index = readout.rows
          .map(
            (row) =>
              row.tileIndex === tileIndex &&
              (row.origin !== undefined || row.resumedReward === true),
          )
          .lastIndexOf(true);
        if (index === -1) {
          // 重连摘要可能已经包含扣防；随后到账仍显示此城的实际入账。
          addCity(propertyId, { change: "城池奖励", cash: [payment], resumedReward: true });
        } else {
          const row = readout.rows[index];
          const rows = readout.rows.slice();
          rows[index] = { ...row, cash: [...row.cash, payment] };
          cursor.readout = { ...readout, rows };
        }
      }
      break;
    }
    case "jinnangVoided":
      if (
        event.cardId === "火烧连营" &&
        event.result.kind === "whole" &&
        event.result.verdict === "voided"
      ) {
        cursor.readout = {
          ...readout,
          notice: `${state.players[seat()].guohao}打出识破，火烧连营失效`,
        };
      }
      break;
    case "roundEnded":
      cursor.readout = {
        ...readout,
        rounds: [...readout.rounds, { number: event.round, complete: false, cash: [] }],
      };
      break;
    case "roundStarted":
    case "gameOver": {
      const round = readout.rounds.at(-1);
      if (round !== undefined && !round.complete) {
        cursor.readout = {
          ...readout,
          rounds: [...readout.rounds.slice(0, -1), { ...round, complete: true }],
        };
      }
      break;
    }
  }
}
