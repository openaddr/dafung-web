// 点名将卡查阅技能池，点技名时高亮对应条目。
import { useState } from "react";
import { HEROES } from "@dafung/core/engine/heroes";
import { HeroCardFace, skillIdFromClick } from "@app/components/card/HeroCardFace";
import { SelectableFaceButton } from "@app/components/card/SelectableFaceButton";
import {
  SkillGlossaryDialog,
  type SkillGlossaryTarget,
} from "@app/screens/game/SkillGlossaryDialog";
import { CARD_WALL_BASE_PX } from "./card-wall";
import { MANUAL_TID } from "./testids";

export default function ManualHeroesTab() {
  const [glossary, setGlossary] = useState<SkillGlossaryTarget | null>(null);
  return (
    <>
      <div
        className="flex flex-wrap justify-center gap-3.5"
        style={{ ["--hface-base" as string]: `${CARD_WALL_BASE_PX}px` }}
      >
        {HEROES.map((h) => (
          <SelectableFaceButton
            key={h.id}
            data-testid={MANUAL_TID.card(h.id)}
            onClick={(e) =>
              setGlossary({
                heroId: h.id,
                skillId: skillIdFromClick(e),
              })
            }
          >
            <HeroCardFace heroId={h.id} skillIds={h.skillPool} size="compact" />
          </SelectableFaceButton>
        ))}
      </div>
      <SkillGlossaryDialog target={glossary} onClose={() => setGlossary(null)} />
    </>
  );
}
