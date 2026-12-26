// 组件收口：技能牌复用 Base UI Button 与轻点、长按手势。
import { Button } from "@base-ui/react/button";
import { useTapOrLongPress } from "@app/hooks/use-tap-or-long-press";
import type { ComponentPropsWithoutRef } from "react";
import { MatchSkillCardFace, type SkillCardProps } from "./MatchSkillCardFace";
import { skillCategoryLabel } from "./skill-category-label";

type CardPress = (trigger: HTMLElement) => void;

// 页签切走或新抉择接管时，原牌钮仍可能挂载。旧触点不能打开查阅或选牌。
function whenVisible(press: CardPress): CardPress {
  return (trigger) => {
    if (trigger.closest("[hidden], [inert], :disabled") === null) press(trigger);
  };
}

interface SkillCardButtonProps
  extends SkillCardProps, Omit<ComponentPropsWithoutRef<typeof Button>, "children" | "onClick"> {
  onTap: CardPress;
  onLongPress?: CardPress;
  pressScope?: boolean;
  unavailableReason?: string;
}

export function SkillCardButton({
  skill,
  cooldownLeft,
  onTap,
  onLongPress = onTap,
  pressScope,
  unavailableReason,
  ...props
}: SkillCardButtonProps) {
  const press = useTapOrLongPress({
    scope: pressScope,
    onTap: whenVisible(onTap),
    onLongPress: whenVisible(onLongPress),
  });
  const label = [`查看${skill.name}`, skillCategoryLabel(skill)];
  if (cooldownLeft !== undefined && cooldownLeft > 0) label.push(`冷却剩 ${cooldownLeft} 轮`);
  if (unavailableReason !== undefined) label.push(unavailableReason);

  return (
    <Button aria-label={label.join("，")} {...props} type="button" {...press}>
      <MatchSkillCardFace skill={skill} cooldownLeft={cooldownLeft} />
    </Button>
  );
}
