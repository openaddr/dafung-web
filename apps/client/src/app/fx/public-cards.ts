import { eventSeat, eventSeatPlayer } from "@dafung/core/engine/event-tiers";
import type { GameEvent } from "@dafung/core/engine/game-events";
import { jinnangCardOf } from "@dafung/core/engine/jinnang";
import type { JinnangReactionView, MarchReactionView } from "@dafung/core/engine/reaction-window";
import type { TreasureRecord } from "@dafung/core/engine/player-record";
import type { SeatSnapshot, SeatReaction } from "@dafung/core/protocol/seat-record";
import { visibleStrikeAction } from "./action-visibility";
import type { CardAim, CityStrike, StrikePlayback } from "./city-strike";
import { actionCounterChain, announcedCards, spentCounter } from "./counter-chain";
import type { TreasureExplorationEvent } from "./presentation";
import type { PublicAction, PublicActionGroup } from "./public-actions";
import type { SoundEvent } from "./sound-clips";

// jinnang-motion.css 棋边动作的重音进度，峰值用成品开播后的毫秒数。
export const pawnSoundTiming = {
  marchBonus: { progress: 0.26, peakMs: 33 },
  extraTurn: { progress: 0.78, peakMs: 41 },
  stealTreasure: { progress: 0.79, peakMs: 5 },
  cityDamageBonus: { progress: 0.41, peakMs: 70 },
  skipDraw: { progress: 0.36, peakMs: 73 },
} satisfies Partial<Record<SoundEvent | "extraTurn", { progress: number; peakMs: number }>>;
export type PawnSound = keyof typeof pawnSoundTiming;

export function pawnSound(pawn: PawnSound) {
  return { kind: "sound", event: pawn === "extraTurn" ? "stamp" : pawn, pawn } as const;
}

export interface PublicCard {
  seat: number;
  cardId: string;
}

export interface JinnangPublicCards {
  kind: "jinnang";
  root: PublicCard;
  /** 只挂在窃玉偷香实际生效的那一帧，未决牌和整张作废不含珍宝。 */
  theft?: { victimSeat: number; treasure: TreasureRecord };
  /** 仅生效帧携带公开的弃牌名。原牌位留在持牌席，空手为 null。 */
  dismantle?: { targetSeat: number; discardedCardId: string | null };
  /** 原计宣布时的出手城格，和火烧连营的火源分别保留。 */
  sourceTileIndex: number;
  /** 有响应窗的原牌按局内窗号关联各环。无窗的出牌各自独立。 */
  rootSeq: number | null;
  /** 直接结算的横征没有窗号，亮牌与逐席扣款沿用同一公开行动号。 */
  levyActionId?: number;
  responses: readonly PublicCard[];
  negatesRoot: boolean;
  targets: ReturnType<typeof publicTargets>;
  stage: "waiting" | "settling" | "played" | "voided" | "failed" | "restored";
}

type InspectionPublicCards = {
  kind: "inspection";
  sourceTileIndex: number;
  tileIndex: number;
} & (
  | { stage: "waiting"; response: null }
  | { stage: "stopped"; response: PublicCard; turn: number }
);

export interface SkillPublicCard {
  kind: "skill";
  root: { seat: number; skillId: string };
  /** 随公开行动填入制衡的弃牌与换入回执。牌位和新牌面只在本席副本中。 */
  exchange?: { discarded: readonly string[]; draw: { seq: number; count: number } };
  sourceTileIndex: number;
  targets: ReturnType<typeof publicTargets>;
  stage: "played";
}

export type PublicCardTable = JinnangPublicCards | InspectionPublicCards | SkillPublicCard;

export function pawnEffect({ table, aim }: Pick<PublicCardsCue, "table" | "aim">) {
  if (!aim || table.kind !== "jinnang" || (table.stage !== "played" && table.stage !== "restored"))
    return null;
  return jinnangCardOf(table.root.cardId).effect;
}

export function directLevy(table: PublicCardTable): boolean {
  return (
    table.kind === "jinnang" &&
    table.rootSeq === null &&
    jinnangCardOf(table.root.cardId).effect.kind === "levyAll"
  );
}

