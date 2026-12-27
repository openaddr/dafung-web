import type { GameEngine } from "./authority";
import { playDuel } from "./pindian";
import { recordContestWinner } from "./trend-contest";
import { openContestPrize } from "./contest-prize";

/** 独胜与拼点胜出在这里汇合，轮末判胜只在竞赛结清后继续。 */
export function continueContestDuel(g: GameEngine, contenders: readonly number[]): void {
  const contest = g.trendContest;
  if (contest?.phase !== "finished") throw new Error("竞赛拼点缺少已确定的成绩");
  if (contest.winnerSeat === null) {
    const winner = playDuel(g, { kind: "contest", name: contest.name }, contenders);
    if (winner === null) return;
    recordContestWinner(g, winner);
  }
  openContestPrize(g);
}
