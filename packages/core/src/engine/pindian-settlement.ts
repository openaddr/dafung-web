import type { GameEngine } from "./authority";
import { jinnangCardOf } from "./jinnang";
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
    const effect = jinnangCardOf(cardId).effect;
    if (effect.kind !== "pindianBonus") throw new Error(`拼点用牌效果不符：${cardId}`);
    bonuses.set(seat, effect.amount);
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
      `${player.guohao} 打出「${cardId}」，拼点值 +${effect.amount}`,
      `pindianBonus player=${player.id} card=${cardId} amount=${effect.amount}`,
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
  continueVictoryDuel(g, settleDuelRolls(g, sides, null).leadingSeats);
}
