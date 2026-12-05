import type { HeldSkill } from "@dafung/core/engine/held-skills";
import { isTriggerSkill, skillById, skillCooldownLeft } from "@dafung/core/engine/skills";

export function heldSkillCardState(held: HeldSkill, round: number) {
  const skill = skillById(held.skillId);
  const period = "cooldown" in skill ? skill.cooldown : undefined;
  return {
    skill,
    cooldownLeft:
      period === undefined ? undefined : skillCooldownLeft(round, held.lastFiredRound, period),
    marks:
      isTriggerSkill(skill) && (skill.fireResetsMarks || held.marks > 0) ? held.marks : undefined,
  };
}
