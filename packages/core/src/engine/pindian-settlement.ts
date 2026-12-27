import type { GameEngine } from "./authority";
import { continueContestDuel } from "./contest-settlement";
import { pindianBonusOf } from "./jinnang";
import { settleDuelRolls, type Pindian } from "./pindian";
import type { ReactionCardSpend } from "./reaction-window";
import { finishTreasureExploration } from "./treasure-flow";
import { continueVictoryDuel } from "./victory";

export function settlePindian(
  g: GameEngine,
  pindian: Pindian,
  spentCards: ReactionCardSpend[],
): void {
  const bonuses = new Map<number, number>();
  for (const { seat, cardId } of spentCards) {
    const bonus = pindianBonusOf(cardId);
    bonuses.set(seat, bonus);
    const player = g.players[seat];
    g.dispatchMoment("JinnangAnnounced", {
      subject: seat,
      cardId,
      reaction: true,
      targetSeats: [seat],
    });
    g.logEvent(
      "system",
      player.guohao,
      `${player.guohao} 打出「${cardId}」，拼点值 +${bonus}`,
      `pindianBonus player=${player.id} card=${cardId} amount=${bonus}`,
    );
  }
  const sides = pindian.rolls.map((roll) => {
    const bonus = bonuses.get(roll.seat);
    return bonus === undefined ? roll : { ...roll, bonus };
  });
  if (pindian.kind === "treasure") {
    finishTreasureExploration(g, pindian, sides[0]);
    return;
  }
  const leaders = settleDuelRolls(g, sides, pindian);
  if (pindian.kind === "contest") continueContestDuel(g, leaders);
  else continueVictoryDuel(g, leaders);
}
