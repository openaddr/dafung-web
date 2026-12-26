import { eventSeat } from "@dafung/core/engine/event-tiers";
import type { GameEvent } from "@dafung/core/engine/game-events";
import type { TreasureRecord } from "@dafung/core/engine/player-record";
import type { SeatPresentationState } from "@dafung/core/protocol/seat-record";
import type { BatchState } from "./cash-extract";
import type { TreasureDelivery, TreasureExplorationEvent } from "./presentation";

export type TreasureTrades = ReadonlyMap<TreasureDelivery, TreasureRecord>;

function treasureGainKey(event: GameEvent, seat: number | null, treasureId: string): string {
  return `${event.round}/${event.turn}/${seat}/${treasureId}`;
}

/** 窃取和交割都先派得宝。同一批有多次转手时，只把转移前最近一次得宝标为转手。 */
export function treasureTransfers(events: readonly GameEvent[]) {
  const latestGains = new Map<string, Extract<GameEvent, { kind: "treasureGained" }>>();
  const transferredGains = new Map<GameEvent, "treasureStolen" | "treasureTraded">();
  const trades = new Map<TreasureDelivery, TreasureRecord>();
  for (const event of events) {
    if (event.kind === "treasureGained") {
      latestGains.set(treasureGainKey(event, event.seat, event.treasureId), event);
      continue;
    }
    if (event.kind !== "treasureStolen" && event.kind !== "treasureTraded") continue;
    const seat = event.kind === "treasureStolen" ? event.seat : event.buyerSeat;
    const key = treasureGainKey(event, seat, event.treasureId);
    const gain = latestGains.get(key);
    if (gain === undefined) {
      const action = event.kind === "treasureStolen" ? "夺宝" : "珍宝交割";
      throw new Error(`${action}缺少得宝回执：${event.treasureId}`);
    }
    if (event.kind === "treasureTraded") trades.set(event, gain.treasure);
    transferredGains.set(gain, event.kind);
    latestGains.delete(key);
  }
  return {
    trades,
    transferredGains,
    isDeliveryTurn(event: GameEvent, seat: number) {
      for (const deal of trades.keys())
        if (deal.buyerSeat === seat && deal.turn === event.turn && deal.round === event.round)
          return true;
      return false;
    },
  };
}

export function treasureExplorationOf(
  state: BatchState,
  event: Extract<GameEvent, { kind: "treasureExplored" }>,
  events: readonly GameEvent[],
  index: number,
): TreasureExplorationEvent {
  const seat = eventSeat(state.players, event);
  // 事件批从批首顺推。首份摘要和播报只有批末持有记录，扣回本次判词之后的转手。
  const before = state.previousPlayers;
  let treasureCount = (before == null ? state.players : before)[seat].treasures.length;
  const step = before == null ? -1 : 1;
  for (let i = before == null ? events.length - 1 : 0; i !== index; i += step) {
    const change = events[i];
    if (change.kind === "gameStarted") treasureCount = change.openingAssets[seat].treasures.length;
    if (change.kind === "treasureGained" && change.seat === seat) treasureCount += step;
    if (
      (change.kind === "treasureReserved" && change.seat === seat) ||
      (change.kind === "treasureTraded" && !change.fromReserve && change.sellerSeat === seat) ||
      (change.kind === "treasureStolen" && change.victimSeat === seat) ||
      (change.kind === "assetLiquidated" &&
        change.asset.kind === "treasure" &&
        change.seat === seat)
    )
      treasureCount -= step;
    if (change.kind === "bankruptcySwept" && change.creditor !== null) {
      if (change.creditor.seat === seat) treasureCount += step * change.creditor.treasures.length;
      if (change.seat === seat) treasureCount -= step * change.creditor.treasures.length;
    }
  }
  return explorationAt(state, event, treasureCount);
}

/** 探宝后的持有数由结算当时的公开记录或当批事件提供。 */
export function explorationAt(
  state: SeatPresentationState,
  event: Extract<GameEvent, { kind: "treasureExplored" }>,
  treasureCount: number,
): TreasureExplorationEvent {
  const seat = eventSeat(state.players, event);
  const { guohao, colorIndex } = state.players[seat];
  return {
    kind: "treasureExploration",
    gameId: state.gameId,
    turn: event.turn,
    seat,
    tileIndex: event.tileIndex,
    guohao,
    colorIndex,
    cityName: state.board.at(event.tileIndex).name,
    outcome: event.outcome,
    treasureCount,
  };
}