/** 作废留在原牌出手席。只有生效回执能在目标席留下实弃或空手，不取持牌人的牌位。 */
export function dismantleResult({ table, turn }: PublicCardsCue) {
  if (table.kind !== "jinnang") return;
  const { seat, cardId } = table.root;
  if (jinnangCardOf(cardId).effect.kind !== "dismantle") return;
  if (table.stage === "failed")
    return { table, turn, seat, outcome: "failed", description: `上一张${cardId}落空` } as const;
  if (table.stage !== "played" && table.stage !== "restored") return;
  if (!table.dismantle) throw new Error("生效的过河拆桥缺少弃牌回执");
  const { targetSeat, discardedCardId } = table.dismantle;
  return {
    table,
    turn,
    seat: targetSeat,
    outcome: discardedCardId === null ? "empty" : "discarded",
    description: `上一张${cardId}，${discardedCardId === null ? "无牌可弃" : "弃置" + discardedCardId}`,
  } as const;
}

/** 全范围免伤时也有已生效的火源，此时受击城清单为空。 */
export function confirmedFireWall(table: PublicCardTable | null) {
  return table?.kind === "jinnang" &&
    (table.stage === "played" || table.stage === "restored") &&
    table.targets.kind === "city" &&
    table.targets.fireWall !== undefined
    ? table.targets
    : null;
}

export interface PublicExploration {
  kind: "treasure";
  tileIndex: number;
  guohao: string;
  colorIndex: number;
  treasureCount: number;
  outcome:
    | { kind: "waiting"; treasure: TreasureRecord; die: number }
    | NonNullable<SeatSnapshot["lastExploration"]>["outcome"];
}

/** 有效拼点窗只亮原骰。收窗后的得失唯一取自公开回执，重连也能静读。 */
export function publicExploration(
  snapshot: SeatSnapshot,
  cue: TreasureExplorationEvent | null,
): PublicExploration | null {
  // 回都与判胜合批时，末回合仍可亮出正在播放的探宝。终局摘要不补演。
  const live = cue !== null && cue.gameId === snapshot.gameId;
  if (
    snapshot.phase !== "Playing" &&
    !(snapshot.phase === "GameOver" && live && cue.turn === snapshot.turnNumber)
  )
    return null;
  const view = snapshot.pendingReaction?.view;
  if (view?.kind === "pindian" && view.preview.kind === "treasure") {
    const { treasure, tileIndex, rolls } = view.preview;
    const { guohao, colorIndex, treasures } = snapshot.players[view.userSeat];
    return {
      kind: "treasure",
      guohao,
      colorIndex,
      tileIndex,
      outcome: { kind: "waiting", treasure, die: rolls[0].roll },
      treasureCount: treasures.length,
    };
  }
  if (view) return null;
  // 合批时后续行军已经清掉摘要读数，当前亮牌仍用事件自带的探宝城和回执。
  const event = live ? cue : snapshot.lastExploration;
  if (event === null || (!live && event.turn !== snapshot.turnNumber)) return null;
  const { guohao, colorIndex } =
    event.kind === "treasureExploration"
      ? event
      : snapshot.players[eventSeat(snapshot.players, event)];
  const { tileIndex, outcome, treasureCount } = event;
  return { kind: "treasure", guohao, colorIndex, tileIndex, outcome, treasureCount };
}

export interface PublicCardsCue {
  /** 和近期播报共用原计的终判事件，连发同名锦囊也能逐张揭晓。 */
  verdict?: Extract<GameEvent, { kind: "jinnangVoided" | "jinnangRestored" }>;
  /** 同一原窗各环共用，查阅终判只跳过这一叠的读牌停顿。 */
  reading?: AbortController;
  aim?: CardAim;
  strike?: CityStrike;
  kind: "publicCards";
  gameId: string;
  turn: number;
  table: PublicCardTable;
  enter: "root" | "response" | null;
  retire: boolean;
}

type PublicTokens = readonly { readonly position: number }[];

function publicTargets(
  cardId: string,
  targets: JinnangReactionView["targets"],
  tokens: PublicTokens,
) {
  const card = jinnangCardOf(cardId);
  if (card.targetDomain === "one-city" && targets.kind !== "city")
    throw new Error(`城目标锦囊 ${cardId} 公告缺少受影响的城格`);
  if (
    card.effect.kind === "fireWall" &&
    (targets.kind !== "city" || !Number.isSafeInteger(targets.fireWall?.sourceTileIndex))
  )
    throw new Error("火烧连营公告缺少火源");
  if (targets.kind === "city") return targets;
  // 座位号仍用于点亮国号，亮牌定边与指示线共用宣布当时的棋子位置。
  const tileIndices = targets.ids.map((seat) => eventSeatPlayer(tokens, seat, cardId).position);
  return { ...targets, tileIndices };
}

