// 身价计算:仅现金(单一口径,被胜利判定/排行榜/破产裁决复用)。
import type { Player } from "./model";

/**
 * 身价 = 仅现金(珍宝、城池账面均不计入)。
 * 购地会扣现金。城防升级免费，后续收入到账才计入身价。
 */
export function netWorth(player: Pick<Player, "cash">): number {
  return player.cash;
}
