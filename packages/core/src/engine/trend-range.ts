import { BASE_RAM_RANGE, ramText, type JinnangCardDef } from "./jinnang";
import { WORLD_TRENDS, type WorldTrend } from "./world-trend";

type CurrentTrend = Pick<WorldTrend, "name" | "phase"> | null;

/** 权威排期和座位公开信息只按当前生效的大势判定射程。 */
export function ramRange(trend: CurrentTrend): number {
  return trend !== null && trend.phase === "active" && trend.name === "兵荒马乱"
    ? WORLD_TRENDS.兵荒马乱.range
    : BASE_RAM_RANGE;
}

export function jinnangText(card: JinnangCardDef, trend: CurrentTrend): string {
  return card.effect.kind === "cityDamage" && card.effect.range === "ram"
    ? ramText(ramRange(trend))
    : card.text;
}
