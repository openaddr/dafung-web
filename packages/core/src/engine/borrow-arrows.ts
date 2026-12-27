import type { SkillFiredBody } from "./game-events";
import { jinnangCardOf } from "./jinnang";
import type { Player } from "./model";

/** 出牌时确定的原牌，后续识破只会追加到其后。 */
export interface OriginalJinnang {
  cardId: string;
  discardIndex: number;
}

/** 原牌随实际使用的攻城方式一起公开。 */
export interface SiegeJinnang extends OriginalJinnang {
  attackCardId: string;
}

export function canBorrowArrows({ attackCardId }: SiegeJinnang): boolean {
  return attackCardId === "投石" || attackCardId === "冲车";
}

/** 实时折叠与历史播报共用。只有收牌位置可在按席投影时省略。 */
export function borrowedCardOf(event: SkillFiredBody): SiegeJinnang | undefined {
  const { borrowed, skillId } = event;
  if (skillId !== "caochuanjiejian") {
    if (borrowed !== undefined || event.handIndex !== undefined)
      throw new Error(`技能 ${skillId} 误带草船借箭的收牌记录`);
    return undefined;
  }
  if (borrowed === undefined) throw new Error("草船借箭缺少原牌");
  if (event.propertyId !== undefined) throw new Error("草船借箭误带空城计的保城记录");
  if (event.moment !== "SiegeHit" || !canBorrowArrows(borrowed))
    throw new Error("草船借箭的攻城方式或触发时机不符");
  if (!Number.isSafeInteger(borrowed.discardIndex) || borrowed.discardIndex < 0)
    throw new Error("草船借箭缺少有效弃牌位置");
  jinnangCardOf(borrowed.cardId);
  return borrowed;
}

/** 播报和战报都按实际使用方式说明原牌。 */
export function formatBorrowedCard({ attackCardId, cardId }: SiegeJinnang): string {
  return attackCardId === cardId
    ? `收下攻城的【${cardId}】`
    : `遭【${attackCardId}】后收下原牌【${cardId}】`;
}

/** 按同一弃牌位置移交，只有收牌席看见入手牌位。副本另按事件增加公开张数。 */
export function collectSiegeCard(
  discard: string[],
  owner: Pick<Player, "jinnangHand" | "jinnangHandCount">,
  { cardId, discardIndex }: OriginalJinnang,
  handIndex: number | undefined,
): void {
  if (discard[discardIndex] !== cardId)
    throw new Error(`草船借箭：弃牌位置 ${discardIndex} 无原牌【${cardId}】`);
  if (handIndex !== undefined || owner.jinnangHand.length > 0) {
    if (owner.jinnangHand.length !== handIndex || owner.jinnangHandCount !== handIndex)
      throw new Error(`草船借箭：入手位置 ${handIndex} 与现有手牌不符`);
    owner.jinnangHand.push(cardId);
  }
  discard.splice(discardIndex, 1);
}
