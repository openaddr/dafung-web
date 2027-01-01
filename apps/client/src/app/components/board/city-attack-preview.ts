import type { estimateAttack } from "@dafung/core/engine/attack-estimate";
import { cityConquestStanding } from "@dafung/core/engine/city-conquest";
import type { OwnedSeatCity, SeatBoard } from "@dafung/core/protocol/seat-queries";
import { appliedDamageBonus, type SpearDamage } from "@app/fx/sharpen-spear";

export interface CityAttackPreview {
  shieldLoss: number;
  defenseLoss: number;
  remainingDefense: number;
  protected: boolean;
  immediateReward: number;
  sharpen?: SpearDamage;
  trendBonus?: number;
  forecast: { label: string; detail: string };
}

type AttackResult = ReturnType<typeof estimateAttack>["cities"][number];

/** 沙盘只列最重要的一项，榜下和读屏补齐本次若生效的累计数与接城依据。 */
function attackForecast(
  seats: SeatBoard["seats"],
  { owner, capital }: OwnedSeatCity,
  activeIndex: number,
  { impact, damageRanking, protected: saved, shieldLoss, defenseLoss, levelsLost }: AttackResult,
): CityAttackPreview["forecast"] {
  if (impact === "demolished") {
    const level = owner.level - levelsLost;
    return { label: `降至${level}级`, detail: `降至 ${level} 级，仍归${owner.guohao}` };
  }
  if (impact === "capitalBreached")
    return { label: `${owner.guohao}保旗`, detail: `都城失守，${owner.guohao}保旗` };
  if (owner.defense === 0) return { label: "免伤", detail: "都城免伤" };
  const retained = saved ? "空城计保城" : "未破防";
  if (capital?.seat === owner.seat) return { label: saved ? "空城计" : retained, detail: retained };
  const lost = impact === "conquest";
  const { winner, succession } = cityConquestStanding(seats, owner.seat, damageRanking);
  const own = activeIndex === owner.seat ? "误伤不计榜，" : "";
  if (winner === undefined) {
    const result = lost ? "回到无主" : retained;
    return { label: result, detail: own + result };
  }
  const name = seats[winner.seat].guohao;
  const current = cityConquestStanding(seats, owner.seat, owner.damageRanking).winner;
  const overtake = current !== undefined && current.seat !== winner.seat;
  const rival = damageRanking.find(({ seat }) => seat === activeIndex && seat !== winner.seat);
  const tied = rival?.damage === winner.damage && shieldLoss + defenseLoss > 0;
  const compare = rival === undefined || tied ? "" : `本席 ${rival.damage} 点，`;
  const score =
    succession === "firstToReach"
      ? `${tied ? "本席追平" : "同分"} ${winner.damage} 点，先达到的${name}`
      : `${name} ${winner.damage} 点${overtake ? "反超" : ""}`;
  const standing = own + compare + score;
  if (lost) return { label: `${name}接城`, detail: standing + "接城" };
  const lead = standing + (overtake ? "" : "领先");
  return saved
    ? { label: "空城计", detail: `${retained}，${lead}` }
    : { label: `${name}领先`, detail: `${lead}，${retained}` };
}

/** 城匾和右栏共用击穿后的余防、实扣和本席即时奖励。 */
export function cityAttackPreviews(
  hits: readonly AttackResult[],
  { cities, seats }: SeatBoard,
  seat: number,
  { base, bonus, wind }: { base: number; bonus: number; wind: number },
) {
  const previews = new Map<number, CityAttackPreview>();
  for (const hit of hits) {
    const { tileIndex } = hit.outcome;
    const { owner } = cities[tileIndex];
    if (owner === null) throw new Error(`受击城池 ${tileIndex} 缺少城主`);
    const reward = hit.rewards.find((r) => r.reason === "city-damage" && r.seat === seat);
    const trendBonus = appliedDamageBonus(hit, base + bonus, wind);
    previews.set(tileIndex, {
      shieldLoss: hit.shieldLoss,
      defenseLoss: hit.defenseLoss,
      remainingDefense: hit.remainingDefense,
      sharpen:
        bonus > 0 && owner.defense > 0
          ? { base, bonus, applied: appliedDamageBonus(hit, base, bonus) }
          : undefined,
      trendBonus: trendBonus > 0 ? trendBonus : undefined,
      protected: hit.protected,
      forecast: attackForecast(seats, { ...cities[tileIndex], owner }, seat, hit),
      immediateReward: reward === undefined ? 0 : reward.amount,
    });
  }
  return previews;
}
