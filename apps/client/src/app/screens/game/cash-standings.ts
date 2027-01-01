import { formatMoney } from "@dafung/core/engine/money";
import type { WarlordDetails } from "@dafung/core/protocol/seat-queries";

/** 用原座次比较已归账的现金，破产席不参与。 */
export function cashLeaders(cash: readonly (number | null)[]) {
  const highest = Math.max(...cash.filter((value) => value !== null));
  return cash.flatMap((value, seat) => (value === highest ? [seat] : []));
}

/** 最后一席等退场结束后随画卷判胜，不再追赶目标身价。 */
export function racingCash(warlords: readonly Pick<WarlordDetails, "cash" | "isBankrupt">[]) {
  const balances = warlords.map((player) => (player.isBankrupt ? null : player.cash));
  return balances.filter((value) => value !== null).length < 2 ? null : balances;
}

/** 只比较左翼已归账的现金。达标仍可能被扣银，胜者另等正式判词。 */
export function cashStandings(warlords: readonly WarlordDetails[], target: number) {
  const balances = racingCash(warlords);
  if (!balances) return null;
  const leaders = cashLeaders(balances);
  const highest = balances[leaders[0]]!;
  // 并列领跑的下一档也可能有多席。差额始终对照同一拍的领跑额。
  const nearest = Math.max(
    ...balances.flatMap((cash) => (cash !== null && cash < highest ? [cash] : [])),
  );
  return balances.map((cash, seat) => {
    if (cash === null) return null;
    const lead = leaders.includes(seat) ? (leaders.length > 1 ? "并列领跑" : "领跑") : null;
    const reached = cash >= target;
    const remaining = Math.max(0, target - cash);
    const chase = cash === nearest ? highest - cash : null;
    const gap = formatMoney(remaining);
    const rank = chase === null ? lead : `最近追赶者，距领跑还差 ${formatMoney(chase)}`;
    return {
      lead,
      remaining,
      chase,
      reached,
      marked: reached || lead !== null || chase !== null,
      caption: reached ? "达标待结算" : `差 ${gap}`,
      ratio: Math.min(cash / target, 1),
      description: `目标身价 ${formatMoney(target)}，${reached ? "达标，待结算" : "还差 " + gap}${rank ? "，" + rank : ""}`,
    };
  });
}

export type CashStandings = ReturnType<typeof cashStandings>;
export type CashStanding = NonNullable<CashStandings>[number];
