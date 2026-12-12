// 组件收口：技能牌复用 Base UI Button 与轻点、长按手势。
import { Button } from "@base-ui/react/button";
import { useTapOrLongPress } from "@app/hooks/use-tap-or-long-press";
import type { ComponentPropsWithoutRef } from "react";
import { MatchSkillCardFace, type SkillCardProps } from "./MatchSkillCardFace";
import { skillCategoryLabel } from "./skill-category-label";

type CardPress = (trigger: HTMLElement) => void;

interface SkillCardButtonProps
  extends SkillCardProps, Omit<ComponentPropsWithoutRef<typeof Button>, "children" | "onClick"> {
  onTap: CardPress;
  onLongPress?: CardPress;
  unavailableReason?: string;
}

export function SkillCardButton({
  skill,
  cooldownLeft,
  onTap,
  onLongPress = onTap,
  unavailableReason,
  ...props
}: SkillCardButtonProps) {
  const press = useTapOrLongPress({ onTap, onLongPress });
  const label = [`查看${skill.name}`, skillCategoryLabel(skill)];
  if (cooldownLeft !== undefined && cooldownLeft > 0) label.push(`冷却剩 ${cooldownLeft} 轮`);
  if (unavailableReason !== undefined) label.push(unavailableReason);

  return (
    <Button aria-label={label.join("，")} {...props} type="button" {...press}>
      <MatchSkillCardFace skill={skill} cooldownLeft={cooldownLeft} />
    </Button>
  );
}
