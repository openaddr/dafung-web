import type { GameEngine } from "./authority";
import { emitGameEvent, publishContest } from "./game-events";
import { isContest } from "./contest-scoring";
import { JINNANG_CARDS } from "./jinnang";
import type { GameSnapshot } from "./snapshot";
import { WORLD_TRENDS } from "./world-trend";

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
