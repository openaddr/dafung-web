import { eventSeat } from "@dafung/core/engine/event-tiers";
import type { GameEvent } from "@dafung/core/engine/game-events";
import { jinnangCardOf } from "@dafung/core/engine/jinnang";
import type { JinnangReactionView, MarchReactionView } from "@dafung/core/engine/reaction-window";
import type {
  SeatPresentationState,
  SeatSnapshot,
  SeatReaction,
  SeatTreasure,
} from "@dafung/core/protocol/seat-record";
import type { CityStrike } from "./city-strike";
import type { TreasureExplorationEvent } from "./presentation";

export interface PublicCard {
  seat: number;
  cardId: string;
}

export interface JinnangPublicCards {
  kind: "jinnang";
  root: PublicCard;
  /** 有响应窗的原牌按局内窗号关联各环。无窗的出牌各自独立。 */
  rootSeq: number | null;
  responses: readonly PublicCard[];
  negatesRoot: boolean;
  targets: JinnangReactionView["targets"];
  stage: "waiting" | "settling" | "played" | "voided" | "failed" | "restored";
}

export interface InspectionPublicCards {
  kind: "inspection";
  moverSeat: number;
  tileIndex: number;
  response: PublicCard | null;
  stage: "waiting" | "stopped";
}

export interface SkillPublicCard {
  kind: "skill";
  root: { seat: number; skillId: string };
  targets: Extract<JinnangReactionView["targets"], { kind: "city" }>;
  stage: "played";
}

export type PublicCardTable = JinnangPublicCards | InspectionPublicCards | SkillPublicCard;

export interface PublicExploration {
  kind: "treasure";
  tileIndex: number;
  guohao: string;
  colorIndex: number;
  outcome:
    | { kind: "waiting"; treasure: SeatTreasure; die: number }
    | NonNullable<SeatSnapshot["lastExploration"]>["outcome"];
}

/** 有效拼点窗只亮原骰。收窗后的得失唯一取自公开回执，重连也能静读。 */
export function publicExploration(
  snapshot: SeatSnapshot,
  cue: TreasureExplorationEvent | null,
): PublicExploration | null {
  if (snapshot.phase !== "Playing") return null;
  const readout = (
    seat: number,
    tileIndex: number,
    outcome: PublicExploration["outcome"],
  ): PublicExploration => {
    const { guohao, colorIndex } = snapshot.players[seat];
    return { kind: "treasure", guohao, colorIndex, tileIndex, outcome };
  };
  const view = snapshot.pendingReaction?.view;
  if (view?.kind === "pindian" && view.preview.kind === "treasure") {
    const { treasure, tileIndex, rolls } = view.preview;
    return readout(view.userSeat, tileIndex, { kind: "waiting", treasure, die: rolls[0].roll });
  }
  if (view) return null;
  // 合批时后续行军已经清掉摘要读数，当前亮牌仍用事件自带的探宝城和回执。
  if (cue !== null && cue.gameId === snapshot.gameId) {
    const { guohao, colorIndex, tileIndex, outcome } = cue;
    return { kind: "treasure", guohao, colorIndex, tileIndex, outcome };
  }
  const event = snapshot.lastExploration;
  if (event === null || event.turn !== snapshot.turnNumber) return null;
  return readout(eventSeat(snapshot.players, event), event.tileIndex, event.outcome);
}

export interface PublicCardsCue {
  strike?: CityStrike;
  kind: "publicCards";
  gameId: string;
  table: PublicCardTable;
  enter: "root" | "response" | null;
  retire: boolean;
}

function publicTargets(cardId: string, targets: JinnangReactionView["targets"]) {
  const card = jinnangCardOf(cardId);
  if (card.targetDomain === "one-city" && targets.kind !== "city")
    throw new Error(`城目标锦囊 ${cardId} 公告缺少受影响的城格`);
  if (
    card.effect.kind === "fireWall" &&
    (targets.kind !== "city" || !Number.isSafeInteger(targets.fireWall?.sourceTileIndex))
  )
    throw new Error("火烧连营公告缺少火源");
  return targets;
}

function publicJinnangCardsOf(view: JinnangReactionView, seq: number): JinnangPublicCards {
  const { counter } = view;
  const played = { seat: view.userSeat, cardId: view.cardId };
  const root =
    counter === undefined ? played : { seat: counter.rootUserSeat, cardId: counter.rootCardId };
  return {
    kind: "jinnang",
    root,
    rootSeq: counter === undefined ? seq : counter.rootSeq,
    responses: counter === undefined ? [] : [...counter.previous, played],
    negatesRoot: counter?.negatesRoot === true,
    targets: publicTargets(root.cardId, view.targets),
    stage: "waiting",
  };
}

function publicInspectionOf({ userSeat, tileIndex }: MarchReactionView): InspectionPublicCards {
  return { kind: "inspection", moverSeat: userSeat, tileIndex, response: null, stage: "waiting" };
}

type PublicCardsSnapshot = Pick<SeatSnapshot, "phase" | "turnPhase" | "pendingReaction">;

/** 接入或校准快照时，只还原仍在等待的公开牌面。应答记录可能仍是意图。 */
export function publicCardsForSnapshot(snapshot: PublicCardsSnapshot): PublicCardTable | null {
  if (snapshot.phase !== "Playing" || snapshot.turnPhase !== "AwaitingReaction") return null;
  if (snapshot.pendingReaction === null) throw new Error("等待应答的对局缺少公开响应窗");
  const { view, seq } = snapshot.pendingReaction;
  if (view.kind === "pindian") return null;
  return view.kind === "jinnang" ? publicJinnangCardsOf(view, seq) : publicInspectionOf(view);
}

