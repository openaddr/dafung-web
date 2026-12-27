import { eventSeat } from "@dafung/core/engine/event-tiers";
import type { GameEvent } from "@dafung/core/engine/game-events";
import { foldEventBatch } from "@dafung/core/protocol/event-fold";
import type { SeatSnapshot } from "@dafung/core/protocol/seat-record";
import type { HandDrawEvent, PresentationEvent, SeatChange } from "./presentation";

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
