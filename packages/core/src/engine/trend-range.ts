import { CITY_JINNANG_RANGE, ramText, recoveryText, type JinnangCardDef } from "./jinnang";
import { recoveryAmount } from "./trend-recovery";
import { WORLD_TRENDS, type WorldTrend } from "./world-trend";

type CurrentTrend = Pick<WorldTrend, "name" | "phase"> | null;

/** 权威排期和座位公开信息只按当前生效的大势判定射程。 */
export function ramRange(trend: CurrentTrend): number {
  return trend !== null && trend.phase === "active" && trend.name === "兵荒马乱"
    ? WORLD_TRENDS.兵荒马乱.range
    : CITY_JINNANG_RANGE;
}

export function jinnangText(card: JinnangCardDef, trend: CurrentTrend): string {
  const { effect } = card;
  if (effect.kind === "cityDamage" && effect.range === "ram") return ramText(ramRange(trend));
  if (effect.kind === "cityDefenseRecovery")
    return recoveryText(recoveryAmount(effect.amount, trend), effect.maxDistance);
  return card.text;
}
