import { reactionQueriedOf, type ReactionView } from "../engine/reaction-window";
import type { SeatSnapshot } from "./seat-record";

export type ReactionSeatSnapshot = Pick<SeatSnapshot, "phase" | "turnPhase" | "pendingReaction">;

export interface ReactionCardOption {
  handIndex: number;
  cardId: string;
}

export interface ReactionDecision {
  kind: "respondReaction";
  playable: readonly ReactionCardOption[];
  /** 拦检可选的己城，按行军顺序含当前城。其他响应窗为空。 */
  marchTargets: readonly number[];
}

export function reactionQueriesSeat(view: ReactionView, seat: number): boolean {
  return seat >= 0 && reactionQueriedOf(view).includes(seat);
}

/** 公告与已答进度随逐席事件推进。 */
export function reactionStatusForSeat(snapshot: ReactionSeatSnapshot, seat: number) {
  const { phase, turnPhase, pendingReaction } = snapshot;
  if (phase !== "Playing" || turnPhase !== "AwaitingReaction") return null;
  if (pendingReaction === null) throw new Error("AwaitingReaction 相位缺少挂起响应窗");
  const { view, seq, answers } = pendingReaction;
  const asked = reactionQueriesSeat(view, seat);
  const answered = answers.some((answer) => answer.seat === seat);
  return { kind: view.kind, seq, asked, answered };
}
