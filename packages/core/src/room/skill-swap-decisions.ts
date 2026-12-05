import type { GameEngine } from "../engine/authority";
import { skillFaceOf, type SkillFace } from "./skill-face";

export interface SkillSwapDecision {
  kind: "skillSwap";
  candidates: readonly SkillFace[];
  held: readonly SkillFace[];
}

export function skillSwapDecisionOf(g: GameEngine): SkillSwapDecision {
  const pending = g.pendingSkillSwap;
  if (g.turnPhase !== "AwaitingSkillSwap" || pending === null)
    throw new Error("当前没有待决的随机应变");
  return {
    kind: "skillSwap",
    candidates: pending.candidates.map(skillFaceOf),
    held: g.activePlayer.heldSkills.map(({ skillId }) => skillFaceOf(skillId)),
  };
}
