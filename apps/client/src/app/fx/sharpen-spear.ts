import { CITY_BURN_DAMAGE } from "@dafung/core/engine/defense";
import type { GameEvent } from "@dafung/core/engine/game-events";
import { jinnangCardOf } from "@dafung/core/engine/jinnang";
import { activeSkillById } from "@dafung/core/engine/skills";

type Hit = Extract<GameEvent, { kind: "propertyDamaged" }>;

export interface SharpenedSpear {
  turn: number;
  seat: number;
  bonus: number;
}

function baseDamage(origin: Hit["origin"], cardId: string | null) {
  if (origin === "burning") return CITY_BURN_DAMAGE;
  if (cardId === null) throw new Error("磨枪命中缺少原牌或技能");
  if (origin === "fireBlast") {
    const skill = activeSkillById(cardId);
    if (skill.kind !== "fireBlast") throw new Error("磨枪命中缺少火攻");
    return skill.params.damage;
  }
  const { effect } = jinnangCardOf(cardId);
  if (effect.kind !== "cityDamage" && effect.kind !== "fireWall")
    throw new Error(`磨枪命中缺少攻击伤害：${cardId}`);
  return effect.damage;
}

/** 先计磨枪，再计东风。预览和命中都只标出扣盾、扣防中实际用到的加成。 */
export function appliedDamageBonus(
  { shieldLoss, defenseLoss }: Pick<Hit, "shieldLoss" | "defenseLoss">,
  base: number,
  bonus: number,
) {
  return Math.min(bonus, Math.max(0, shieldLoss + defenseLoss - base));
}

export function sharpenedHit(spear: SharpenedSpear | null, hit: Hit, cardId: string | null) {
  if (!spear || hit.turn !== spear.turn || hit.sourceSeat !== spear.seat || hit.origin === "normal")
    return;
  const base = baseDamage(hit.origin, cardId);
  const applied = appliedDamageBonus(hit, base, spear.bonus);
  return { base, bonus: spear.bonus, applied };
}

export type SpearDamage = NonNullable<ReturnType<typeof sharpenedHit>>;

export function spearDescription({ base, bonus, applied }: SpearDamage) {
  return `基础伤害 ${base} 点，临阵磨枪累计 ${bonus} 点，实际加伤 ${applied} 点`;
}
