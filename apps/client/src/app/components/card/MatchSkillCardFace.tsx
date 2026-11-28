import type { CSSProperties } from "react";
import { heroById } from "@dafung/core/engine/heroes";
import type { ActiveSkillDef } from "@dafung/core/engine/skills";
import { Lihui } from "./HeroCardFace";
import { MatchCardAtlasArt, MatchCardFrame } from "./MatchCardFrame";
import { MATCH_CARD_ART_ATLAS } from "./jinnang-art";
import "./match-skill-card.css";

const SKILL_ART = new Map<string, { column: 3; row: 0 | 1; alt: string }>([
  ["huogong", { column: 3, row: 0, alt: "朱色羽扇和燃烧的铜灯" }],
  ["zhenji", { column: 3, row: 1, alt: "华佗画像" }],
]);

export function MatchSkillCardFace({
  heroId,
  skill,
  cooldownLeft,
  size,
}: {
  heroId: string;
  skill: ActiveSkillDef;
  cooldownLeft: number;
  size?: "standard" | "detail";
}) {
  const hero = heroById(heroId);
  const artwork = SKILL_ART.get(skill.id);
  return (
    <MatchCardFrame
      name={skill.name}
      size={size}
      art={
        artwork === undefined ? (
          <Lihui src={hero.image} name={hero.name} />
        ) : (
          <MatchCardAtlasArt src={MATCH_CARD_ART_ATLAS} {...artwork} />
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
