import { isActiveSkill, isTriggerSkill, skillById, type SkillDef } from "../engine/skills";
import type { GameMoment } from "../engine/timing";

export function skillCategoryLabel(skill: SkillDef): "主动技" | "被动技" {
  return isActiveSkill(skill) ? "主动技" : "被动技";
}

/** 诸侯在学技或换技前可以比较的公开牌面。 */
export interface SkillFace extends Pick<SkillDef, "id" | "name" | "desc"> {
  category: ReturnType<typeof skillCategoryLabel>;
  cooldown?: number;
  when?: GameMoment;
}

export function skillFaceOf(skillId: string): SkillFace {
  const skill = skillById(skillId);
  const { id, name, desc } = skill;
  return {
    id,
    name,
    desc,
    category: skillCategoryLabel(skill),
    when: isTriggerSkill(skill) ? skill.when : undefined,
    cooldown: "cooldown" in skill ? skill.cooldown : undefined,
  };
}
