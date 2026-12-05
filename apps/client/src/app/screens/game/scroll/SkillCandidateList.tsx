import { Button } from "@base-ui/react/button";
import { useId } from "react";
import { SKILL_MOMENT_LABEL } from "@app/components/card/skill-timing";
import type { SkillFace } from "@dafung/core/room/skill-face";
import "./skill-candidate-list.css";

interface SkillCandidateListProps {
  candidates: readonly SkillFace[];
  selectedSkillId: string | null;
  interactive: boolean;
  onSelect: (skillId: string) => void;
}

export function SkillCandidateList({
  candidates,
  selectedSkillId,
  interactive,
  onSelect,
}: SkillCandidateListProps) {
  const listId = useId();
  return (
    <div className="skill-candidates">
      {candidates.map(({ id, name, category, when, desc, cooldown }, index) => {
        const base = listId + "-" + index;
        return (
          <Button
            key={id}
            type="button"
            className="skill-candidate"
            disabled={!interactive}
            aria-label={name}
            aria-describedby={
              base +
              "-type " +
              base +
              "-effect" +
              (cooldown === undefined ? "" : " " + base + "-period")
            }
            aria-pressed={id === selectedSkillId}
            onClick={() => onSelect(id)}
          >
            <span id={base + "-type"} className="skill-candidate-type">
              {category}
              {when !== undefined && " · " + SKILL_MOMENT_LABEL[when]}
            </span>
            <strong>{name}</strong>
            <span id={base + "-effect"} className="skill-candidate-effect">
              {desc}
            </span>
            {cooldown !== undefined && (
              <span id={base + "-period"} className="skill-candidate-period">
                冷却周期 {cooldown} 轮
              </span>
            )}
          </Button>
        );
      })}
    </div>
  );
}
