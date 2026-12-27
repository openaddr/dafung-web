import type {
  BankruptcyInteractionView,
  ContestPrizeInteractionView,
  SkillSwapInteractionView,
} from "@dafung/core/protocol/seat-interaction";
import type { SeatView } from "@app/store/gameStore";

export type ScrollDecision = { decisionPoint: string } & (
  | { kind: "contestPrize"; view: ContestPrizeInteractionView }
  | { kind: "bankruptcy"; view: BankruptcyInteractionView }
  | { kind: "skillSwap"; view: SkillSwapInteractionView }
);

export function decisionScrollOf({
  decisionPoint,
  bankruptcy,
  contestPrize,
  skillSwap,
}: SeatView): ScrollDecision | null {
  if (decisionPoint === null) return null;
  if (contestPrize !== null) return { kind: "contestPrize", decisionPoint, view: contestPrize };
  if (bankruptcy !== null) return { kind: "bankruptcy", decisionPoint, view: bankruptcy };
  if (skillSwap !== null) return { kind: "skillSwap", decisionPoint, view: skillSwap };
  return null;
}
