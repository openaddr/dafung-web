import { PublicActions, type PublicActionGroup } from "@app/fx/public-actions";
import type { GameEngine } from "@dafung/core/engine/authority";
import type { GameEvent } from "@dafung/core/engine/game-events";

export function broadcastReceipts(groups: readonly PublicActionGroup[]) {
  return groups.flatMap(({ actions }) => actions).flatMap(({ receipts }) => receipts);
}

export function recentReceipts(game: GameEngine, events: readonly GameEvent[] = game.gameEvents) {
  const actions = new PublicActions();
  actions.accept(game, events);
  return broadcastReceipts(actions.store.getState());
}
