import "./skill-cooldown.css";

/** 冷却周期来自技能定义，剩余轮数来自该玩家的持技状态。 */
export function SkillCooldown({
  period,
  remaining,
}: {
  period: number | undefined;
  remaining?: number;
}) {
  if (period === undefined || period === 0) return null;
  return (
    <span className="skill-cooldown">
      <span>· 冷却周期 {period} 轮</span>
      {remaining !== undefined && remaining > 0 && (
        <span className="skill-cooldown-left">冷却剩 {remaining} 轮</span>
      )}
    </span>
  );
}
