import type { GameEngine } from "@dafung/core/engine/authority";
import { beginGameEventBatch } from "@dafung/core/engine/game-events";

/** 单独观察回合结束引发的事件，保留引擎实际推进到的下一阶段。 */
export function finishTurn(game: GameEngine) {
  beginGameEventBatch(game);
  game.endTurn();
  return game.gameEvents;
}
