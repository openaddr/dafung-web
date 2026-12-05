// 组件收口：牌钮复用 Base UI Button，查看牌文复用技能查阅弹窗。
import { useState } from "react";
import { SkillCardButton } from "@app/components/card/SkillCardButton";
import { SkillCardInspection } from "@app/components/card/SkillCardInspection";
import { HELD_SKILL_LIMIT } from "@dafung/core/engine/held-skills";
import { SKILLS, isActiveSkill, type SkillDef } from "@dafung/core/engine/skills";
import { skillCategoryLabel } from "@dafung/core/room/skill-face";
import { MANUAL_TID } from "./testids";
import "./manual-skills.css";

export default function ManualSkillsTab() {
  const [reading, setReading] = useState<{
    skill: SkillDef;
    trigger: HTMLElement;
    viewport: HTMLElement;
    scrollTop: number;
  } | null>(null);

  const inspect = (skill: SkillDef, trigger: HTMLElement) => {
    const viewport = trigger.closest<HTMLElement>('[data-slot="scroll-area-viewport"]');
    if (viewport === null) throw new Error("手册技能牌缺少目录滚动区");
    setReading({ skill, trigger, viewport, scrollTop: viewport.scrollTop });
  };

  const groups = [SKILLS.filter(isActiveSkill), SKILLS.filter((skill) => !isActiveSkill(skill))];
  return (
    <>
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
                <div className="flex flex-wrap gap-2.5 py-2">
                  {skills.map((skill) => (
                    <SkillCardButton
                      key={skill.id}
                      skill={skill}
                      className="manual-skill-button"
                      data-testid={MANUAL_TID.card(skill.id)}
                      aria-haspopup="dialog"
                      onTap={(trigger) => inspect(skill, trigger)}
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
          finalFocus={() => reading.trigger}
          onClose={() => {
            reading.viewport.scrollTop = reading.scrollTop;
            setReading(null);
          }}
        />
      )}
    </>
  );
}
