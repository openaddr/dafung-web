import type { SeatSnapshot } from "@dafung/core/protocol/seat-record";
import type { StrikePlayback } from "./city-strike";
import type { ActionProgress } from "./presentation";
import type { PublicActionGroup } from "./public-actions";

export interface PrizeIncome {
  readonly byTreasure: ReadonlyMap<string, { skill: string; amount: number }>;
  readonly totals: ReadonlyMap<string, number>;
}

/** 当次实际领到的珍宝逐件归账，排名和明细都只取已经揭晓的金额行。 */
function prizeIncome(
  groups: readonly PublicActionGroup[],
  round: number,
  seat: number,
): PrizeIncome | undefined {
  const end = groups.find((group) => group.kind === "roundEnd" && group.round === round);
  if (!end) return;
  const byTreasure = new Map<string, { skill: string; amount: number }>();
  const totals = new Map<string, number>();
  for (const { receipts } of end.actions) {
    for (const row of receipts) {
      if (
        row.kind !== "notice" ||
        row.seat !== seat ||
        row.trigger?.gain?.prizeNumber === undefined ||
        row.figure?.kind !== "money"
      )
        continue;
      const { name, gain } = row.trigger;
      const { amount } = row.figure;
      byTreasure.set(gain.treasure.id, { skill: name, amount });
      totals.set(name, (totals.get(name) ?? 0) + amount);
    }
  }
  return { byTreasure, totals };
}

/** 领奖可同批推进到下一轮。应答窗立即开放，榜单仍按燃烧与守城回执所属轮次等到实收。 */
export function contestSettling(
  { trendContest: contest }: SeatSnapshot,
  { pending }: StrikePlayback,
  pendingCashRounds: ReadonlySet<number>,
) {
  return (
    contest?.phase === "finished" &&
    (pendingCashRounds.has(contest.endRound) ||
      // 只扣盾的燃烧也会变分，但没有银两回执。
      pending.some(
        (row) =>
          row.kind === "strikeResult" &&
          row.loss?.origin === "burning" &&
          row.progress!.round === contest.endRound,
      ))
  );
}

/** 变分和原行动共用揭晓时点。已收的后续行动按公开事件倒回，不重算伤害或出牌资格。 */
export function contestStandings(
  { trendContest: contest, contestPrize }: SeatSnapshot,
  {
    groups,
    progress,
    warlords,
    cashGroups,
    prizePending,
  }: {
    groups: readonly PublicActionGroup[];
    progress: ActionProgress | null;
    warlords: readonly { cash: number }[];
    cashGroups: readonly PublicActionGroup[];
    prizePending: boolean;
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
  for (const [index, group] of groups.entries()) {
    if (group.round < contest.startRound || (contest.phase === "finished" && !settling)) break;
    for (const action of group.actions) {
      if (!action.scoring) continue;
      // 席位收支已经按城过滤回执。连营先结清的城未必排在首位，整手变分从出手前算。
      const shown = cashGroups[index].actions.find(({ id }) => id === action.id);
      for (let i = action.scoring.length - 1; i >= 0; i--) {
        const step = action.scoring[i];
        const pending =
          contest.name === "猛攻时刻"
            ? !shown?.receipts.some(
                (row) => row.kind === "city" && row.damage?.propertyId === step.propertyId,
              )
            : contest.name === "奇谋百出" && progress && step.seq > progress.seq;
        if (pending) {
          step.before.forEach((value, seat) => {
            scores[seat] -= step.after[seat] - value;
          });
        } else if (action.id === current && !before) {
          before = contest.name === "奇谋百出" ? step.before : action.scoring[0].before;
        }
      }
    }
  }
  const prize =
    verdictPending || settling
      ? null
      : prizePending
        ? { kind: "pendingPrize" as const }
        : contestPrize;
  return {
    contest: { ...contest, scores, ...(verdictPending && { winnerSeat: null }) },
    prize,
    income:
      prize?.kind === "treasure"
        ? prizeIncome(cashGroups, contest.endRound, prize.seat)
        : undefined,
    settling,
    before,
  };
}
