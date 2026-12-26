import type { GameEngine } from "./authority";
import { finishMatch } from "./match-result";
import { netWorth } from "./networth";
import { openPindianWindow, rollDuelSides, settleDuelRolls, type Pindian } from "./pindian";

/** 最高现金并列时，回合收尾进入决胜拼点。 */
export function declareVictory(g: GameEngine): boolean {
  const alive = g.players.flatMap((player, seat) =>
    player.isBankrupt ? [] : [{ seat, cash: netWorth(player) }],
  );
  if (alive.length === 0) return false;
  if (alive.length === 1) {
    finishMatch(g, { winner: g.players[alive[0].seat], reason: "LastStanding" });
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
  finishMatch(g, { winner: g.players[contenders[0]], reason: "TargetNetWorth" });
}
