import type { GameEngine } from "./authority";
import { emitGameEvent, BONUS_DRAW_NAME, type JinnangDrawnBody } from "./game-events";
import { diceShuffle } from "./jinnang";

/** 起手随开局交付，只返回实际入手张数。 */
export function drawJinnang(g: GameEngine, seat: number, count: number): number {
  return dealJinnang(g, seat, count, "starting").length;
}

/** 回合摸牌、制衡、竞赛领奖和补牌共用一次入手事件，牌面只交给本席。 */
export function drawJinnangWithEvent(
  g: GameEngine,
  seat: number,
  count: number,
  origin: JinnangDrawnBody["origin"],
): void {
  const cardIds = dealJinnang(g, seat, count, origin);
  if (cardIds.length > 0)
    emitGameEvent(g, seat, {
      kind: "jinnangDrawn",
      origin,
      count: cardIds.length,
      cardIds,
    });
}

/** 活动和锦囊效果补牌按来源合记一行，其他发牌逐张记。 */
function isGroupedDraw(origin: string): origin is keyof typeof BONUS_DRAW_NAME {
  return Object.hasOwn(BONUS_DRAW_NAME, origin);
}

/** 从牌库抽牌。牌库空时洗回弃牌，两堆都空且一张也没有摸到才发 jinnangExhausted。
 *  对局日志只记张数。JinnangGained 时机每次入手派发一次，只携实际张数。 */
function dealJinnang(
  g: GameEngine,
  seat: number,
  count: number,
  origin: "starting" | JinnangDrawnBody["origin"],
): string[] {
  const p = g.players[seat];
  if (!p || p.isBankrupt) return [];
  const cards: string[] = [];
  const grouped = isGroupedDraw(origin);
  for (let k = 0; k < count; k++) {
    if (g.jinnangDeck.length === 0) {
      if (g.jinnangDiscard.length === 0) {
        if (cards.length === 0) emitGameEvent(g, seat, { kind: "jinnangExhausted" });
        break;
      }
      reshuffleDiscardIntoDeck(g, seat);
    }
    const id = g.jinnangDeck.pop()!;
    p.jinnangHand.push(id);
    cards.push(id);
    if (!grouped)
      g.logEvent(
        "system",
        p.guohao,
        `${p.guohao} 抽了一张锦囊(手牌 ${p.jinnangHand.length})`,
        `jinnangDraw player=${p.id} origin=${origin} handSize=${p.jinnangHand.length}`,
      );
  }
  if (grouped) {
    const name = BONUS_DRAW_NAME[origin];
    g.logEvent(
      "system",
      p.guohao,
      `${p.guohao} 因「${name}」摸到 ${cards.length} 张锦囊`,
      `jinnangDraw player=${p.id} origin=${origin} count=${cards.length} handSize=${p.jinnangHand.length}`,
    );
  }
  if (cards.length > 0) g.dispatchMoment("JinnangGained", { subject: seat, count: cards.length });
  return cards;
}

/** 弃牌堆洗回牌库(牌库耗尽的正式机制,非防御逻辑):弃牌堆骰序(diceShuffle 单源,
 *  g.dice 驱动——与开局 buildJinnangDeck 同一随机源,rngState 随快照序列化,联机/恢复
 *  确定性一致)整体洗成新牌库,弃堆清空。宣告走事件面:对局日志一行
 *  (jinnangReshuffle 机读前缀)与 jinnangReshuffled 事件。事件只含洗回张数，
 *  洗后牌序按 ADR-0016 保密。 */
function reshuffleDiscardIntoDeck(g: GameEngine, seat: number): void {
  const deck = diceShuffle(g.jinnangDiscard, g.dice);
  g.jinnangDeck = deck;
  g.jinnangDiscard = [];
  const p = g.players[seat];
  g.logEvent(
    "system",
    p.guohao,
    `${p.guohao} 弃牌堆 ${deck.length} 张洗回牌库`,
    `jinnangReshuffle player=${p.id} count=${deck.length}`,
  );
  emitGameEvent(g, seat, { kind: "jinnangReshuffled", count: deck.length });
}
