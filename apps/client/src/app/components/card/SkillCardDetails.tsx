import { isActiveSkill, isTriggerSkill, type ActiveSkillDef } from "@dafung/core/engine/skills";
import { MatchSkillCardFace, type SkillCardProps } from "./MatchSkillCardFace";
import { SkillCooldown } from "./SkillCooldown";
import { SKILL_MOMENT_LABEL } from "./skill-timing";
import "./skill-card-details.css";

const ACTIVE_TARGET_LABEL: Record<ActiveSkillDef["target"], string> = {
  none: "无目标",
  other: "一名其他诸侯",
  any: "一名在场诸侯（含己）",
  city: "射程内的一座合法城池",
};

export interface SkillCardDetailsProps extends SkillCardProps {
  unavailableReason?: string;
}

/** 同一份牌文可嵌入查阅窗口、右栏或选技卷轴。 */
export function SkillCardDetails({
  skill,
  cooldownLeft,
  marks,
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
      <MatchSkillCardFace skill={skill} size="detail" cooldownLeft={cooldownLeft} marks={marks} />
      <div className="skill-card-details-copy">
        <p>{skill.desc}</p>
        <dl className="skill-card-details-fields">
          <div>
            <dt>时机</dt>
            <dd>{moment}</dd>
          </div>
          {active && skill.target !== "none" && (
            <div>
              <dt>目标</dt>
              <dd>{ACTIVE_TARGET_LABEL[skill.target]}</dd>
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
