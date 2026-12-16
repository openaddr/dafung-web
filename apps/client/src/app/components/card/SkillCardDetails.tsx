import { MatchSkillCardFace, type SkillCardProps } from "./MatchSkillCardFace";
import { SkillCooldown } from "./SkillCooldown";
import { skillCategoryLabel } from "./skill-category-label";
import "./skill-card-details.css";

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
        <div className="skill-card-details-attributes">
          {skillCategoryLabel(skill)}
          <SkillCooldown period={period} remaining={cooldownLeft} />
        </div>
        {unavailableReason !== undefined && (
          <p className="skill-card-details-unavailable">{unavailableReason}</p>
        )}
        <p>{skill.desc}</p>
      </div>
    </div>
  );
}
