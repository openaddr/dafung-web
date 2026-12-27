import type { GameEngine } from "./authority";
import { finishMatch } from "./match-result";
import { netWorth } from "./networth";
import { cancelTrendContest } from "./trend-contest";
import { playDuel } from "./pindian";

/** 最高现金并列时，回合收尾进入决胜拼点。 */
export function declareVictory(g: GameEngine): boolean {
  const alive = g.players.flatMap((player, seat) =>
    player.isBankrupt ? [] : [{ seat, cash: netWorth(player) }],
  );
  if (alive.length === 0) return false;
  const highestCash = Math.max(...alive.map(({ cash }) => cash));
  if (alive.length > 1 && highestCash < g.targetNetWorth) return false;
  cancelTrendContest(g);
  if (alive.length === 1) {
    finishMatch(g, { winner: g.players[alive[0].seat], reason: "LastStanding" });
    return true;
  }
  continueVictoryDuel(
    g,
    alive.filter(({ cash }) => cash === highestCash).map(({ seat }) => seat),
  );
  return true;
}

export function continueVictoryDuel(g: GameEngine, contenders: number[]): void {
  const winner = playDuel(g, { kind: "victory" }, contenders);
  if (winner !== null) finishMatch(g, { winner: g.players[winner], reason: "TargetNetWorth" });
}
