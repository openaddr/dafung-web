import type { GameEvent } from "@dafung/core/engine/game-events";

/** 每次结算可紧跟一次榜单更新。只跨过这条更新，回执仍按原批下标关联播报。 */
export function nextReceiptIndex(
  events: readonly Pick<GameEvent, "kind">[],
  index: number,
): number {
  return events[index + 1]?.kind === "trendContestChanged" ? index + 2 : index + 1;
}
