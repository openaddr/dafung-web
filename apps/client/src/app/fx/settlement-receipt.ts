import type { GameEvent } from "@dafung/core/engine/game-events";

/** 攻城预估和实收回执共用每笔分银的来源。 */
export function siegeRewardOrigin(reason: string) {
  switch (reason) {
    case "city-damage":
      return { kind: "damage" } as const;
    case "city-conquest":
      return { kind: "conquest" } as const;
    case "city-conquest-pool":
      return { kind: "pool" } as const;
    default:
      throw new Error(`城池结算：未知奖励类型 ${reason}`);
  }
}

/** 开疆拓土随接城一起到账，实收回执另记这笔奖励到账后的余额。 */
export function cityRewardOrigin({
  reason,
  cityReward,
}: Extract<GameEvent, { kind: "cashChanged" }>) {
  if (!cityReward) throw new Error("城池奖励缺少收款回执");
  if (reason === "trend-expansion")
    return { kind: "expansion", cashAfter: cityReward.cashAfter } as const;
  return siegeRewardOrigin(reason);
}

export type CityRewardKind = ReturnType<typeof cityRewardOrigin>["kind"];

export const CITY_REWARD_NAMES: Record<CityRewardKind, string> = {
  damage: "即时奖励",
  conquest: "攻陷奖励",
  pool: "结算奖励",
  expansion: "开疆拓土",
};

/** 每次结算可紧跟一次榜单更新。只跨过这条更新，回执仍按原批下标关联播报。 */
export function nextReceiptIndex(
  events: readonly Pick<GameEvent, "kind">[],
  index: number,
): number {
  return events[index + 1]?.kind === "trendContestChanged" ? index + 2 : index + 1;
}
