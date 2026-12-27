import type { Player } from "./model";

export interface ExchangeDiscard {
  /** 按牌名排列，重复次数即该牌弃置的张数。 */
  discardedCardIds: string[];
  /** 按原牌位降序移除，仅本人可见。 */
  handIndices?: number[];
}

/** 播报和战报只按本次公开的弃牌计数，洗回不改变已发生的弃置。 */
export function formatExchangeDiscard(discardedCardIds: readonly string[]): string {
  const counts = new Map<string, number>();
  for (const id of discardedCardIds) counts.set(id, (counts.get(id) ?? 0) + 1);
  return `弃置${Array.from(counts, ([id, count]) => `${id} ×${count}`).join("、")}`;
}

/** 按公开次序入堆，原牌位只在持牌席可见。副本另按本次弃置张数扣减公开张数。 */
export function applyExchangeDiscard(
  player: Pick<Player, "jinnangHand" | "jinnangHandCount">,
  discard: string[],
  { discardedCardIds, handIndices }: ExchangeDiscard,
): void {
  const count = discardedCardIds.length;
  if (!count || player.jinnangHandCount < count) throw new Error("制衡弃牌张数与持有张数不符");
  const hand = player.jinnangHand;
  if (hand.length > 0 || handIndices !== undefined) {
    if (handIndices === undefined || handIndices.length !== count)
      throw new Error("制衡弃牌缺少本人牌位");
    const removed = handIndices.map((index) => hand.splice(index, 1)[0]).sort();
    if (removed.some((cardId, i) => cardId !== discardedCardIds[i]))
      throw new Error("制衡弃牌与本人手牌不符");
  }
  discard.push(...discardedCardIds);
}
