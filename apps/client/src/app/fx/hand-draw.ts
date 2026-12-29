import { eventSeat } from "@dafung/core/engine/event-tiers";
import type { BroadcastEvent } from "@dafung/core/engine/broadcast-record";
import type { GameEvent } from "@dafung/core/engine/game-events";
import { pursuitTargetOf } from "@dafung/core/engine/world-trend";
import { foldEventBatch } from "@dafung/core/protocol/event-fold";
import type { SeatSnapshot } from "@dafung/core/protocol/seat-record";
import type { HandDrawEvent, PresentationEvent, SeatChange } from "./presentation";
import type { BroadcastAction, BroadcastGroup } from "./recent-broadcast";
import type { StrikePlayback } from "./city-strike";

/** 起手另随开局。制衡换牌归主动技，只有摸牌阶段与大势补牌进入这里。 */
export function publicDraw(
  event: BroadcastEvent,
  seq: number,
  { source, pursuitFrom }: Pick<BroadcastAction, "source" | "pursuitFrom">,
) {
  if (event.kind === "trendRestUnpaid")
    return { seq, origin: "trend-rest", seats: event.seats, count: 0 } as const;
  if (
    event.kind !== "jinnangDrawn" &&
    event.kind !== "jinnangExhausted" &&
    event.kind !== "turnDrawSkipped"
  )
    return;
  const { seat } = event;
  if (seat === null) throw new Error("摸牌缺少收牌席");
  if (event.kind === "turnDrawSkipped") return { seq, origin: "turn", seat, count: null } as const;
  const count = event.kind === "jinnangDrawn" ? event.count : 0;
  if (event.kind === "jinnangDrawn" ? event.origin === "trend-pursuit" : pursuitFrom !== undefined)
    return { seq, origin: "trend-pursuit", seat, count } as const;
  if (event.kind === "jinnangDrawn") {
    if (event.origin === "trend-rest" || event.origin === "trend-trade")
      return { seq, origin: event.origin, seats: [seat], count } as const;
    if (event.origin !== undefined) return;
  } else if (source.kind === "trade") {
    // 公道交割摸不到牌只发锦囊已空，沿用本次卖家的成交回执。
    return { seq, origin: "trend-trade", seats: [seat], count } as const;
  }
  if (source.kind === "settlement") return { seq, origin: "turn", seat, count } as const;
  return undefined;
}

/** 只换目标与空堆均没有入手演出，随本次城损归账揭晓。 */
export function pursuitPending(
  { id, strike, draw }: BroadcastAction,
  through: number | undefined,
  pending: StrikePlayback["pending"],
) {
  const reveal = draw?.origin === "trend-pursuit" && draw.count > 0 ? draw.seq : id;
  return (
    (through !== undefined && reveal > through) ||
    pending.some((row) => row.kind === "strikeResult" && row.strike === strike?.target)
  );
}

