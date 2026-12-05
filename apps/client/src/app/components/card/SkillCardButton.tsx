// 组件收口：技能牌复用 Base UI Button 与轻点、长按手势。
import { Button } from "@base-ui/react/button";
import { useTapOrLongPress } from "@app/hooks/use-tap-or-long-press";
import { skillCategoryLabel } from "@dafung/core/room/skill-face";
import { useRef, type ComponentPropsWithoutRef } from "react";
import { MatchSkillCardFace, type SkillCardProps } from "./MatchSkillCardFace";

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
  marks,
  onTap,
  onLongPress = onTap,
  unavailableReason,
  ...props
}: SkillCardButtonProps) {
  const button = useRef<HTMLElement>(null);
  const press = useTapOrLongPress({
    onTap: () => onTap(button.current!),
    onLongPress,
  });
  const label = [`查看${skill.name}`, skillCategoryLabel(skill)];
  if (cooldownLeft !== undefined && cooldownLeft > 0) label.push(`冷却剩 ${cooldownLeft} 轮`);
  if (marks !== undefined) label.push(`标记 ${marks}`);
  if (unavailableReason !== undefined) label.push(unavailableReason);

  return (
    <Button
      aria-label={label.join("，")}
      {...props}
      ref={button}
      type="button"
      {...press.props}
      onClick={(event) => {
        // 无障碍激活没有 pointerdown 来清掉上次长按。
        if (event.detail === 0) press.fired.current = false;
        press.props.onClick();
      }}
    >
      <MatchSkillCardFace skill={skill} cooldownLeft={cooldownLeft} marks={marks} />
    </Button>
  );
}
