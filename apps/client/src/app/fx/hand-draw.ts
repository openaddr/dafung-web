import { eventSeat } from "@dafung/core/engine/event-tiers";
import type { BroadcastEvent } from "@dafung/core/engine/broadcast-record";
import type { GameEvent } from "@dafung/core/engine/game-events";
import { JINNANG_TURN_DRAW } from "@dafung/core/engine/jinnang";
import { pursuitTargetOf, restAttackersOf } from "@dafung/core/engine/world-trend";
import { restSeatsOf } from "@dafung/core/engine/trend-rest";
import { foldEventBatch } from "@dafung/core/protocol/event-fold";
import type { SeatSnapshot } from "@dafung/core/protocol/seat-record";
import type { HandDrawEvent, PresentationEvent, SeatChange } from "./presentation";
import type { PublicAction, PublicActionGroup } from "./public-actions";
import type { StrikePlayback } from "./city-strike";

/** 只认这次主动技公开弃置的锦囊，不取新牌和持牌席的原牌位。 */
export function exchangeDiscard({ source, receipts }: Pick<PublicAction, "source" | "receipts">) {
  if (source.kind !== "skill") return;
  for (const row of receipts)
    if (row.kind === "notice" && row.outcome?.kind === "exchange") return row.outcome.discarded;
  return undefined;
}

/** 只找实际中计的那一笔。后续回合可再次中计，不能越过本次跳摸的公开序号。 */
function skipDrawSource(
  { log, players }: SeatSnapshot,
  groups: readonly PublicActionGroup[],
  seat: number,
  before: number | undefined,
) {
  for (const { actions, waitingDraws } of groups) {
    for (const { receipts } of actions) {
      for (const row of receipts) {
        if (row.kind !== "notice" || row.seat !== seat || row.outcome?.kind !== "skipDraw")
          continue;
        if (row.seq === undefined) throw new Error("兵粮寸断缺少生效序号");
        if (before === undefined || row.seq < before) return row.outcome.sourceSeat;
      }
    }
    const carried = waitingDraws?.find(
      (entry) => entry.targetSeat === seat && (before === undefined || entry.seq < before),
    );
    if (carried) return carried.sourceSeat;
  }
  // 八席或连续额外回合可让原计离开近期行动。只查中计席，从末行逆读到这一计。
  for (let i = log.length - 1; i >= 0; i--) {
    const { broadcast } = log[i];
    if (!broadcast) continue;
    for (let j = broadcast.length - 1; j >= 0; j--) {
      const fact = broadcast[j];
      if (before !== undefined && fact.seq >= before) continue;
      if (fact.kind === "jinnangInflicted" && fact.targetSeat === seat)
        return eventSeat(players, fact);
      if ((fact.kind === "turnDrawSkipped" || fact.kind === "playerBankrupt") && fact.seat === seat)
        throw new Error("不能沿用已清除的兵粮寸断");
    }
  }
  throw new Error("跳过摸牌缺少施计者");
}

/** 待生效斜杠与持牌数共用下一次手牌变化前的读数。跳摸时原位换成本回合的结果。 */
export function seatDraw(
  snapshot: SeatSnapshot,
  groups: readonly PublicActionGroup[],
  seat: number,
  next: SeatChange | undefined,
  opening: Extract<ReturnType<typeof publicDraw>, { origin: "turn" }> | undefined,
) {
  const waiting = next?.hand ? next.hand.skipNextDraw : snapshot.players[seat].skipNextDraw;
  if (!waiting) {
    if (opening?.seat !== seat) return;
    if (opening.count !== null)
      return { kind: "draw", count: opening.count, extra: opening.extra } as const;
  }
  const source = skipDrawSource(snapshot, groups, seat, waiting ? next?.seq : opening?.seq);
  const { guohao, colorIndex } = snapshot.players[source];
  return { kind: waiting ? "waiting" : "skipped", guohao, colorIndex } as const;
}