/** 结算与下次摸牌可能同批到达。原大势区保留到新一轮首个实际回合结束。 */
export function trendDraws(
  groups: readonly BroadcastGroup[],
  { trend, round, turnNumber: turn }: Pick<SeatSnapshot, "trend" | "round" | "turnNumber">,
  through: number | undefined,
  { pending }: StrikePlayback,
) {
  const visible = (group: BroadcastGroup) =>
    group.actions.flatMap(({ draw }) =>
      draw && (through === undefined || draw.seq <= through) ? [draw] : [],
    );
  const current = groups.find((group) => group.kind === "turn" && group.turn === turn);
  const pursuit = trend === null ? undefined : pursuitTargetOf(trend);
  if (pursuit !== undefined) {
    const actions = groups.flatMap((group) => group.actions);
    let target: number | null = pursuit;
    // 副本可能已跨回合。按公开行动从新到旧退回尚未结清的交接，火烧只等整组一次。
    for (const action of actions) {
      if (action.source.seat !== target || action.pursuitFrom === undefined) continue;
      if (!pursuitPending(action, through, pending)) break;
      target = action.pursuitFrom;
    }
    const action =
      through === undefined ? current?.actions[0] : actions.find(({ id }) => id <= through);
    const transfer =
      action?.source.seat === target && action.pursuitFrom !== undefined
        ? {
            from: action.pursuitFrom,
            count: action.draw?.origin === "trend-pursuit" ? action.draw.count : null,
          }
        : null;
    return { origin: "trend-pursuit", target, transfer } as const;
  }
  const opening =
    current &&
    visible(current)
      .reverse()
      .find((draw) => draw.origin === "turn");
  if (trend?.name === "五谷丰登" && trend.phase === "active" && current?.round === round && opening)
    return {
      origin: "harvest",
      round,
      seats: [opening.seat],
      count: opening.count,
      opening: undefined,
    } as const;
  for (const group of groups) {
    if (group.turn < turn - 1) break;
    if (group.turn > turn) continue;
    const next = group.turn < turn ? opening : undefined;
    if (group.kind === "roundEnd") {
      if (pending.some((row) => row.kind === "cityIncome" && row.round === group.round)) continue;
      const rest = visible(group)
        .flatMap((draw) => (draw.origin === "trend-rest" ? [draw] : []))
        .reverse();
      if (rest.length)
        return {
          origin: "trend-rest" as const,
          count: rest[0].count,
          round: group.round,
          seats: rest.flatMap(({ seats }) => seats),
          opening: next,
        };
    }
    if (group.kind === "turn") {
      for (const { id, trade, draw, march } of group.actions) {
        if (through !== undefined && id > through) continue;
        if (march?.arrival) return null;
        if (!trade) continue;
        if (draw?.origin !== "trend-trade" || (through !== undefined && draw.seq > through))
          return null;
        if (pending.some((row) => row.kind === "treasureTraded" && row.payment === trade.payment))
          return null;
        return { ...draw, round: group.round, opening: next };
      }
    }
  }
  return null;
}

/** 拦检收窗只定意向。席位张数、未查看牌和详情都跟随实际离手的牌位。 */
export function spentJinnangCards(event: GameEvent, seats: readonly unknown[]) {
  if (event.kind === "skillActivated" && event.skillKind === "exchange") {
    const seat = eventSeat(seats, event);
    return event.discardedCardIds.map((_, i) => ({ seat, handIndex: event.handIndices?.[i] }));
  }
  if (event.kind === "jinnangAnnounced" && !event.reaction)
    return [{ seat: eventSeat(seats, event), handIndex: event.handIndex }];
  if (event.kind === "dismantleResolved" && event.discardedCardId !== null)
    return [{ seat: event.targetSeat, handIndex: event.handIndex }];
  if (event.kind === "marchArrived" && event.interceptedBy) return [event.interceptedBy];
  if (event.kind === "reactionAnswered" && event.spentCards) return event.spentCards;
  return [];
}

/** 席位条和未查看牌位共用同一份变动。按批首或起手资产顺推，出局清空也能保留前值。 */
export function recordHandChanges(
  previous: SeatSnapshot | null | undefined,
  changes: SeatChange[],
  events: readonly GameEvent[],
) {
  // 只在真正拦停时按本席的事件前缀读取亮牌前的局面。合批中可能已有破产弃牌或洗牌。
  let before = previous;
  let start = 0;
  let hands = previous?.players.map(({ jinnangHandCount: count, skipNextDraw }) => ({
    count,
    skipNextDraw,
  }));
  return (index: number, seq: number, first: PresentationEvent | undefined) => {
    const event = events[index];
    if (event.kind === "gameStarted") {
      hands = event.openingAssets.map(({ jinnangHandCount: count }) => ({
        count,
        skipNextDraw: false,
      }));
      return;
    }
    // 首份摘要前没有可回放的牌位，起手锦囊由 gameStarted 建立。
    const seats = hands;
    if (!seats) return;
    const record = (seat: number, change: NonNullable<SeatChange["hand"]>["change"]) => {
      const hand = seats[seat];
      let interception: SeatChange["interception"];
      if (event.kind === "marchArrived" && before != null) {
        before = foldEventBatch(before, events.slice(start, index));
        start = index;
        if (before.lastMove === null) throw new Error("拦停前缺少拦检城");
        interception = {
          mover: eventSeat(seats, event),
          turn: event.turn,
          inspectionTile: before.lastMove.landIndex,
          targetTileIndex: before.marchTargetTileIndex,
          hand: before.players[seat].jinnangHand,
          jinnangDeckCount: before.jinnangDeckCount,
          jinnangDiscard: before.jinnangDiscard,
        };
      }
      changes.push({
        seq,
        seat,
        cash: 0,
        hand: { ...hand, change },
        ...(interception && { interception }),
      });
      return hand;
    };
    switch (event.kind) {
      case "skillFired":
      case "jinnangDrawn":
        if (event.kind === "skillFired" && event.borrowed === undefined) break;
        if (first?.kind !== "handDraw") throw new Error("获得锦囊缺少入手演出");
        record(first.seat, first).count += first.count;
        break;
      case "jinnangAnnounced":
      case "skillActivated":
      case "dismantleResolved":
      case "reactionAnswered":
      case "marchArrived":
        for (const { seat, handIndex } of spentJinnangCards(event, seats))
          record(seat, { kind: "spend", handIndex }).count--;
        break;
      case "jinnangInflicted":
      case "turnDrawSkipped":
        if (first?.kind !== "drawStatus") throw new Error("兵粮寸断缺少席位状态");
        record(first.seat, { kind: "drawStatus" }).skipNextDraw = first.skipNextDraw;
        break;
      case "playerBankrupt": {
        const hand = record(eventSeat(seats, event), { kind: "clear" });
        hand.count = 0;
        hand.skipNextDraw = false;
        break;
      }
    }
  };
}

