import "./skill-cooldown.css";

/** 冷却周期来自技能定义，剩余轮数来自该诸侯的持技状态。 */
export function SkillCooldown({
  period,
  remaining,
  id,
}: {
  period: number | undefined;
  remaining?: number;
  id?: string;
}) {
  if (period === undefined) return null;
  return (
    <span id={id} className="skill-cooldown">
      <span>
        冷却周期 <span className="skill-cooldown-value">{period} 轮</span>
      </span>
      {remaining !== undefined && remaining > 0 && <span>冷却剩 {remaining} 轮</span>}
    </span>
  );
}
