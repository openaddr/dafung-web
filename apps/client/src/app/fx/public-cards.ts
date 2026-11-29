import { eventSeat } from "@dafung/core/engine/event-tiers";
import type { GameEvent } from "@dafung/core/engine/game-events";
import { jinnangCardOf } from "@dafung/core/engine/jinnang";
import type {
  JinnangReactionView,
  MarchReactionView,
  ReactionView,
} from "@dafung/core/engine/reaction-window";
import type { SeatPresentationState, SeatSnapshot } from "@dafung/core/protocol/seat-record";
import { marchDuelResultOf, type MarchDuelResult } from "./presentation";

export interface PublicCard {
  seat: number;
  cardId: string;
}

export interface JinnangPublicCards {
  kind: "jinnang";
  root: PublicCard;
  countered: PublicCard | null;
  response: PublicCard | null;
  negatesRoot: boolean;
  targets: JinnangReactionView["targets"];
  stage: "waiting" | "settling" | "played" | "voided" | "failed" | "restored";
}

export interface InspectionPublicCards {
  kind: "inspection";
  moverSeat: number;
  tileIndex: number;
  response: PublicCard | null;
  stage: "waiting" | "dueling" | MarchDuelResult;
}

export type PublicCardTable = JinnangPublicCards | InspectionPublicCards;

export interface PublicCardsCue {
  kind: "publicCards";
  gameId: string;
  table: PublicCardTable;
  enter: "root" | "response" | null;
  retire: boolean;
}

function publicJinnangCardsOf(view: JinnangReactionView): JinnangPublicCards {
  const { counter } = view;
  const played = { seat: view.userSeat, cardId: view.cardId };
  return {
    kind: "jinnang",
    root:
      counter === undefined ? played : { seat: counter.rootUserSeat, cardId: counter.rootCardId },
    countered: counter === undefined ? null : counter.countered,
    response: counter === undefined ? null : played,
    negatesRoot: counter?.negatesRoot === true,
    targets: view.targets,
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
  if (snapshot.pendingReaction === null) throw new Error("等待应答的对局缺少公开反应窗");
  const { view } = snapshot.pendingReaction;
  return view.kind === "jinnang" ? publicJinnangCardsOf(view) : publicInspectionOf(view);
}

/** 公开牌桌顺序播放已入队的事件，等候的牌也退场或作废后再读活窗。 */
export function visiblePublicCards<Frame extends Pick<PublicCardsCue, "gameId" | "table">>(
  snapshot: PublicCardsSnapshot & Pick<SeatSnapshot, "gameId">,
  frame: Frame | null,
  pending: readonly PublicCardsCue[] = [],
): { table: PublicCardTable | null; frame: Frame | null } {
  if (frame !== null && frame.gameId === snapshot.gameId && snapshot.phase === "Playing")
    return { table: frame.table, frame };
  if (pending.some((cue) => cue.gameId === snapshot.gameId)) return { table: null, frame: null };
  return { table: publicCardsForSnapshot(snapshot), frame: null };
}

/** 一次出牌和可能随后的开窗在同一转移内。合并批中只读本次出牌的开窗。 */
function nextJinnangWindow(
  events: readonly GameEvent[],
  start: number,
  { seat, cardId }: PublicCard,
): JinnangReactionView | null {
  for (let i = start + 1; i < events.length; i++) {
    const event = events[i];
    switch (event.kind) {
      case "reactionOpened":
        return event.view.kind === "jinnang" &&
          event.view.userSeat === seat &&
          event.view.cardId === cardId
          ? event.view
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
  previousReaction: ReactionView | null,
): ReadonlyMap<number, PublicCardsCue> {
  const cues = new Map<number, PublicCardsCue>();
  let window = previousReaction;
  let jinnang = window?.kind === "jinnang" ? publicJinnangCardsOf(window) : null;
  let inspection: (InspectionPublicCards & { response: PublicCard }) | null = null;
  for (const [i, event] of events.entries()) {
    const show = (table: PublicCardTable, enter: PublicCardsCue["enter"], retire = false) => {
      cues.set(i, { kind: "publicCards", gameId: state.gameId, table, enter, retire });
    };
    switch (event.kind) {
      case "jinnangAnnounced": {
        if (event.reaction === true) break;
        if (
          event.targetTiles === undefined &&
          jinnangCardOf(event.cardId).targetDomain === "one-city"
        )
          throw new Error(`城目标锦囊 ${event.cardId} 公告缺少受击城格`);
        const root = { seat: eventSeat(state.players, event), cardId: event.cardId };
        const opening = nextJinnangWindow(events, i, root);
        const targets: JinnangPublicCards["targets"] =
          event.targetTiles === undefined
            ? { kind: "seat", ids: event.targetSeats }
            : { kind: "city", ids: event.targetTiles };
        jinnang = {
          kind: "jinnang",
          root,
          countered: null,
          response: null,
          negatesRoot: false,
          targets,
          stage: opening === null ? "played" : "waiting",
        };
        show(jinnang, "root", opening === null);
        break;
      }
      case "reactionOpened":
        window = event.view;
        if (window.kind === "jinnang") jinnang = publicJinnangCardsOf(window);
        break;
      case "reactionAnswered": {
        if (event.spentCards === undefined) break;
        const closing = window;
        window = null;
        const spent = event.spentCards[0];
        if (closing?.kind === "march") {
          if (spent !== undefined) {
            if (spent.seat !== closing.ownerSeat || spent.cardId !== closing.cardId)
              throw new Error("拦检实际扣牌与反应窗不符");
            inspection = {
              ...publicInspectionOf(closing),
              response: { seat: spent.seat, cardId: spent.cardId },
              stage: "dueling",
            };
            show(inspection, "response");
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
        jinnang =
          opening === null
            ? {
                ...jinnang,
                countered: jinnang.response,
                response,
                negatesRoot: !jinnang.negatesRoot,
                stage: "settling",
              }
            : publicJinnangCardsOf(opening);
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
      case "duelResolved":
        if (inspection !== null) {
          const stage = marchDuelResultOf(inspection.response.seat, event.winnerSeat);
          show({ ...inspection, stage }, null, true);
          inspection = null;
        }
        break;
    }
  }
  return cues;
}
