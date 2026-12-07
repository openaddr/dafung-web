import { isActiveSkill, isTriggerSkill } from "@dafung/core/engine/skills";
import { MatchSkillCardFace, type SkillCardProps } from "./MatchSkillCardFace";
import { SkillCooldown } from "./SkillCooldown";
import { SKILL_MOMENT_LABEL } from "./skill-timing";
import "./skill-card-details.css";

export interface SkillCardDetailsProps extends SkillCardProps {
  unavailableReason?: string;
}

/** 同一份牌文可嵌入查阅窗口、右栏或选技卷轴。 */
export function SkillCardDetails({
  skill,
  cooldownLeft,
  unavailableReason,
}: SkillCardDetailsProps) {
  const active = isActiveSkill(skill);
  const moment = active
    ? "出牌阶段"
    : isTriggerSkill(skill)
      ? SKILL_MOMENT_LABEL[skill.when]
      : "常驻";
  const period = "cooldown" in skill ? skill.cooldown : undefined;
  return (
    <div className="skill-card-details">
      <MatchSkillCardFace skill={skill} size="detail" cooldownLeft={cooldownLeft} />
      <div className="skill-card-details-copy">
        <p>{skill.desc}</p>
        <dl className="skill-card-details-fields">
          <div>
            <dt>时机</dt>
            <dd>{moment}</dd>
          </div>
          {active && (
            <div>
              <dt>目标</dt>
              <dd>射程内的一座合法城池</dd>
            </div>
          )}
        </dl>
        <SkillCooldown period={period} remaining={cooldownLeft} />
        {unavailableReason !== undefined && (
          <p className="skill-card-details-unavailable">{unavailableReason}</p>
        )}
      </div>
    </div>
  );
}
