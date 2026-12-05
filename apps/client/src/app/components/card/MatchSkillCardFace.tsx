import type { CSSProperties } from "react";
import type { ActiveSkillDef } from "@dafung/core/engine/skills";
import { MatchCardAtlasArt, MatchCardFrame } from "./MatchCardFrame";
import { MATCH_CARD_ART_ATLAS, RATIONS_ART } from "./jinnang-art";
import "./match-skill-card.css";

/** 按已接入的主动技效果选画心，扩展技能沿用其效果的画面。 */
const SKILL_ART = {
  fireBlast: { column: 3, row: 0, alt: "朱色羽扇和燃烧的铜灯" },
  relief: RATIONS_ART,
  warDrum: { column: 1, row: 0, alt: "带红缨的骑手策马疾驰" },
} as const satisfies Record<
  ActiveSkillDef["kind"],
  typeof RATIONS_ART | { column: number; row: number; alt: string }
>;

export function MatchSkillCardFace({
  skill,
  cooldownLeft,
  size,
}: {
  skill: ActiveSkillDef;
  cooldownLeft: number;
  size?: "standard" | "detail";
}) {
  const artwork = SKILL_ART[skill.kind];
  return (
    <MatchCardFrame
      name={skill.name}
      size={size}
      art={
        "column" in artwork ? (
          <MatchCardAtlasArt src={MATCH_CARD_ART_ATLAS} {...artwork} />
        ) : (
          <img src={artwork.src} alt={artwork.alt} draggable={false} />
        )
      }
    >
      {cooldownLeft > 0 && (
        <>
          <span
            className="match-skill-cooldown-film"
            aria-hidden="true"
            style={
              {
                "--skill-cooldown-sweep": `${(cooldownLeft / skill.cooldown) * 360}deg`,
              } as CSSProperties
            }
          />
          <span className="match-skill-cooldown-rounds">
            <span className="sr-only">冷却剩 </span>
            {cooldownLeft} 轮
          </span>
        </>
      )}
    </MatchCardFrame>
  );
}
