import type { GameEngine } from "./authority";
import { emitGameEvent, type GameEvent } from "./game-events";
import { JINNANG_CARDS } from "./jinnang";
import type { GameSnapshot } from "./snapshot";
import { WORLD_TRENDS, type TrendName } from "./world-trend";

interface ScoredCard {
  readonly seat: number;
  readonly cardId: string;
}

/** 成绩按座位保存。富甲天下在开赛时锁定各席现金，重连和跨轮沿用同一起点。 */
export type TrendContest = {
  readonly startRound: number;
  readonly endRound: number;
  readonly scores: readonly number[];
} & (
  | { readonly name: "猛攻时刻" }
  | { readonly name: "奇谋百出"; readonly scoredCards: readonly ScoredCard[] }
  | { readonly name: "富甲天下"; readonly openingCash: readonly number[] }
) &
  (
    | { readonly phase: "active" }
    | {
        readonly phase: "finished";
        /** 终榜保留锁榜时的破产状态，后续破产不追溯本场资格。 */
        readonly bankruptSeats: readonly number[];
        readonly leadingSeats: readonly number[];
        readonly winnerSeat: number | null;
      }
  );

function isContest(name: TrendName): name is TrendContest["name"] {
  return name === "猛攻时刻" || name === "奇谋百出" || name === "富甲天下";
}

