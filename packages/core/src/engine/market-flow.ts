import type { GameEngine } from "./authority";
import { emitGameEvent } from "./game-events";
import { formatMoney } from "./money";

/** 为当前诸侯结算一次商市行情，银两不足时进入清算。 */
export function settleMarketSwing(g: GameEngine): "settled" | "liquidating" {
  const player = g.activePlayer;
  const rises = g.dice.nextFloat() < 0.5;
  const amount = 100 + Math.floor(g.dice.nextFloat() * 100);
  const delta = rises ? amount : -amount;
  if (rises) {
    player.cash += amount;
  } else if (g.payOrLiquidate(player, null, amount) === "liquidating") {
    return "liquidating";
  }
  emitGameEvent(g, g.activeIndex, { kind: "cashChanged", delta, reason: "stock" });
  g.dispatchMoment(rises ? "CashGained" : "CashLost", { subject: g.activeIndex, amount });
  g.logEvent(
    "system",
    player.guohao,
    `${player.guohao} 遇商市行情${rises ? "看涨" : "看跌"} ${rises ? "+" : "−"}${formatMoney(amount)}`,
    `stock player=${player.id} delta=${delta} cash=${player.cash}`,
    delta,
  );
  return "settled";
}
