import type { SeatSnapshot } from "@dafung/core/protocol/seat-record";
import type { StrikePlayback } from "./city-strike";
import { revealedCityAction } from "./city-damage-history";
import type { ActionProgress, SeatChange } from "./presentation";
import type { BroadcastGroup } from "./recent-broadcast";

/** 轮末三件珍宝逐件触发。只合计已归账且紧接同席得宝技能的实收。 */
function prizeIncome(
  groups: readonly BroadcastGroup[],
  round: number,
  seat: number,
  pending: readonly SeatChange[],
) {
  const end = groups.find((group) => group.kind === "roundEnd" && group.round === round);
  if (!end) return;
  const income = new Map<string, number>();
  for (const { receipts } of end.actions) {
    for (const [index, row] of receipts.entries()) {
      if (
        row.kind !== "notice" ||
        row.seat !== seat ||
        row.cashReason !== "skill" ||
        row.figure?.kind !== "money" ||
        pending.some(({ seq }) => seq === row.seq)
      )
        continue;
      const next = receipts[index + 1];
      if (
        next?.kind !== "notice" ||
        next.seat !== seat ||
        next.trigger?.moment !== "TreasureGained"
      )
        continue;
      const name = next.trigger.name;
      income.set(name, (income.get(name) ?? 0) + row.figure.amount);
    }
  }
  return Array.from(income);
}

/** 锁榜与末次燃烧、守城收益可同批到达。已经公开的拼点活窗始终优先。 */
export function contestSettling(
  { trendContest: contest, round, pendingReaction }: SeatSnapshot,
  { pending }: StrikePlayback,
) {
  return (
    contest?.phase === "finished" &&
    pendingReaction === null &&
    pending.some((row) =>
      row.kind === "cityIncome"
        ? row.round === contest.endRound
        : round === contest.endRound &&
          row.kind === "strikeResult" &&
          row.loss?.origin === "burning",
    )
  );
}

/** 变分和原行动共用揭晓时点。已收的后续行动按公开事件倒回，不重算伤害或出牌资格。 */
export function contestStandings(
  { trendContest: contest, contestPrize }: SeatSnapshot,
  groups: readonly BroadcastGroup[],
  {
    playback,
    progress,
    warlords,
    pendingSeatChanges,
  }: {
    playback: StrikePlayback;
    progress: ActionProgress | null;
    warlords: readonly { cash: number }[];
    pendingSeatChanges: readonly SeatChange[];
  },
  verdictPending: boolean,
  settling: boolean,
) {
  if (contest === null) return null;
  // 只在赛中使用与席位格同拍揭晓的余额。锁榜后保留公开成绩，不让领奖反过来改榜。
  const scores =
    contest.name === "富甲天下" && (contest.phase === "active" || settling)
      ? warlords.map(({ cash }, seat) => cash - contest.openingCash[seat])
      : [...contest.scores];
  const current = progress?.actionId ?? groups[0]?.actions[0]?.id;
  let before: readonly number[] | undefined;
  for (const group of groups) {
    if (group.round < contest.startRound || (contest.phase === "finished" && !settling)) break;
    for (const action of group.actions) {
      if (!action.scoring) continue;
      // 一张火烧连营仅有一拍，多城实扣各有序号，须按受击城而非第一笔序号揭晓。
      const hits =
        contest.name === "猛攻时刻"
          ? revealedCityAction(action, playback, progress, pendingSeatChanges)
          : null;
      for (let i = action.scoring.length - 1; i >= 0; i--) {
        const step = action.scoring[i];
        const pending =
          contest.name === "猛攻时刻"
            ? !hits?.receipts.some(
                (row) => row.kind === "city" && row.damage?.propertyId === step.propertyId,
              )
            : contest.name === "奇谋百出" && progress && step.seq > progress.seq;
        if (pending) {
          step.before.forEach((value, seat) => {
            scores[seat] -= step.after[seat] - value;
          });
        } else if (action.id === current && (!before || contest.name !== "奇谋百出"))
          before = step.before;
      }
    }
  }
  const prize = verdictPending || settling ? null : contestPrize;
  return {
    contest: { ...contest, scores, ...(verdictPending && { winnerSeat: null }) },
    prize,
    income:
      prize?.kind === "treasure"
        ? prizeIncome(groups, contest.endRound, prize.seat, pendingSeatChanges)
        : undefined,
    settling,
    before,
  };
}
