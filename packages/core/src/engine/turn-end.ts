import type { GameEngine } from "./authority";
import { settleCityBurning } from "./city-burning";
import { awardCityIncome, planCityIncome } from "./city-income";
import { playDuel } from "./pindian";
import { claimContestPrize, openContestPrize } from "./contest-prize";
import { expireCityShields, setCityDamageBonus } from "./defense";
import { beginTurnJinnang } from "./jinnang-execution";
import { grantRoundSkills, openRoundSkillDraft, roundSkillAnswerError } from "./round-skill-draft";
import { declareVictory } from "./victory";
import { finishTrendContest, recordContestWinner } from "./trend-contest";
import { settleTrendRest } from "./trend-rest";
import { closeRoundTrend, openRoundTrend } from "./world-trend";

export function endTurn(g: GameEngine): void {
  // 决策载荷已被消费，进入时机前离开原抉择相位，派发失败时仍可诊断（#649）。
  g.turnPhase = "EndTurn";
  g.dispatchMoment("TurnEnd", { subject: g.activeIndex });
  settleCityBurning(g);
  g.takeMarchBonus();
  if (g.cityDamageBonus > 0) setCityDamageBonus(g, 0);
  const extraTurn = g.pendingExtraTurn;
  if (extraTurn) {
    g.pendingExtraTurn = undefined;
    if (declareVictory(g)) return;
    if (!g.activePlayer.isBankrupt) {
      startTurn(g, "extra");
      return;
    }
  }

  const count = g.players.length;
  const first = (g.activeIndex + 1) % count;
  const remaining = (g.roundAnchor - first + count) % count;
  const next = nextScheduledSeat(g, first, remaining);
  if (next !== null) {
    if (extraTurn || !declareVictory(g)) {
      g.activeIndex = next;
      startTurn(g, "scheduled");
    }
    return;
  }

  g.dispatchMoment("RoundEnd", { subject: g.roundAnchor });
  const incomes = planCityIncome(g).filter(({ amount }) => amount > 0);
  for (const [index, city] of incomes.entries())
    awardCityIncome(g, city, index === incomes.length - 1);
  settleTrendRest(g);
  const leaders = finishTrendContest(g);
  closeRoundTrend(g);
  if (leaders.length > 0) continueContestDuel(g, leaders);
  else resumeAfterContest(g);
}

/** 独胜与拼点胜出在这里汇合，轮末判胜只在竞赛结清后继续。 */
export function continueContestDuel(g: GameEngine, contenders: readonly number[]): void {
  const contest = g.trendContest;
  if (contest?.phase !== "finished") throw new Error("竞赛拼点缺少已确定的成绩");
  if (contest.winnerSeat === null) {
    const winner = playDuel(g, { kind: "contest", name: contest.name }, contenders);
    if (winner === null) return;
    recordContestWinner(g, winner);
  }
  if (openContestPrize(g) === "awarded") resumeAfterContest(g);
}

/** 领奖失败仍停在原选择，只有结清后才判胜并推进下一轮。 */
export function chooseContestPrize(g: GameEngine, index: number): string | void {
  const reason = claimContestPrize(g, index);
  if (reason !== undefined) return reason;
  resumeAfterContest(g);
}

function resumeAfterContest(g: GameEngine): void {
  g.turnPhase = "EndTurn";
  if (g.alivePlayers().length === 0) throw new Error("回合收尾无存活玩家");
  if (declareVictory(g)) return;
  g.round += 1;
  openRoundTrend(g);
  if (!openRoundSkillDraft(g)) resumeAfterRoundSkillDraft(g);
}

export function chooseRoundSkill(g: GameEngine, seat: number, skillId: string): string | void {
  const reason = roundSkillAnswerError(g, seat, skillId);
  if (reason !== null) return reason;
  const draft = g.pendingRoundSkillDraft!;
  const offer = draft.offers.find((entry) => entry.seat === seat)!;
  offer.confirmedSkillId = skillId;
  if (draft.offers.some((entry) => entry.confirmedSkillId === null)) return;
  grantRoundSkills(g, draft.offers);
  g.pendingRoundSkillDraft = null;
  g.turnPhase = "EndTurn";
  resumeAfterRoundSkillDraft(g);
}

function resumeAfterRoundSkillDraft(g: GameEngine): void {
  selectFirstRoundSeat(g);
  g.dispatchMoment("RoundStart", { subject: g.roundAnchor });
  selectFirstRoundSeat(g);
  startTurn(g, "scheduled");
}

function selectFirstRoundSeat(g: GameEngine): void {
  const next = nextScheduledSeat(g, g.roundAnchor, g.players.length);
  if (next === null) throw new Error("轮首无存活玩家");
  g.activeIndex = next;
}

/** 座位按固定首动锚点分轮，离场玩家仍占原座位。 */
function nextScheduledSeat(g: GameEngine, first: number, count: number): number | null {
  for (let offset = 0; offset < count; offset++) {
    const seat = (first + offset) % g.players.length;
    if (!g.players[seat].isBankrupt) return seat;
  }
  return null;
}

function startTurn(g: GameEngine, kind: "scheduled" | "extra"): void {
  g.turnNumber += 1;
  if (kind === "scheduled") expireCityShields(g, g.activeIndex);
  g.dispatchMoment("TurnStart", { subject: g.activeIndex });
  g.turnPhase = "Roll";
  // 行军骰面与路径仍供当前命令的演出消费，下一次行军会覆盖它们。
  g.lastLandOutcome = null;
  g.pendingLand = null;
  g.pendingJinnang = null;
  g.pendingReaction = null;
  beginTurnJinnang(g);
}
