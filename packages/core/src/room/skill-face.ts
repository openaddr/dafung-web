import { skillById, type SkillDef } from "../engine/skills";

/** 诸侯在学技或换技前可以比较的公开牌面。 */
export interface SkillFace extends Pick<SkillDef, "id" | "name" | "desc"> {
  cooldown?: number;
}

export function skillFaceOf(skillId: string): SkillFace {
  const { id, name, desc, cooldown }: SkillFace = skillById(skillId);
  return { id, name, desc, cooldown };
}
