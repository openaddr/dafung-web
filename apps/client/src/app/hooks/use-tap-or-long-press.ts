import type { MouseEvent, PointerEvent } from "react";
import { useLongPress } from "./use-long-press";

/** 沿用按钮或城格的 click 激活，长按只查阅。 */
export function useTapOrLongPress<T extends Element = HTMLElement>({
  onTap,
  onLongPress,
}: {
  onTap?: (trigger: T) => void;
  onLongPress?: (trigger: T) => void;
}) {
  const press = useLongPress();
  return {
    "data-tap-target": "",
    onPointerDown: (e: PointerEvent<T>) => {
      const target = e.currentTarget;
      press.start(e, onLongPress && (() => onLongPress(target)));
    },
    onPointerMove: press.move,
    onPointerUp: press.end,
    onPointerCancel: press.end,
    onPointerLeave: press.end,
    onContextMenu: (e: MouseEvent<T>) => e.preventDefault(),
    onClick: (e: MouseEvent<T>) => {
      if (!press.consumeClick(e)) onTap?.(e.currentTarget);
    },
  };
}
