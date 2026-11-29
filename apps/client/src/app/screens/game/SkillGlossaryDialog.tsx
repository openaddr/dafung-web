// 手册按名将目录的技能池顺序展示技能全文。
import { PileShell } from "./PileModal";
import { cn } from "@app/utils/cn";
import { heroById } from "@dafung/core/engine/heroes";
import { isActiveSkill, skillById } from "@dafung/core/engine/skills";
import { TESTIDS } from "./testids";
import "./skill-glossary.css";

export interface SkillGlossaryTarget {
  heroId: string;
  skillId: string | null;
}

export function SkillGlossaryDialog({
  target,
  onClose,
}: {
  target: SkillGlossaryTarget | null;
  onClose: () => void;
}) {
  if (target == null) return null;
  const hero = heroById(target.heroId);
  return (
    <PileShell
      title={hero.name}
      seal="技"
      sub="技能全览"
      testid={TESTIDS.skillGlossary}
      onClose={onClose}
    >
      <div className="skg-list">
        {hero.skillPool.map(skillById).map((s) => (
          <div
            key={s.id}
            data-testid={TESTIDS.skillGlossaryRow(s.id)}
            className={cn("skg-row", s.id === target.skillId && "is-hl")}
          >
            <div className="skg-shead">
              <i
                className={isActiveSkill(s) ? "skg-fu skg-fu-dia" : "skg-fu skg-fu-dot"}
                aria-hidden="true"
              />
              <span className="skg-sming">{s.name}</span>
              {isActiveSkill(s) && <span className="skg-cd">冷却 {s.cooldown} 轮</span>}
            </div>
            <div className="skg-sdesc">{s.desc}</div>
          </div>
        ))}
      </div>
    </PileShell>
  );
}
