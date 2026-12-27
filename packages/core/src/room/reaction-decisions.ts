import type { GameEngine } from "../engine/authority";
import { jinnangCardOf, REACTION_EXPECT } from "../engine/jinnang";
import { reactionSeatState } from "../engine/reaction-window";
import type { ReactionDecision } from "../protocol/reaction-choices";

/** 房间先排除托管与电脑席。同窗其他人应答不改变本席决策点。 */
export function reactionDecisionPointOf(engine: GameEngine, seat: number): string | null {
  if (engine.turnPhase !== "AwaitingReaction") return null;
  const pending = engine.pendingReaction!;
  if (reactionSeatState(pending, seat) !== "waiting") return null;
  return `${engine.gameId}/reaction/${pending.seq}/${seat}`;
}

/** 房间只给持有决策点的受询席投影可打的手牌位置。 */
export function reactionChoicesForSeat(engine: GameEngine, seat: number): ReactionDecision {
  const pending = engine.pendingReaction;
  if (pending === null) throw new Error("响应窗决策点缺少挂起的响应窗");
  const { view } = pending;
  const playable = engine.players[seat].jinnangHand.flatMap((cardId, handIndex) =>
    jinnangCardOf(cardId).effect.kind === REACTION_EXPECT[view.kind] ? [{ cardId, handIndex }] : [],
  );
  const marchTargets = pending.payload.kind === "march" ? pending.payload.marchTargets : [];
  return { kind: "respondReaction", playable, marchTargets };
}
