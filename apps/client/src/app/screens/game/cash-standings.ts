import { formatMoney } from "@dafung/core/engine/money";
import type { WarlordDetails } from "@dafung/core/protocol/seat-queries";

/** 只比较左翼已归账的现金。达标仍可能被扣银，胜者另等正式判词。 */
export function cashStandings(warlords: readonly WarlordDetails[], target: number) {
  const alive = warlords.filter((player) => !player.isBankrupt);
  // 最后一席等退场结束后随画卷判胜，不再需要追赶目标身价。
  if (alive.length < 2) return null;
  const highest = Math.max(...alive.map((player) => player.cash));
  const tied = alive.filter((player) => player.cash === highest).length > 1;
  return warlords.map(({ cash, isBankrupt }) => {
    if (isBankrupt) return null;
    const lead = cash === highest ? (tied ? "并列领跑" : "领跑") : null;
    const reached = cash >= target;
    const gap = reached ? "" : formatMoney(target - cash);
    return {
      lead,
      reached,
      caption: reached ? "达标待结算" : `差 ${gap}`,
      ratio: Math.min(cash / target, 1),
      description: `目标身价 ${formatMoney(target)}，${reached ? "达标，待结算" : "还差 " + gap}${lead ? "，" + lead : ""}`,
    };
  });
}

export type CashStandings = ReturnType<typeof cashStandings>;
export type CashStanding = NonNullable<CashStandings>[number];