/** 起手另随开局。实际入手按事件来源归组，摸空时从本次行动识别来源。 */
export function publicDraw(
  event: BroadcastEvent,
  seq: number,
  action: Pick<PublicAction, "source" | "pursuitFrom" | "receipts"> | null,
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
  if (event.kind === "turnDrawSkipped")
    return { seq, origin: "turn", seat, count: null, extra: 0 } as const;
  const count = event.kind === "jinnangDrawn" ? event.count : 0;
  if (event.kind === "jinnangDrawn") {
    if (event.origin === "trend-rest" || event.origin === "trend-trade")
      return { seq, origin: event.origin, seats: [seat], count } as const;
    if (event.origin === "exchange" && action?.source.seat !== seat)
      throw new Error("制衡换入与弃牌席不符");
    if (event.origin !== "turn") return { seq, origin: event.origin, seat, count } as const;
  } else if (action?.pursuitFrom !== undefined) {
    // 摸空只发锦囊已空，沿用本次追击或成交的公开原因。
    return { seq, origin: "trend-pursuit", seat, count } as const;
  } else if (action?.source.kind === "trade") {
    return { seq, origin: "trend-trade", seats: [seat], count } as const;
  }
  // 只有摸牌阶段的实得可以拆出五谷加摸。制衡、起手和补牌各有自己的来源。
  return {
    seq,
    origin: "turn",
    seat,
    count,
    extra: Math.max(0, count - JINNANG_TURN_DRAW),
  } as const;
}

/** 只换目标与空堆均没有入手演出，随本次城损归账揭晓。 */
export function pursuitPending(
  { id, strike, draw }: PublicAction,
  through: number | undefined,
  pending: StrikePlayback["pending"],
) {
  const reveal = draw?.origin === "trend-pursuit" && draw.count > 0 ? draw.seq : id;
  return (
    (through !== undefined && reveal > through) ||
    pending.some((row) => row.kind === "strikeResult" && row.strike === strike?.target)
  );
}

/** 牌和席位同拍。成交跟随卖家归账，没能补牌的追击仍随该次城损揭晓。 */
export function visibleDraw(
  action: PublicAction,
  through: number | undefined,
  pending: StrikePlayback["pending"],
) {
  const { draw, trade } = action;
  if (!draw) return;
  if (draw.origin === "trend-pursuit")
    return pursuitPending(action, through, pending) ? undefined : draw;
  // 货款到账后，轮末守城收益前还会停留一拍。补牌跟着该笔交割，无须等这段停留结束。
  if (draw.origin === "trend-trade" && trade) {
    if (pending.some((row) => row.kind === "treasureTraded" && row.payment === trade.payment))
      return;
    if (through !== undefined && trade.seq > through) return;
  } else if (through !== undefined && draw.seq > through) return;
  return draw;
}

/** 追击补牌只留一手。轮末补给和成交补牌可留到下回合摸牌，摸牌由 seatDraw 单列。 */
export function seatSupplements(
  groups: readonly PublicActionGroup[],
  through: number | undefined,
  pending: StrikePlayback["pending"],
) {
  const supplements = new Map<
    number,
    { origin: "trend-rest" | "trend-trade" | "trend-pursuit"; count: number }
  >();
  let opening = false;
  for (const { kind, actions } of groups) {
    if (kind === "roundStart") continue;
    for (const action of actions) {
      if (through !== undefined && action.id > through) continue;
      const draw = visibleDraw(action, through, pending);
      if (kind === "turn" && draw?.origin === "turn" && !opening) {
        opening = true;
        break;
      }
      if (draw?.origin === "trend-pursuit" && !opening && draw.count > 0)
        supplements.set(draw.seat, { origin: draw.origin, count: draw.count });
      if (draw?.origin === "trend-rest" || (draw?.origin === "trend-trade" && action.trade)) {
        if (draw.count > 0)
          for (const seat of draw.seats)
            supplements.set(seat, { origin: draw.origin, count: draw.count });
      }
      if (kind === "turn") return supplements;
    }
    if (supplements.size) break;
  }
  return supplements;
}

