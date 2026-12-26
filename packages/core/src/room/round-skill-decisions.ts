import type { GameEngine } from "../engine/authority";
import { pendingRoundSkillOffer, roundSkillOfferOf } from "../engine/round-skill-draft";
import { skillFaceOf, type SkillFace } from "./skill-face";

/** 逐席可见的轮首候选，确认后保留到所有席位完成选择。 */
export interface RoundSkillDecision {
  kind: "roundSkillDraft";
  candidates: SkillFace[];
  confirmedSkillId: string | null;
}

export function roundSkillDecisionOf(engine: GameEngine, seat: number): RoundSkillDecision | null {
  const offer = roundSkillOfferOf(engine, seat);
  if (!offer) return null;
  return {
    kind: "roundSkillDraft",
    candidates: offer.candidates.map(skillFaceOf),
    confirmedSkillId: offer.confirmedSkillId,
  };
}

export function roundSkillDecisionPointOf(engine: GameEngine, seat: number): string | null {
  if (!pendingRoundSkillOffer(engine, seat)) return null;
  return `${engine.gameId}/roundDraft/${engine.round}/${seat}`;
}