type HandDrawCue =
  | { kind: "count"; seat: number }
  | { kind: "entry" }
  | { kind: "rack" | "glow"; handIndex: number };

/** 触区先按副本就位。提取时登记实际牌位，播放器交接该次摸牌后才允许飞入。 */
export class HandDraws {
  private cards: { handIndex: number; stage: HandDrawEvent | "fly" | "glow" }[] = [];
  private counts: number[] = [];

  get pending() {
    return this.cards.length !== 0 || this.counts.length !== 0;
  }

  clear() {
    this.cards = [];
    this.counts = [];
    if (layer !== null && layer.draws === this) layer.reset();
  }

  prepare(selfSeat: number, changes: readonly SeatChange[]) {
    for (const { seat, hand } of changes) {
      if (seat !== selfSeat || !hand) continue;
      const { change } = hand;
      if (change.kind === "handDraw") {
        for (let i = 0; i < change.count; i++)
          this.cards.push({ handIndex: hand.count + i, stage: change });
      } else if (change.kind === "spend") {
        const { handIndex } = change;
        if (handIndex === undefined) throw new Error("本席扣除锦囊缺少原牌位");
        this.cards = this.cards.filter((card) => card.handIndex !== handIndex);
        for (const card of this.cards) if (card.handIndex > handIndex) card.handIndex--;
      } else if (change.kind === "clear") this.cards = [];
    }
  }

  show(event: HandDrawEvent) {
    if (!event.self) this.counts.push(event.seat);
    else for (const card of this.cards) if (card.stage === event) card.stage = "fly";
  }

  /** 一张牌只飞一次。飞向入口的牌继续等自己的牌位首次可见。 */
  reveal(visible: ReadonlySet<number>): HandDrawCue[] {
    const cues: HandDrawCue[] = this.counts.map((seat) => ({ kind: "count", seat }));
    this.counts = [];
    this.cards = this.cards.filter((card) => {
      if (typeof card.stage !== "string") return true;
      if (visible.has(card.handIndex)) {
        cues.push({ kind: card.stage === "fly" ? "rack" : "glow", handIndex: card.handIndex });
        return false;
      }
      if (card.stage === "fly") cues.push({ kind: "entry" });
      card.stage = "glow";
      return true;
    });
    return cues;
  }
}

/** 和席位视图同挂同卸。布局提交前到达的提示留给手牌架首帧。 */
interface HandDrawLayer {
  draws: HandDraws;
  refresh: () => void;
  reset: () => void;
}

let layer: HandDrawLayer | null = null;

export function attachHandDraws(current: HandDrawLayer) {
  layer = current;
  return () => {
    current.draws.clear();
    layer = null;
  };
}

export function refreshHandDraws() {
  if (layer !== null && layer.draws.pending) layer.refresh();
}
