import type { GameEngine, VictoryReason } from "./authority";
import { finalizeMatchStatistics } from "./match-statistics";
import type { Player } from "./model";
import { formatMoney } from "./money";
import { netWorth } from "./networth";
import { openPindianWindow, rollDuelSides, settleDuelRolls, type Pindian } from "./pindian";

/** 最高现金并列时，回合收尾进入决胜拼点。 */
export function declareVictory(g: GameEngine): boolean {
  const alive = g.players.flatMap((player, seat) =>
    player.isBankrupt ? [] : [{ seat, cash: netWorth(player) }],
  );
  if (alive.length === 0) return false;
  if (alive.length === 1) {
    finishVictory(g, g.players[alive[0].seat], "LastStanding");
    return true;
  }
  const highestCash = Math.max(...alive.map(({ cash }) => cash));
  if (highestCash < g.targetNetWorth) return false;
  continueVictoryDuel(
    g,
    alive.filter(({ cash }) => cash === highestCash).map(({ seat }) => seat),
  );
  return true;
}

/** 决胜平局只让最高拼点值的席位进入下一轮。 */
export function continueVictoryDuel(g: GameEngine, contenders: number[]): void {
  while (contenders.length > 1) {
    const pindian: Pindian = { kind: "victory", rolls: rollDuelSides(g, contenders) };
    if (openPindianWindow(g, pindian)) return;
    contenders = settleDuelRolls(g, pindian.rolls, null).leadingSeats;
  }
  finishVictory(g, g.players[contenders[0]], "TargetNetWorth");
}

function finishVictory(
  g: GameEngine,
  winner: Player,
  reason: Exclude<VictoryReason, "None">,
): void {
  g.isOver = true;
  g.winner = winner;
  g.winReason = reason;
  g.phase = "GameOver";
  g.turnPhase = "GameOver";
  const statistics = finalizeMatchStatistics(g);
  g.logEvent(
    "victory",
    winner.guohao,
    `「天下归一」${winner.guohao} 称帝!身价 ${formatMoney(netWorth(winner))}`,
    `victory winner=${winner.id} reason=${reason} netWorth=${netWorth(winner)}`,
  );
  g.dispatchMoment("GameOver", { subject: g.players.indexOf(winner) });
  // 终局时机之后记录机读终态面板（ADR-0014）。
  g.logEvent(
    "final",
    winner.guohao,
    `终局:${winner.guohao} 称帝(${reason === "LastStanding" ? "群雄尽灭" : "富甲天下"}),历 ${g.round} 轮 ${g.turnNumber} 回合`,
    JSON.stringify({
      type: "final",
      round: g.round,
      turnNumber: g.turnNumber,
      winner: winner.id,
      winReason: reason,
      statistics,
      players: g.players.map((p) => ({
        id: p.id,
        guohao: p.guohao,
        isBot: p.isBot,
        isBankrupt: p.isBankrupt,
        cash: p.cash,
        netWorth: netWorth(p),
        position: p.position,
      })),
    }),
  );
}
