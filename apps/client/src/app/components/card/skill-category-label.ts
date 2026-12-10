import { isActiveSkill, type SkillDef } from "@dafung/core/engine/skills";

export function skillCategoryLabel(skill: SkillDef): "主动" | "被动" {
  return isActiveSkill(skill) ? "主动" : "被动";
}
