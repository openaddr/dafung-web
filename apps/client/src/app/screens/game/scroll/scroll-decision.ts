import type {
  BankruptcyInteractionView,
  SeatInteractionView,
  SkillSwapInteractionView,
} from "@dafung/core/protocol/seat-interaction";
import type { GameSnapshot } from "@app/store/gameStore";

export type ScrollDecision = { decisionPoint: string } & (
  | { kind: "bankruptcy"; view: BankruptcyInteractionView }
  | { kind: "skillSwap"; view: SkillSwapInteractionView }
);

export function decisionScrollOf({
  decisionPoint,
  bankruptcy,
  skillSwap,
}: SeatInteractionView<GameSnapshot>): ScrollDecision | null {
  if (decisionPoint === null) return null;
  if (bankruptcy !== null) return { kind: "bankruptcy", decisionPoint, view: bankruptcy };
  if (skillSwap !== null) return { kind: "skillSwap", decisionPoint, view: skillSwap };
  return null;
}
