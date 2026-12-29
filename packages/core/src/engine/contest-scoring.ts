import type { GameEngine } from "./authority";
import type { GameEvent } from "./game-events";
import type { TrendContest } from "./trend-contest";
import type { TrendName } from "./world-trend";

export function isContest(name: TrendName): name is TrendContest["name"] {
  return name === "猛攻时刻" || name === "奇谋百出" || name === "富甲天下";
}

/** 权威持有所有实际扣牌的牌位，座位事件只带本人牌位。未采用的应答不在扣牌清单内。 */
export function recordContestCards(
  contest: Extract<TrendContest, { name: "奇谋百出" }>,
  event: GameEvent,
) {
  if (contest.phase !== "active") return contest;
  let cards = contest.scoredCards;
  function record(seat: number, cardId: string, handIndex: number | undefined) {
    if (handIndex === undefined || cards.some((c) => c.seat === seat && c.cardId === cardId))
      return;
    cards = [...cards, { seat, cardId }];
  }
  if (event.kind === "jinnangAnnounced" && event.reaction !== true) {
    if (event.seat === null) throw new Error("奇谋百出缺少出牌座位");
    record(event.seat, event.cardId, event.handIndex);
  } else if (event.kind === "reactionAnswered" && event.spentCards !== undefined) {
    for (const card of event.spentCards) record(card.seat, card.cardId, card.handIndex);
  } else if (event.kind === "marchArrived" && event.interceptedBy !== undefined) {
    const { seat, cardId, handIndex } = event.interceptedBy;
    record(seat, cardId, handIndex);
  }
  return cards === contest.scoredCards ? contest : { ...contest, scoredCards: cards };
}

/** 只读当前局面。未变分时保留原榜，事件出口只发布发生变化的成绩。 */
export function nextTrendContest(
  { trendContest: contest, players }: Pick<GameEngine, "trendContest" | "players">,
  event: GameEvent,
): TrendContest | null {
  if (event.kind === "trendChanged") {
    const { trend } = event;
    if (trend === null) return contest;
    if (trend.phase !== "active" || !isContest(trend.name)) return null;
    const start = {
      phase: "active" as const,
      startRound: trend.startRound,
      endRound: trend.endRound,
      scores: players.map(() => 0),
    };
    switch (trend.name) {
      case "富甲天下":
        return { ...start, name: trend.name, openingCash: players.map((p) => p.cash) };
      case "奇谋百出":
        return { ...start, name: trend.name, scoredCards: [] };
      case "猛攻时刻":
        return { ...start, name: trend.name };
    }
  }
  if (contest === null || contest.phase !== "active" || event.kind === "trendContestChanged")
    return contest;
  if (contest.name === "奇谋百出") {
    const updated = recordContestCards(contest, event);
    if (updated === contest) return contest;
    const scores = [...contest.scores];
    for (const card of updated.scoredCards.slice(contest.scoredCards.length)) scores[card.seat]++;
    return { ...updated, scores };
  }
  if (contest.name === "富甲天下") {
    // 购地、交割与清算各用不同的事件。逐笔核对实有现金，挂债和估值变化不动榜。
    const scores = players.map(({ cash }, seat) => cash - contest.openingCash[seat]);
    return scores.some((score, seat) => score !== contest.scores[seat])
      ? { ...contest, scores }
      : contest;
  }
  if (event.kind !== "propertyDamaged") return contest;
  // 燃烧和直接命中共用同一份实扣，以受击时的城主和伤害来源为准。
  const { sourceSeat, seat, shieldLoss, defenseLoss } = event;
  const points = shieldLoss + defenseLoss;
  if (sourceSeat === null || sourceSeat === seat || players[sourceSeat].isBankrupt || points === 0)
    return contest;
  const scores = [...contest.scores];
  scores[sourceSeat] += points;
  return { ...contest, scores };
}
