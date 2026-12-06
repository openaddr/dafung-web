import { useState, type CSSProperties } from "react";
import type { SkillDef } from "@dafung/core/engine/skills";
import { skillCategoryLabel } from "@dafung/core/room/skill-face";
import { useGameStore } from "@app/store/gameStore";
import { MatchCardFrame } from "./MatchCardFrame";
import { skillCardArt } from "./skill-card-art";
import "./match-skill-card.css";

export interface SkillCardProps {
  skill: SkillDef;
  /** 持有者的剩余轮数和标记由调用方传入，查定义时省略。 */
  cooldownLeft?: number;
  marks?: number;
}

export function MatchSkillCardFace({
  skill,
  cooldownLeft = 0,
  marks,
  size,
}: SkillCardProps & { size?: "standard" | "detail" }) {
  const artwork = skillCardArt(skill.id);
  const [failedArtworkUrl, setFailedArtworkUrl] = useState<string | null>(null);
  if (typeof skill.desc !== "string" || skill.desc.trim() === "")
    throw new Error(`技能「${skill.id}」缺少牌文`);

  let cooldownFilm: CSSProperties | undefined;
  if (cooldownLeft > 0) {
    const period = "cooldown" in skill ? skill.cooldown : undefined;
    if (period === undefined || period <= 0)
      throw new Error(`技能「${skill.id}」冷却中但缺少冷却周期`);
    cooldownFilm = {
      "--skill-cooldown-sweep": `${(cooldownLeft / period) * 360}deg`,
    } as CSSProperties;
  }

  return (
    <MatchCardFrame
      name={skill.name}
      size={size}
      className="match-skill-card"
      corner={skillCategoryLabel(skill)}
      art={
        failedArtworkUrl === artwork.src ? (
          <span className="match-skill-art-error" role="alert">
            画心加载失败
          </span>
        ) : (
          <img
            key={artwork.src}
            src={artwork.src}
            alt={artwork.alt}
            draggable={false}
            onError={() => {
              setFailedArtworkUrl(artwork.src);
              useGameStore
                .getState()
                .pushHint(`技能「${skill.name}」画心加载失败（${artwork.src}）`, "error");
            }}
          />
        )
      }
    >
      {cooldownFilm !== undefined && (
        <span className="match-skill-cooldown-film" aria-hidden="true" style={cooldownFilm} />
      )}
      {(cooldownLeft > 0 || marks !== undefined) && (
        <span className="match-skill-card-state">
          {cooldownLeft > 0 && (
            <span className="match-skill-cooldown-rounds">
              <span className="sr-only">冷却剩 </span>
              {cooldownLeft} 轮
            </span>
          )}
          {marks !== undefined && <span>标记 {marks}</span>}
        </span>
      )}
    </MatchCardFrame>
  );
}