function publishContest(g: GameEngine, contest: TrendContest | null): void {
  if (contest === g.trendContest) return;
  g.trendContest = contest;
  // 实际出牌已随宣布、收窗或拦停交付，公布成绩时不重发名录。
  const standings = contest?.name === "奇谋百出" ? { ...contest, scoredCards: [] } : contest;
  emitGameEvent(g, null, { kind: "trendContestChanged", contest: standings });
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

/** 预告不计分。活动生效时在轮首技能和首席行动前开赛。 */
export function recordTrendEvent(g: GameEngine, event: GameEvent): void {
  if (event.kind === "trendChanged") {
    const { trend } = event;
    if (trend === null) return;
    if (trend.phase !== "active" || !isContest(trend.name)) return publishContest(g, null);
    const start = {
      phase: "active" as const,
      startRound: trend.startRound,
      endRound: trend.endRound,
      scores: g.players.map(() => 0),
    };
    switch (trend.name) {
      case "富甲天下":
        return publishContest(g, {
          ...start,
          name: trend.name,
          openingCash: g.players.map((p) => p.cash),
        });
      case "奇谋百出":
        return publishContest(g, { ...start, name: trend.name, scoredCards: [] });
      case "猛攻时刻":
        return publishContest(g, { ...start, name: trend.name });
    }
  }
  const contest = g.trendContest;
  if (contest === null || contest.phase !== "active" || event.kind === "trendContestChanged")
    return;
  if (contest.name === "奇谋百出") {
    const updated = recordContestCards(contest, event);
    if (updated === contest) return;
    const scores = [...contest.scores];
    for (const card of updated.scoredCards.slice(contest.scoredCards.length)) scores[card.seat]++;
    return publishContest(g, { ...updated, scores });
  }
  if (contest.name === "富甲天下") {
    // 购地、交割与清算各用不同的事件。逐笔核对实有现金，挂债和估值变化不动榜。
    const scores = g.players.map(({ cash }, seat) => cash - contest.openingCash[seat]);
    if (scores.some((score, seat) => score !== contest.scores[seat]))
      publishContest(g, { ...contest, scores });
    return;
  }
  if (event.kind !== "propertyDamaged") return;
  // 燃烧和直接命中共用同一份实扣，以受击时的城主和伤害来源为准。
  const { sourceSeat, seat, shieldLoss, defenseLoss } = event;
  const points = shieldLoss + defenseLoss;
  if (
    sourceSeat === null ||
    sourceSeat === seat ||
    g.players[sourceSeat].isBankrupt ||
    points === 0
  )
    return;
  const scores = [...contest.scores];
  scores[sourceSeat] += points;
  publishContest(g, { ...contest, scores });
}

/** 全桌同分同名次，已破产玩家的历史成绩照列，领奖资格另算。 */
export function rankTrendContest(
  contest: TrendContest,
  players: readonly { isBankrupt: boolean }[],
) {
  const rows = contest.scores.map((score, seat) => {
    const isBankrupt =
      contest.phase === "finished"
        ? contest.bankruptSeats.includes(seat)
        : players[seat].isBankrupt;
    return { seat, score, isBankrupt, eligible: score > 0 && !isBankrupt };
  });
  rows.sort((a, b) => b.score - a.score);
  let rank = 0;
  return rows.map((row, index) => {
    if (index === 0 || row.score !== rows[index - 1].score) rank = index + 1;
    return { ...row, rank };
  });
}

function contestLeaders(contest: TrendContest, players: readonly { isBankrupt: boolean }[]) {
  const eligible = rankTrendContest(contest, players).filter((row) => row.eligible);
  return eligible.filter((row) => row.rank === eligible[0].rank).map((row) => row.seat);
}

/** 轮末收益入账以后锁定有效榜首，保留本场成绩直至下一场活动揭晓。 */
export function finishTrendContest(g: GameEngine): readonly number[] {
  const contest = g.trendContest;
  if (contest === null || contest.phase !== "active" || g.round !== contest.endRound) return [];
  const bankruptSeats = g.players.flatMap((p, seat) => (p.isBankrupt ? [seat] : []));
  const leadingSeats = contestLeaders(contest, g.players);
  const winnerSeat = leadingSeats.length === 1 ? leadingSeats[0] : null;
  publishContest(g, { ...contest, phase: "finished", bankruptSeats, leadingSeats, winnerSeat });
  return leadingSeats;
}

/** 拼点只决定领奖者，不改变榜单或同分名次。 */
export function recordContestWinner(g: GameEngine, winnerSeat: number): void {
  const contest = g.trendContest;
  if (contest?.phase !== "finished" || !contest.leadingSeats.includes(winnerSeat))
    throw new Error("竞赛领奖者不在本场榜首中");
  publishContest(g, { ...contest, winnerSeat });
}

/** 提前触发判胜时即使还要进行决胜拼点，也不再为未结束的竞赛保留成绩。 */
export function cancelTrendContest(g: GameEngine): void {
  if (g.trend === null || g.trend.phase === "scheduled" || !isContest(g.trend.name)) return;
  publishContest(g, null);
  g.trend = null;
  emitGameEvent(g, null, { kind: "trendChanged", trend: null });
}

/** 赛中必须恢复本场逐席成绩，不能重开零分榜或把下一场排期当成本场。 */
export function validateContestSnapshot({
  trend,
  trendContest,
  players,
  round,
}: GameSnapshot): void {
  const active = trend !== null && trend.phase === "active" && isContest(trend.name);
  if (!active && trendContest === null) return;
  if (
    trendContest === undefined ||
    trendContest === null ||
    !isContest(trendContest.name) ||
    !Array.isArray(trendContest.scores) ||
    trendContest.scores.length !== players.length ||
    trendContest.scores.some((score) =>
      trendContest.name === "富甲天下"
        ? !Number.isFinite(score)
        : !Number.isSafeInteger(score) || score < 0,
    )
  )
    throw new Error("快照 trendContest 缺少逐席竞赛成绩");
  if (trendContest.name === "奇谋百出") {
    const { scoredCards, scores } = trendContest;
    if (
      !Array.isArray(scoredCards) ||
      scoredCards.some(
        ({ seat, cardId }) =>
          !Number.isSafeInteger(seat) ||
          seat < 0 ||
          seat >= players.length ||
          !JINNANG_CARDS.some(({ id }) => id === cardId),
      ) ||
      scores.some((score, seat) => {
        const names = scoredCards.filter((c) => c.seat === seat).map((c) => c.cardId);
        return names.length !== score || new Set(names).size !== score;
      })
    )
      throw new Error("快照 trendContest 的计分牌名缺失、重复或与成绩不符");
  }
  if (trendContest.name === "富甲天下") {
    const { openingCash, scores, phase } = trendContest;
    // 锁榜后还有竞赛奖励与后续回合，届时的余额不能再用来校验本场成绩。
    if (
      !Array.isArray(openingCash) ||
      openingCash.length !== players.length ||
      players.some(
        ({ cash }, seat) =>
          !Number.isFinite(openingCash[seat]) ||
          openingCash[seat] < 0 ||
          scores[seat] < -openingCash[seat] ||
          (phase === "active" && cash - openingCash[seat] !== scores[seat]),
      )
    )
      throw new Error("快照 trendContest 的开赛现金缺失或与净增加额不符");
  }
  if (active) {
    if (
      trendContest.phase !== "active" ||
      trendContest.name !== trend.name ||
      trendContest.startRound !== trend.startRound ||
      trendContest.endRound !== trend.endRound
    )
      throw new Error("快照 trendContest 与当前竞赛不符");
    return;
  }
  if (
    trendContest.phase !== "finished" ||
    (trend !== null && trend.phase !== "scheduled") ||
    !Number.isSafeInteger(trendContest.startRound) ||
    trendContest.endRound !==
      trendContest.startRound + WORLD_TRENDS[trendContest.name].duration - 1 ||
    trendContest.endRound > round ||
    !Array.isArray(trendContest.bankruptSeats) ||
    new Set(trendContest.bankruptSeats).size !== trendContest.bankruptSeats.length ||
    trendContest.bankruptSeats.some(
      (seat) => !Number.isSafeInteger(seat) || !players[seat]?.isBankrupt,
    ) ||
    (round === trendContest.endRound &&
      players.some((p, seat) => p.isBankrupt && !trendContest.bankruptSeats.includes(seat)))
  )
    throw new Error("快照 trendContest 缺少有效的锁榜资格");
  const { leadingSeats, winnerSeat } = trendContest;
  const leaders = contestLeaders(trendContest, players);
  if (
    !Array.isArray(leadingSeats) ||
    leaders.length !== leadingSeats.length ||
    leaders.some((seat, index) => seat !== leadingSeats[index]) ||
    (winnerSeat === null ? leaders.length === 1 : !leaders.includes(winnerSeat))
  )
    throw new Error("快照 trendContest 缺少有效的竞赛结果");
}
