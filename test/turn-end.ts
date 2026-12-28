import type { GameEngine } from "@dafung/core/engine/authority";
import { beginGameEventBatch } from "@dafung/core/engine/game-events";
import { armPhase } from "@dafung/core/engine/planter";
import { answerRoundSkillDraft } from "./round-skill-answers";

/** 单独观察回合结束引发的事件，保留引擎实际推进到的下一阶段。 */
export function finishTurn(game: GameEngine) {
  beginGameEventBatch(game);
  game.endTurn();
  return game.gameEvents;
}

/** 跨轮时继续选技，逐批通知观察者，返回值只含回合结束那一批。 */
export function finishTurnAndDraft(game: GameEngine, observe?: () => void) {
  const events = finishTurn(game);
  observe?.();
  if (game.turnPhase === "AwaitingRoundSkillDraft") {
    answerRoundSkillDraft(game, (choice) => {
      const error = game.submitCommand(choice);
      if (error !== undefined) throw new Error(error);
      observe?.();
    });
  }
  return events;
}

/** 直接从本轮末席收尾，供只关心跨轮效果的场景使用。 */
export function finishRound(game: GameEngine) {
  const count = game.players.length;
  armPhase(game, { activeIndex: (game.roundAnchor + count - 1) % count });
  finishTurnAndDraft(game);
}