function publicJinnangCardsOf(
  view: JinnangReactionView,
  seq: number,
  tokens: PublicTokens,
): JinnangPublicCards {
  const { counter } = view;
  const { root, responses } = announcedCards(view);
  return {
    kind: "jinnang",
    root,
    sourceTileIndex: eventSeatPlayer(tokens, root.seat, root.cardId).position,
    rootSeq: counter === undefined ? seq : counter.rootSeq,
    responses,
    negatesRoot: counter?.negatesRoot === true,
    targets: publicTargets(root.cardId, view.targets, tokens),
    stage: "waiting",
  };
}

function publicInspectionOf(
  { ownerSeat, cardId, tileIndex }: MarchReactionView,
  tokens: PublicTokens,
): InspectionPublicCards {
  return {
    kind: "inspection",
    sourceTileIndex: eventSeatPlayer(tokens, ownerSeat, cardId).position,
    tileIndex,
    response: null,
    stage: "waiting",
  };
}

type PublicCardsSnapshot = Pick<SeatSnapshot, "phase" | "turnPhase" | "pendingReaction"> & {
  players: PublicTokens;
};

/** 接入或校准快照时，只还原仍在等待的公开牌面。应答记录可能仍是意图。 */
export function publicCardsForSnapshot(snapshot: PublicCardsSnapshot): PublicCardTable | null {
  if (snapshot.phase !== "Playing" || snapshot.turnPhase !== "AwaitingReaction") return null;
  if (snapshot.pendingReaction === null) throw new Error("等待应答的对局缺少公开响应窗");
  const { view, seq } = snapshot.pendingReaction;
  if (view.kind === "pindian") return null;
  return view.kind === "jinnang"
    ? publicJinnangCardsOf(view, seq, snapshot.players)
    : publicInspectionOf(view, snapshot.players);
}

/** 汇总款抵达前收付仍在途。只有每个指定席都明确实扣零时，才没有汇总款。 */
function levyResult({ source, declaredTargets, receipts, levy }: PublicAction) {
  if (!levy || source.kind !== "jinnang" || declaredTargets?.kind !== "seat") return;
  const { ids } = declaredTargets;
  const pending = new Set(ids);
  let total = 0;
  let received: number | undefined;
  for (const row of receipts) {
    if (row.kind !== "notice" || row.cashReason !== "levyAll") continue;
    if (row.seat === source.seat) {
      if (row.figure?.kind !== "money") throw new Error("横征缺少汇总实收");
      received = row.figure.amount;
      continue;
    }
    if (!row.payment || row.seat === null || row.payment.counterpartSeat !== source.seat)
      throw new Error("横征缺少原计扣款回执");
    if (!pending.delete(row.seat)) throw new Error("横征扣款席与原计目标不符");
    total -= row.payment.delta;
  }
  if (!ids.length || pending.size) return;
  if (received !== undefined && received !== total) throw new Error("横征实收与逐席扣款不符");
  return total === 0 ? 0 : received;
}

function turnCardActions(groups: readonly PublicActionGroup[], turn: number) {
  return groups.find((group) => group.kind === "turn" && group.turn === turn)?.actions;
}

function levyIndex(actions: readonly PublicAction[], table: JinnangPublicCards) {
  return actions.findIndex((row) =>
    table.rootSeq === null ? row.id === table.levyActionId : row.rootSeq === table.rootSeq,
  );
}

/** 只让当前已生效的原计接收自己的款项，不借相邻同名牌的余额或收据。 */
export function cardLevy(
  groups: readonly PublicActionGroup[],
  frame: Pick<PublicCardsCue, "table" | "turn" | "enter" | "aim"> | null,
  playback: StrikePlayback,
  progressSeq?: number,
) {
  if (!frame || frame.enter !== null || frame.table.kind !== "jinnang") return;
  const effect = pawnEffect(frame);
  if (effect?.kind !== "levyAll") return;
  const { table, turn } = frame;
  const actions = turnCardActions(groups, turn);
  if (!actions) return;
  const action = actions[levyIndex(actions, table)];
  if (!action) return;
  const received = levyResult(visibleStrikeAction(action, playback, progressSeq));
  // 足额时沿用席位的汇总收款。只有受现银限制才在原牌留下确数。
  return received === effect.amount * table.targets.ids.length ? undefined : received;
}