/** 只把当场已揭晓的补牌与追击交给活动栏。轮末补给随受益席入手和战报交付。 */
export function trendDraws(
  groups: readonly PublicActionGroup[],
  {
    trend,
    round,
    turnNumber: turn,
    players,
  }: Pick<SeatSnapshot, "trend" | "round" | "turnNumber" | "players">,
  through: number | undefined,
  { pending }: StrikePlayback,
) {
  if (trend?.phase !== "active") return null;
  const attackers = restAttackersOf(trend);
  if (attackers !== null) {
    // 连续收到多笔行动时，只撤回尚未亮出的首次进攻。归座时直接读取已交付的资格。
    const hidden = new Set<number>();
    if (through !== undefined) {
      for (const group of groups) {
        if (group.round < trend.startRound) break;
        for (const { id, restAttack } of group.actions) {
          if (id <= through) break;
          if (restAttack !== undefined) hidden.add(restAttack);
        }
      }
    }
    const restAttackers = attackers.filter((seat) => !hidden.has(seat));
    return {
      origin: "trend-rest",
      seats: restSeatsOf({ ...trend, restAttackers }, players)!,
    } as const;
  }
  const current = groups.find((group) => group.kind === "turn" && group.turn === turn);
  const pursuit = pursuitTargetOf(trend);
  if (pursuit !== undefined) {
    const actions = groups
      .filter((group) => group.round >= trend.startRound)
      .flatMap((group) => group.actions);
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
  if (trend.name !== "五谷丰登" && trend.name !== "百业兴旺") return null;
  const opening = current?.actions
    .map((action) => visibleDraw(action, through, pending))
    .reverse()
    .find((draw) => draw?.origin === "turn");
  if (trend.name === "五谷丰登")
    return opening && current?.round === round
      ? {
          origin: "harvest" as const,
          round,
          seats: [opening.seat],
          count: opening.count,
          extra: opening.extra,
          opening: undefined,
        }
      : null;
  for (const group of groups) {
    if (group.round < trend.startRound || group.turn < turn - 1) break;
    if (group.turn > turn) continue;
    if (group.kind === "turn") {
      for (const action of group.actions) {
        const { id, trade, march } = action;
        if (through !== undefined && id > through) continue;
        if (march?.arrival) return null;
        if (!trade) continue;
        const draw = visibleDraw(action, through, pending);
        if (draw?.origin !== "trend-trade") return null;
        return {
          origin: draw.origin,
          seats: draw.seats,
          count: draw.count,
          round: group.round,
          opening: group.turn < turn ? opening : undefined,
        };
      }
    }
  }
  return null;
}

/** 拦停由落点事件扣牌。席位张数、未查看牌和详情都跟随实际离手的牌位。 */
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
  // 拦停、退场和本席补牌前按事件前缀还原当时局面。合批中可能已有易主、弃牌或洗牌。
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
      let departure: SeatChange["departure"];
      let beforeBonus: readonly string[] | undefined;
      if (
        event.kind === "jinnangDrawn" &&
        (event.origin === "trend-trade" ||
          event.origin === "trend-rest" ||
          event.origin === "trend-pursuit") &&
        change.kind === "handDraw" &&
        change.self &&
        before != null
      ) {
        // 同批可能已扣掉旧牌。只截本席入手前的牌列，不能按旧张数截取批末手牌。
        before = foldEventBatch(before, events.slice(start, index));
        start = index;
        beforeBonus = before.players[seat].jinnangHand;
      }
      if (event.kind === "marchArrived" && before != null) {
        before = foldEventBatch(before, events.slice(start, index));
        start = index;
        if (before.lastMove === null) throw new Error("拦停前缺少拦检城");
        interception = {
          mover: eventSeat(seats, event),
          turn: event.turn,
          inspectionTile: before.lastMove.landIndex,
          hand: before.players[seat].jinnangHand,
          jinnangDeckCount: before.jinnangDeckCount,
          jinnangDiscard: before.jinnangDiscard,
        };
      }
      if (event.kind === "playerBankrupt" && before != null) {
        // 先交回城池，再移交珍宝，最后出局。攻陷导致的易主已单独结清。
        const sweep = events.findIndex(
          (entry) =>
            entry.seat === seat &&
            (entry.kind === "bankruptcySwept" ||
              (entry.kind === "assetTransferred" && entry.conquest === undefined)),
        );
        if (sweep < start) throw new Error("破产退场缺少扫账前的持有记录");
        before = foldEventBatch(before, events.slice(start, sweep));
        start = sweep;
        const { capitalIndex, properties, heldSkills, treasures } = before.players[seat];
        departure = {
          capitalIndex,
          properties,
          heldSkills,
          treasures,
          turn: event.turn,
          creditorSeat: event.creditorSeat,
        };
      }
      changes.push({
        seq,
        seat,
        cash: 0,
        hand: { ...hand, change, ...(beforeBonus && { beforeBonus }) },
        ...(interception && { interception }),
        ...(departure && { departure }),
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
