// 组件收口：牌钮复用 Base UI Button，查看牌文复用技能查阅弹窗。
import { useState } from "react";
import { SkillCardButton } from "@app/components/card/SkillCardButton";
import { SkillCardInspection } from "@app/components/card/SkillCardInspection";
import {
  captureSkillCardReadingOrigin,
  type SkillCardReadingOrigin,
} from "@app/components/card/skill-card-reading-origin";
import { skillCategoryLabel } from "@app/components/card/skill-category-label";
import { ROUND_SKILL_DRAFT_ROUNDS } from "@dafung/core/engine/constants";
import { HELD_SKILL_LIMIT } from "@dafung/core/engine/held-skills";
import { SKILLS, isActiveSkill, type SkillDef } from "@dafung/core/engine/skills";
import { MANUAL_TID } from "./testids";

export default function ManualSkillsTab() {
  const [reading, setReading] = useState<{
    skill: SkillDef;
    origin: SkillCardReadingOrigin;
  } | null>(null);

  const groups = [SKILLS.filter(isActiveSkill), SKILLS.filter((skill) => !isActiveSkill(skill))];
  return (
    <>
      <div className="mx-auto flex w-[min(720px,94%)] flex-col gap-3 pb-2">
        <p className="m-0 text-[14px] text-paper-dim">
          第 {ROUND_SKILL_DRAFT_ROUNDS.join("、")} 轮开始时，玩家同时选择技能。每名玩家最多持有{" "}
          {HELD_SKILL_LIMIT} 项技能。点牌查看完整效果与冷却周期。额外回合不减少冷却轮数。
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
                <div className="flex flex-wrap gap-2.5 py-2">
                  {skills.map((skill) => (
                    <SkillCardButton
                      key={skill.id}
                      skill={skill}
                      className="manual-skill-button"
                      data-testid={MANUAL_TID.card(skill.id)}
                      aria-haspopup="dialog"
                      onTap={(trigger) =>
                        setReading({ skill, origin: captureSkillCardReadingOrigin(trigger) })
                      }
                    />
                  ))}
                </div>
              </section>
            );
          })}
      </div>
      {reading !== null && (
        <SkillCardInspection
          skill={reading.skill}
          testid={MANUAL_TID.detail(reading.skill.id)}
          open
          origin={reading.origin}
          onClose={() => setReading(null)}
        />
      )}
    </>
  );
}