/** 活窗接手或同名横征连出时，只留同一实际回合紧邻的原牌。 */
export function previousCard(
  groups: readonly PublicActionGroup[],
  turn: number,
  playback: StrikePlayback,
  progressSeq?: number,
  live?: SeatReaction | JinnangPublicCards,
) {
  const actions = turnCardActions(groups, turn);
  if (!actions?.[1]) return null;
  let prior = actions[1];
  if (live && "kind" in live) {
    // 合批时队首可能还有后续行动。只从正在亮出的这张回看一笔。
    const index = levyIndex(actions, live);
    if (index < 0 || !actions[index + 1]) return null;
    prior = actions[index + 1];
    if (prior.source.kind !== "jinnang" || prior.source.cardId !== live.root.cardId) return null;
  } else if (live) {
    const { view, seq } = live;
    const current = actions[0];
    // 归座摘要和同回合的公开记录可以先后到。记录还没接到这一窗时不借用旧链。
    if (view.kind === "jinnang") {
      const rootSeq = view.counter === undefined ? seq : view.counter.rootSeq;
      if (current.rootSeq !== rootSeq) return null;
    } else if (view.kind === "march") {
      if (current.source.kind !== "march") return null;
    } else if (
      view.preview.kind !== "treasure" ||
      current.source.kind !== "jinnang" ||
      jinnangCardOf(current.source.cardId).effect.kind !== "exploreTreasure"
    )
      return null;
  }
  if (!prior.verdict && !prior.levy) return null;
  const action = visibleStrikeAction(prior, playback, progressSeq);
  const levy = levyResult(action);
  if (!action.verdict && levy === undefined) return null;
  const chain = actionCounterChain(action);
  if (
    action.source.kind !== "jinnang" ||
    !action.declaredTargets ||
    (action.verdict && !chain?.verdict)
  )
    throw new Error("原计缺少目标或公开牌序");
  return {
    id: action.id,
    root: action.source,
    chain,
    targets: action.declaredTargets,
    levy,
    seq: action.verdict?.seq,
    receipts: action.receipts,
    targetNames: action.targets,
  };
}

function samePublicWindow(current: PublicCardTable | null, table: PublicCardTable) {
  return (
    current?.kind === "jinnang" &&
    current.stage === "waiting" &&
    table.kind === "jinnang" &&
    table.stage === "waiting" &&
    table.rootSeq === current.rootSeq &&
    table.responses.length === current.responses.length
  );
}

type PublicCardFrame = Pick<PublicCardsCue, "gameId" | "table">;

/** 当前窗尚无在播帧时，牌叠与指示线共用本局同一原计、同一环的首条排队演出。 */
export function queuedPublicCards(
  pending: readonly PublicCardsCue[],
  gameId: string,
  table: PublicCardTable | null | undefined,
  frame: PublicCardFrame | null,
) {
  if (frame !== null || table?.kind !== "jinnang") return undefined;
  return pending.find((cue) => cue.gameId === gameId && samePublicWindow(table, cue.table));
}

/** 活窗优先。只有同局、同一原计的当前环能沿用入叠动画，恢复或校准直接静摆。 */
export function visiblePublicCards<Frame extends PublicCardFrame>(
  snapshot: PublicCardsSnapshot & Pick<SeatSnapshot, "gameId" | "turnNumber">,
  frame: Frame | null,
): { table: PublicCardTable | null; frame: Frame | null } {
  const live = publicCardsForSnapshot(snapshot);
  if (frame === null || frame.gameId !== snapshot.gameId) return { table: live, frame: null };
  const { table } = frame;
  // 终局前序仍可走完末次行军。只放行这一次真实拦停，终局摘要不补牌。
  if (
    snapshot.phase !== "Playing" &&
    !(
      snapshot.phase === "GameOver" &&
      table.stage === "stopped" &&
      table.turn === snapshot.turnNumber
    )
  )
    return { table: live, frame: null };
  if (snapshot.turnPhase === "AwaitingReaction" && !samePublicWindow(live, table))
    return { table: live, frame: null };
  return { table, frame };
}

/** 一次出牌和可能随后的开窗在同一转移内。合并批中只读本次出牌的开窗。 */
function nextJinnangWindow(
  events: readonly GameEvent[],
  start: number,
  { seat, cardId }: PublicCard,
): Extract<GameEvent, { kind: "reactionOpened" }> | null {
  for (let i = start + 1; i < events.length; i++) {
    const event = events[i];
    switch (event.kind) {
      case "reactionOpened":
        return event.view.kind === "jinnang" &&
          event.view.userSeat === seat &&
          event.view.cardId === cardId
          ? event
          : null;
      case "jinnangAnnounced":
        if (event.reaction !== true) return null;
        break;
      case "jinnangVoided":
        if (event.result.kind === "whole") return null;
        break;
      case "reactionAnswered":
      case "jinnangRestored":
      case "jinnangPhaseResumed":
      case "turnEnded":
        return null;
    }
  }
  return null;
}

