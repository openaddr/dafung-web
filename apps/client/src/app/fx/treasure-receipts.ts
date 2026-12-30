import { eventSeat } from "@dafung/core/engine/event-tiers";
import type { BroadcastEvent } from "@dafung/core/engine/broadcast-record";
import type { GameEvent } from "@dafung/core/engine/game-events";
import type { TreasureRecord } from "@dafung/core/engine/player-record";
import type { SeatPresentationState } from "@dafung/core/protocol/seat-record";
import type { TreasureDelivery, TreasureExplorationEvent } from "./presentation";

export type TreasureTrades = ReadonlyMap<TreasureDelivery, TreasureRecord>;
type Transfer = Extract<GameEvent, { kind: "treasureStolen" | "treasureTraded" }>;

/** 单件入手。交割或窃得的结果可晚于技能收入，仍指向同一次转手。 */
export interface TreasureGain {
  readonly seat: number;
  readonly treasure: TreasureRecord;
  readonly transfer?: Transfer;
  readonly prizeNumber?: number;
}

function treasureGainKey(event: GameEvent, seat: number | null, treasureId: string): string {
  return `${event.round}/${event.turn}/${seat}/${treasureId}`;
}

/** 窃取和交割都先派得宝。同一批有多次转手时，只把转移前最近一次得宝标为转手。 */
export function treasureTransfers(events: readonly BroadcastEvent[]) {
  const latestGains = new Map<string, Extract<GameEvent, { kind: "treasureGained" }>>();
  const transferredGains = new Map<GameEvent, Transfer>();
  const trades = new Map<TreasureDelivery, TreasureRecord>();
  const prizeNumbers = new Map<GameEvent, number>();
  let prize: { seat: number; treasures: readonly TreasureRecord[]; next: number } | undefined;
  for (const event of events) {
    if (event.kind === "contestPrizeGranted" && event.prize.kind === "treasure")
      prize = { ...event.prize, next: 0 };
    if (event.kind === "treasureGained") {
      // 确认领奖后才公开实发顺序。用实例编号核对，随后出售同一件也不会再算作领奖。
      if (prize) {
        if (prize.seat !== event.seat || prize.treasures[prize.next].id !== event.treasureId)
          throw new Error("竞赛得宝与领奖回执不符");
        prizeNumbers.set(event, ++prize.next);
        if (prize.next === prize.treasures.length) prize = undefined;
        continue;
      }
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
    transferredGains.set(gain, event);
    latestGains.delete(key);
  }
  if (prize) throw new Error("竞赛领奖缺少得宝回执");
  return {
    trades,
    transferredGains,
    prizeNumbers,
    isDeliveryTurn(event: GameEvent, seat: number) {
      for (const deal of trades.keys())
        if (deal.buyerSeat === seat && deal.turn === event.turn && deal.round === event.round)
          return true;
      return false;
    },
  };
}

export function treasureExplorationOf(
  state: SeatPresentationState,
  event: Extract<GameEvent, { kind: "treasureExplored" }>,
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
    treasureCount: event.treasureCount,
  };
}
