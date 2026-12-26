import { MatchSkillCardFace, type SkillCardProps } from "./MatchSkillCardFace";

export interface SkillCardDetailsProps extends SkillCardProps {
  unavailableReason?: string;
}

/** 候选上方已有牌面时只列牌文。时机、目标和代价随声明一起展示。 */
export function SkillCardDetails({
  skill,
  cooldownLeft,
  unavailableReason,
  textOnly = false,
}: SkillCardDetailsProps & { textOnly?: boolean }) {
  const period = "cooldown" in skill ? skill.cooldown : undefined;
  return (
    <div className="skill-card-details" data-text-only={textOnly || undefined}>
      {!textOnly && <MatchSkillCardFace skill={skill} size="detail" cooldownLeft={cooldownLeft} />}
      <div className="skill-card-details-copy">
        {period !== undefined && period > 0 && (
          <span className="skill-card-period">冷却周期 {period} 轮</span>
        )}
        {unavailableReason !== undefined && (
          <p className="skill-card-details-unavailable">{unavailableReason}</p>
        )}
        <p>{skill.desc}</p>
      </div>
    </div>
  );
}
