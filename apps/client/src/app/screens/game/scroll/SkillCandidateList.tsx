import { Button } from "@base-ui/react/button";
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
  return (
    <div className="skill-candidates">
      {candidates.map(({ id, name, desc, cooldown }) => (
        <Button
          key={id}
          type="button"
          className="skill-candidate"
          disabled={!interactive}
          aria-pressed={id === selectedSkillId}
          onClick={() => onSelect(id)}
        >
          <strong>{name}</strong>
          <span>{desc}</span>
          {cooldown !== undefined && <span>冷却周期 {cooldown} 轮</span>}
        </Button>
      ))}
    </div>
  );
}
