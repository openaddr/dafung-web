import { reactionSeatState } from "../engine/reaction-window";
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

/** 受问和已答进度随局面推进。只有本席待答且当前允许操作时才能提交。 */
export function reactionStatusForSeat(
  snapshot: ReactionSeatSnapshot,
  seat: number,
  interactive: boolean,
) {
  const { phase, turnPhase, pendingReaction } = snapshot;
  if (phase !== "Playing" || turnPhase !== "AwaitingReaction") return null;
  if (pendingReaction === null) throw new Error("AwaitingReaction 相位缺少挂起响应窗");
  const state = reactionSeatState(pendingReaction, seat);
  return {
    kind: pendingReaction.view.kind,
    seq: pendingReaction.seq,
    asked: state !== "unasked",
    answered: state === "answered",
    canRespond: state === "waiting" && interactive,
  } as const;
}
