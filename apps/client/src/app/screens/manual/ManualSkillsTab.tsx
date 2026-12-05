// 手册按主动技与被动技展示已登记的技能与完整效果。
import type { ActiveSkillDef, SkillDef } from "@dafung/core/engine/skills";
import { SKILLS, isActiveSkill, isTriggerSkill } from "@dafung/core/engine/skills";
import { SKILL_MOMENT_LABEL } from "@app/components/card/skill-timing";
import { SkillCooldown } from "@app/components/card/SkillCooldown";
import { HELD_SKILL_LIMIT } from "@dafung/core/engine/held-skills";
import { skillCategoryLabel } from "@dafung/core/room/skill-face";

/** 主动技目标域中文(§4.8 最短名词;口径随 core/skills.ts ActiveSkillDef.target 注释)。 */
const ACTIVE_TARGET_LABEL: Record<ActiveSkillDef["target"], string> = {
  none: "无目标",
  other: "一名其他诸侯",
  any: "任一诸侯(含己)",
  city: "一座合法城(射程内)", // #1388 T2 城目标域(火攻定向化)
};

function SkillRow({ skill }: { skill: SkillDef }) {
  const active = isActiveSkill(skill);
  return (
    <div className="border-b border-paper/15 px-1 py-2">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
        <span className="font-brush text-[18px] text-gold-bright">{skill.name}</span>
        <span className="flex flex-wrap gap-x-2 text-[12px] text-paper-dim">
          <span>
            {active
              ? ACTIVE_TARGET_LABEL[skill.target]
              : isTriggerSkill(skill)
                ? SKILL_MOMENT_LABEL[skill.when]
                : "常驻"}
          </span>
          <SkillCooldown period={"cooldown" in skill ? skill.cooldown : undefined} />
        </span>
      </div>
      <p className="m-0 mt-1 text-[14px] leading-[1.55] text-paper">{skill.desc}</p>
    </div>
  );
}

export default function ManualSkillsTab() {
  const groups = [SKILLS.filter(isActiveSkill), SKILLS.filter((skill) => !isActiveSkill(skill))];
  return (
    <div className="mx-auto flex w-[min(720px,94%)] flex-col gap-3 pb-2">
      <p className="m-0 text-[14px] text-paper-dim">
        从第 2 轮开始，每轮同时选技，每名诸侯最多持有 {HELD_SKILL_LIMIT} 项。
      </p>
      {groups
        .filter((skills) => skills.length > 0)
        .map((skills) => {
          const category = skillCategoryLabel(skills[0]);
          return (
            <section key={category} aria-label={category}>
              <h3 className="m-0 border-b border-gold/45 pb-1 font-brush text-[18px] text-gold">
                {category}
              </h3>
              {skills.map((skill) => (
                <SkillRow key={skill.id} skill={skill} />
              ))}
            </section>
          );
        })}
    </div>
  );
}