export function samePublicWindow(current: PublicCardTable | null, table: PublicCardTable) {
  return (
    current?.kind === "jinnang" &&
    current.stage === "waiting" &&
    table.kind === "jinnang" &&
    table.stage === "waiting" &&
    table.rootSeq === current.rootSeq &&
    table.responses.length === current.responses.length
  );
}

/** 活窗优先。只有同局、同一原计的当前环能沿用入叠动画，恢复或校准直接静摆。 */
export function visiblePublicCards<Frame extends Pick<PublicCardsCue, "gameId" | "table">>(
  snapshot: PublicCardsSnapshot & Pick<SeatSnapshot, "gameId">,
  frame: Frame | null,
): { table: PublicCardTable | null; frame: Frame | null } {
  const live = publicCardsForSnapshot(snapshot);
  if (frame === null || frame.gameId !== snapshot.gameId || snapshot.phase !== "Playing")
    return { table: live, frame: null };
  const { table } = frame;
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

/** 逐条读取公告、实际扣牌和判词。快照只补齐本批开始前仍在等待的根牌。 */
export function publicCardCues(
  state: SeatPresentationState,
  events: readonly GameEvent[],
  previousReaction: Pick<SeatReaction, "seq" | "view"> | null,
): ReadonlyMap<number, PublicCardsCue> {
  const cues = new Map<number, PublicCardsCue>();
  let window = previousReaction?.view;
  let jinnang =
    previousReaction?.view.kind === "jinnang"
      ? publicJinnangCardsOf(previousReaction.view, previousReaction.seq)
      : null;
  for (const [i, event] of events.entries()) {
    const show = (table: PublicCardTable, enter: PublicCardsCue["enter"], retire = false) => {
      cues.set(i, { kind: "publicCards", gameId: state.gameId, table, enter, retire });
    };
    switch (event.kind) {
      case "skillActivated":
        show(
          {
            kind: "skill",
            root: { seat: eventSeat(state.players, event), skillId: event.skillId },
            targets: { kind: "city", ids: [event.targetTileIndex] },
            stage: "played",
          },
          "root",
          true,
        );
        break;
      case "jinnangAnnounced": {
        const card = jinnangCardOf(event.cardId);
        // 寻宝和实际采用的加点共用一张公开珍宝牌。决胜拼点仍走原亮牌通路。
        if (card.effect.kind === "exploreTreasure") break;
        if (
          card.effect.kind === "pindianBonus" &&
          events
            .slice(i + 1)
            .find((next) => next.kind === "treasureExplored" || next.kind === "duelResolved")
            ?.kind === "treasureExplored"
        )
          break;
        if (event.reaction === true && card.effect.kind !== "pindianBonus") break;
        const root = { seat: eventSeat(state.players, event), cardId: event.cardId };
        const opening = nextJinnangWindow(events, i, root);
        const targets: JinnangPublicCards["targets"] =
          event.targetTiles === undefined
            ? { kind: "seat", ids: event.targetSeats }
            : { kind: "city", ids: event.targetTiles, fireWall: event.fireWall };
        jinnang = {
          kind: "jinnang",
          root,
          rootSeq: opening === null ? null : opening.seq,
          responses: [],
          negatesRoot: false,
          targets: publicTargets(root.cardId, targets),
          stage: opening === null ? "played" : "waiting",
        };
        show(jinnang, "root", opening === null);
        break;
      }
      case "reactionOpened":
        window = event.view;
        if (window.kind === "jinnang") jinnang = publicJinnangCardsOf(window, event.seq);
        break;
      case "reactionAnswered": {
        if (event.spentCards === undefined) break;
        const closing = window;
        window = undefined;
        const spent = event.spentCards[0];
        if (closing?.kind === "march") {
          if (spent !== undefined) {
            if (spent.seat !== closing.ownerSeat || spent.cardId !== closing.cardId)
              throw new Error("拦检实际扣牌与响应窗不符");
            show(
              {
                ...publicInspectionOf(closing),
                response: { seat: spent.seat, cardId: spent.cardId },
                stage: "stopped",
              },
              "response",
              true,
            );
          }
          break;
        }
        if (closing?.kind !== "jinnang" || jinnang === null) break;
        if (spent === undefined) {
          if (closing.counter === undefined) show({ ...jinnang, stage: "played" }, null, true);
          break;
        }
        const { seat, cardId } = spent;
        const response = { seat, cardId };
        const opening = nextJinnangWindow(events, i, response);
        jinnang = {
          ...jinnang,
          responses: [...jinnang.responses, response],
          negatesRoot: !jinnang.negatesRoot,
          stage: opening === null ? "settling" : "waiting",
        };
        show(jinnang, "response");
        break;
      }
      case "jinnangVoided":
        if (event.result.kind === "whole" && jinnang !== null) {
          show({ ...jinnang, stage: event.result.verdict }, null, true);
          jinnang = null;
        }
        break;
      case "jinnangRestored":
        if (jinnang !== null) {
          show({ ...jinnang, stage: "restored" }, null, true);
          jinnang = null;
        }
        break;
    }
  }
  return cues;
}