/** 随批内行军逐条读取公告、实际扣牌和判词。上批未决原牌按批首位置恢复。 */
export function createPublicCardReader(
  gameId: string,
  events: readonly GameEvent[],
  previousReaction: Pick<SeatReaction, "seq" | "view"> | null,
  tokens: PublicTokens,
) {
  let window = previousReaction?.view;
  let jinnang =
    previousReaction?.view.kind === "jinnang"
      ? publicJinnangCardsOf(previousReaction.view, previousReaction.seq, tokens)
      : null;
  return (i: number): PublicCardsCue | undefined => {
    const event = events[i];
    const show = (
      table: PublicCardTable,
      enter: PublicCardsCue["enter"],
      retire = false,
    ): PublicCardsCue => ({ kind: "publicCards", gameId, turn: event.turn, table, enter, retire });
    switch (event.kind) {
      case "skillActivated": {
        const seat = eventSeat(tokens, event);
        return show(
          {
            kind: "skill",
            root: { seat, skillId: event.skillId },
            sourceTileIndex: tokens[seat].position,
            targets:
              event.skillKind === "fireBlast"
                ? { kind: "city", ids: [event.targetTileIndex] }
                : { kind: "seat", ids: [], tileIndices: [] },
            stage: "played",
          },
          "root",
          true,
        );
      }
      case "jinnangAnnounced": {
        const card = jinnangCardOf(event.cardId);
        // 探宝随珍宝牌显示加点，竞赛随签面显示。决胜拼点仍走原亮牌通路。
        if (card.effect.kind === "exploreTreasure") break;
        if (card.effect.kind === "pindianBonus") {
          const result = events
            .slice(i + 1)
            .find((next) => next.kind === "treasureExplored" || next.kind === "duelResolved");
          if (result === undefined) throw new Error("拼点加点缺少结算结果");
          if (result.kind === "treasureExplored" || result.contest !== null) break;
        }
        if (event.reaction === true && card.effect.kind !== "pindianBonus") break;
        const root = { seat: eventSeat(tokens, event), cardId: event.cardId };
        const opening = nextJinnangWindow(events, i, root);
        const targets: JinnangReactionView["targets"] =
          event.targetTiles === undefined
            ? { kind: "seat", ids: event.targetSeats }
            : { kind: "city", ids: event.targetTiles, fireWall: event.fireWall };
        jinnang = {
          kind: "jinnang",
          root,
          sourceTileIndex: tokens[root.seat].position,
          rootSeq: opening === null ? null : opening.seq,
          responses: [],
          negatesRoot: false,
          targets: publicTargets(root.cardId, targets, tokens),
          stage: opening === null ? "played" : "waiting",
        };
        return show(jinnang, "root", opening === null);
      }
      case "reactionOpened":
        window = event.view;
        if (window.kind === "jinnang") jinnang = publicJinnangCardsOf(window, event.seq, tokens);
        break;
      case "reactionAnswered": {
        if (event.spentCards === undefined) break;
        const closing = window;
        window = undefined;
        if (closing?.kind !== "jinnang" || jinnang === null) break;
        const response = spentCounter(event.spentCards);
        if (response === undefined) {
          if (closing.counter === undefined)
            return show({ ...jinnang, stage: "played" }, null, true);
          break;
        }
        const opening = nextJinnangWindow(events, i, response);
        jinnang = {
          ...jinnang,
          responses: [...jinnang.responses, response],
          negatesRoot: !jinnang.negatesRoot,
          stage: opening === null ? "settling" : "waiting",
        };
        return show(jinnang, "response");
      }
      case "jinnangVoided":
        if (event.result.kind === "whole" && jinnang !== null) {
          const result = show({ ...jinnang, stage: event.result.verdict }, null, true);
          jinnang = null;
          return { ...result, verdict: event };
        }
        break;
      case "jinnangRestored":
        if (jinnang !== null) {
          const result = show({ ...jinnang, stage: "restored" }, null, true);
          jinnang = null;
          return { ...result, verdict: event };
        }
        break;
    }
    return undefined;
  };
}
