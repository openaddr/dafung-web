import { CITY_BURN_TURNS } from "@dafung/core/engine/constants";
import { CITY_BURN_DAMAGE, estimateCityDamageLoss } from "@dafung/core/engine/defense";
import { trendDamageBonus } from "@dafung/core/engine/world-trend";
import type { SeatBoard } from "@dafung/core/protocol/seat-queries";
import type { SeatPlayer, SeatSummary } from "@dafung/core/protocol/seat-record";
import type { StrikePlayback } from "@app/fx/city-strike";
import { pendingProtection } from "@app/fx/city-visibility";

export const riskDescription = {
  shield: "下次燃烧只耗护盾",
  defense: "下次燃烧可能扣防",
  breach: "下次燃烧可能破防",
  protection: "下次燃烧仍有空城计保城机会",
};

export type BurningRisk = keyof typeof riskDescription;

type FireConditions = Pick<
  SeatSummary,
  "trend" | "activeIndex" | "cityDamageBonus" | "round" | "turnNumber"
> & {
  players: readonly Pick<SeatPlayer, "heldSkills">[];
};

/** 只看已经揭晓的火纹和盾防。临阵磨枪仅影响施火者本回合收尾的旧火。 */
export function burningRisks(
  cities: SeatBoard["cities"],
  { trend, activeIndex, cityDamageBonus, round, players, turnNumber }: FireConditions,
  playback: StrikePlayback,
  visibleRound: number,
  visibleTurn: number | null,
) {
  // 换轮演出尚未交还时，不能把新一轮的风向与冷却标在旧火上。
  if (visibleRound !== round || !cities.some(({ owner }) => owner?.burning)) return;
  const risks = new Map<number, BurningRisk>();
  const damage = CITY_BURN_DAMAGE + trendDamageBonus(trend, "burning");
  const unrevealed = pendingProtection(playback);
  const first = new Map<number, { tile: number; turns: number }>();
  for (const { owner, tile } of cities) {
    if (!owner || !owner.burning || owner.defense === 0) continue;
    const { progress, sourceSeat, ignitedTurn } = owner.burning;
    const turns = CITY_BURN_TURNS - progress + Number(ignitedTurn === visibleTurn);
    const sharpen = turns === 1 && visibleTurn === turnNumber && sourceSeat === activeIndex;
    // 同一城主共用一次机会。旧火先看距离到期的回合数，同拍按城格顺序。
    const earlier = first.get(owner.seat);
    const protectionUsed = earlier !== undefined && earlier.turns <= turns;
    const { defenseLoss, protected: saved } = estimateCityDamageLoss(
      owner,
      damage,
      { round, players, activeIndex: sourceSeat, cityDamageBonus: sharpen ? cityDamageBonus : 0 },
      protectionUsed,
    );
    // 实际冷却已更新，但不能从另一城的火纹提前看出尚未揭晓的保城。
    const hiddenProtection =
      defenseLoss === owner.defense &&
      !protectionUsed &&
      sourceSeat !== owner.seat &&
      unrevealed.has(owner.seat);
    if (saved || hiddenProtection) {
      if (earlier) risks.set(earlier.tile, "breach");
      risks.set(tile.index, "protection");
      first.set(owner.seat, { tile: tile.index, turns });
    } else if (defenseLoss === owner.defense) risks.set(tile.index, "breach");
    else risks.set(tile.index, defenseLoss === 0 ? "shield" : "defense");
  }
  return risks;
}
