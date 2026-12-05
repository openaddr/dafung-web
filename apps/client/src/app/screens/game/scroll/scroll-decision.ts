import type {
  BankruptcyInteractionView,
  RoundSkillDraftInteractionView,
  SeatInteractionView,
  SkillChoiceInteractionView,
  SkillSwapInteractionView,
} from "@dafung/core/protocol/seat-interaction";
import type { GameSnapshot } from "@app/store/gameStore";

export type ScrollDecision = { decisionPoint: string } & (
  | { kind: "bankruptcy"; view: BankruptcyInteractionView }
  | { kind: "roundSkillDraft"; view: RoundSkillDraftInteractionView }
  | { kind: "skillSwap"; view: SkillSwapInteractionView }
  | { kind: "skillChoice"; view: SkillChoiceInteractionView }
);

export function decisionScrollOf({
  decisionPoint,
  bankruptcy,
  roundSkillDraft,
  skillSwap,
  skillChoice,
}: SeatInteractionView<GameSnapshot>): ScrollDecision | null {
  if (decisionPoint === null) return null;
  if (bankruptcy !== null) return { kind: "bankruptcy", decisionPoint, view: bankruptcy };
  if (roundSkillDraft !== null)
    return { kind: "roundSkillDraft", decisionPoint, view: roundSkillDraft };
  if (skillSwap !== null) return { kind: "skillSwap", decisionPoint, view: skillSwap };
  if (skillChoice !== null) return { kind: "skillChoice", decisionPoint, view: skillChoice };
  return null;
}
