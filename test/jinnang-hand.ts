import type { GameEngine } from "@dafung/core/engine/authority";
import { armPhase, giveJinnang } from "@dafung/core/engine/planter";

export function armJinnang(game: GameEngine, cards: string[]) {
  giveJinnang(game, game.activeIndex, cards);
  armPhase(game, { turnPhase: "AwaitingJinnang" });
  return game.activePlayer;
}

/** 普通出牌用例隔离其他席位的反应牌。时机和响应窗用例保留原手牌。 */
export function armUnopposedJinnang(game: GameEngine, cards: string[]) {
  const player = armJinnang(game, cards);
  game.players.forEach((other, seat) => {
    if (other === player) return;
    giveJinnang(
      game,
      seat,
      other.jinnangHand.filter((id) => id !== "识破诡计" && id !== "半路杀出"),
    );
  });
  return player;
}
