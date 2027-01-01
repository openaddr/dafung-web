import type { SeatSnapshot } from "@dafung/core/protocol/seat-record";
import type { StrikePlayback } from "./city-strike";
import type { ActionProgress } from "./presentation";
import type { PublicActionGroup } from "./public-actions";

/** 领奖等本轮燃烧和守城收益揭晓，拼点应答仍立即开放。 */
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
  { trendContest: contest }: SeatSnapshot,
  {
    groups,
    progress,
    warlords,
    cashGroups,
    pendingCashRounds,
  }: {
    groups: readonly PublicActionGroup[];
    progress: ActionProgress | null;
    warlords: readonly { cash: number }[];
    cashGroups: readonly PublicActionGroup[];
    pendingCashRounds: ReadonlySet<number>;
  },
) {
  if (contest?.phase !== "active") return null;
  // 预告轮的补给、守城收益仍在途时，开赛现金已包含它们。先留零分，避免泄露旧账。
  if (
    contest.name === "富甲天下" &&
    [...pendingCashRounds].some((round) => round < contest.startRound)
  )
    return { contest: { ...contest, scores: contest.scores.map(() => 0) }, openingPending: true };
  // 富甲天下与席位格同拍揭晓余额。
  const scores =
    contest.name === "富甲天下"
      ? warlords.map(({ cash }, seat) => cash - contest.openingCash[seat])
      : [...contest.scores];
  const current = progress?.actionId ?? groups[0]?.actions[0]?.id;
  let before: readonly number[] | undefined;
  const hits = new Map<number, { shield: number; defense: number }>();
  for (const [index, group] of groups.entries()) {
    if (group.round < contest.startRound) break;
    for (const action of group.actions) {
      if (!action.scoring) continue;
      // 席位收支已经按城过滤回执。连营先结清的城未必排在首位，整手变分从出手前算。
      const shown = cashGroups[index].actions.find(({ id }) => id === action.id);
      for (let i = action.scoring.length - 1; i >= 0; i--) {
        const step = action.scoring[i];
        const hit =
          contest.name === "猛攻时刻" &&
          shown?.receipts.find(
            (row) => row.kind === "city" && row.damage?.propertyId === step.propertyId,
          );
        const pending =
          contest.name === "猛攻时刻"
            ? !hit
            : contest.name === "奇谋百出" && progress && step.seq > progress.seq;
        if (pending) {
          step.before.forEach((value, seat) => {
            scores[seat] -= step.after[seat] - value;
          });
        } else if (action.id === current) {
          if (!before)
            before = contest.name === "奇谋百出" ? step.before : action.scoring[0].before;
          // 只拆解确有变分的命中，误伤不在其中。同批旧火按施火席分别列数。
          if (hit && hit.kind === "city") {
            const { sourceSeat, shieldLoss, defenseLoss } = hit.damage!;
            if (sourceSeat === null) throw new Error("猛攻计分缺少伤害来源");
            const total = hits.get(sourceSeat) ?? { shield: 0, defense: 0 };
            total.shield += shieldLoss;
            total.defense += defenseLoss;
            hits.set(sourceSeat, total);
          }
        }
      }
    }
  }
  return { contest: { ...contest, scores }, before, hits };
}
