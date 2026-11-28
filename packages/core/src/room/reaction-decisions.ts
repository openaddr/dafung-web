import type { GameEngine } from "../engine/authority";
import { jinnangCardOf, SINGLE_TARGET } from "../engine/jinnang";
import { REACTION_EXPECT } from "../engine/reaction-window";
import type { ReactionDecision } from "../protocol/reaction-choices";
import type { TargetStep } from "../protocol/target-selection";

/** 房间只给持有决策点的受询席投影手牌引用与候选份。 */
export function reactionChoicesForSeat(engine: GameEngine, seat: number): ReactionDecision {
  const pending = engine.pendingReaction;
  if (pending === null) throw new Error("反应决策点缺少挂起反应窗");
  const { view } = pending;
  const playable = engine.players[seat].jinnangHand.flatMap((cardId, handIndex) =>
    jinnangCardOf(cardId).effect.kind === REACTION_EXPECT[view.kind] ? [{ cardId, handIndex }] : [],
  );
  let shares: TargetStep | null = null;
  if (view.kind === "jinnang" && view.targets.requiresSelection) {
    const { kind, ids } = view.targets;
    shares = {
      domain: kind,
      ...SINGLE_TARGET,
      candidates: ids.map((id) => ({
        id,
        label: kind === "city" ? engine.board.at(id).name : engine.players[id].guohao,
        available: true,
      })),
    };
  }
  return { kind: "respondReaction", playable, shares };
}
