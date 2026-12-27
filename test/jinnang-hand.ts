import type { GameEngine } from "@dafung/core/engine/authority";
import { JINNANG_DECK_LIST } from "@dafung/core/engine/jinnang";
import { armPhase, giveJinnang } from "@dafung/core/engine/planter";

/** 从整副牌中扣除各席手牌和已放好的弃牌。 */
export function remainingJinnang(game: GameEngine, discard: string[] = []): string[] {
  const deck = [...JINNANG_DECK_LIST];
  for (const id of [...discard, ...game.players.flatMap((p) => p.jinnangHand)]) {
    const index = deck.indexOf(id);
    if (index < 0) throw new Error(`锦囊牌库缺少【${id}】`);
    deck.splice(index, 1);
  }
  return deck;
}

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
