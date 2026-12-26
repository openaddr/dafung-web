import { RecentBroadcast, type BroadcastGroup } from "@app/fx/recent-broadcast";
import type { GameEngine } from "@dafung/core/engine/authority";
import type { GameEvent } from "@dafung/core/engine/game-events";

export function broadcastReceipts(groups: readonly BroadcastGroup[]) {
  return groups.flatMap(({ actions }) => actions).flatMap(({ receipts }) => receipts);
}

export function recentReceipts(game: GameEngine, events: readonly GameEvent[] = game.gameEvents) {
  const broadcast = new RecentBroadcast();
  broadcast.accept(game, events);
  return broadcastReceipts(broadcast.store.getState());
}
