import type { ReactionView } from "../engine/reaction-window";
import type { SeatSnapshot } from "./seat-record";
import type { TargetStep } from "./target-selection";

export type ReactionSeatSnapshot = Pick<
  SeatSnapshot,
  "phase" | "turnPhase" | "reaction" | "pendingReaction"
>;

export interface ReactionCardOption {
  handIndex: number;
  cardId: string;
}

export interface ReactionDecision {
  kind: "respondReaction";
  playable: readonly ReactionCardOption[];
  shares: TargetStep | null;
}

export function reactionQueriesSeat(view: ReactionView, seat: number): boolean {
  return (
    seat >= 0 &&
    (view.kind === "march" ? view.ownerSeat === seat : view.queriedBySeat.includes(seat))
  );
}

/** 公告与已答进度随逐席事件推进。 */
export function reactionStatusForSeat(snapshot: ReactionSeatSnapshot, seat: number) {
  const { phase, turnPhase, reaction, pendingReaction } = snapshot;
  if (phase !== "Playing" || turnPhase !== "AwaitingReaction") return null;
  if (reaction === null || pendingReaction === null)
    throw new Error("AwaitingReaction 相位缺少挂起反应窗");
  const asked = reactionQueriesSeat(reaction, seat);
  const answered = pendingReaction.answers.some((answer) => answer.seat === seat);
  return { kind: reaction.kind, seq: pendingReaction.seq, asked, answered };
}
