import { useCallback, useLayoutEffect, useRef, type MouseEvent, type PointerEvent } from "react";
import { LONG_PRESS_MS, onPressInterrupted, useLongPress } from "./use-long-press";

/** 沿用按钮或城格的 click 激活，长按只查阅。 */
export function useTapOrLongPress<T extends Element = HTMLElement>({
  scope,
  onTap,
  onLongPress,
}: {
  scope?: string | boolean;
  onTap?: (trigger: T) => void;
  onLongPress?: (trigger: T) => void;
}) {
  const press = useLongPress(scope);
  const tap = useRef<{
    target: T;
    pointerId: number;
    detach: () => void;
    timer: ReturnType<typeof setTimeout>;
  } | null>(null);
  const cancelTap = useCallback(() => {
    const pending = tap.current;
    if (pending === null) return;
    tap.current = null;
    pending.detach();
    clearTimeout(pending.timer);
  }, []);
  useLayoutEffect(() => cancelTap, [cancelTap, scope]);
  return {
    "data-tap-target": "",
    onPointerDown: (e: PointerEvent<T>) => {
      if (!e.isPrimary) return;
      cancelTap();
      const target = e.currentTarget;
      press.start(e, onLongPress && (() => onLongPress(target)));
    },
    onPointerMove: press.move,
    onPointerUp(e: PointerEvent<T>) {
      if (!press.end(e)) return;
      // 松手到 click 之间仍可中断。若 WebView 没有补发点击，也要及时解除监听。
      tap.current = {
        target: e.currentTarget,
        pointerId: e.pointerId,
        detach: onPressInterrupted(cancelTap),
        timer: setTimeout(cancelTap, LONG_PRESS_MS),
      };
    },
    onLostPointerCapture: press.end,
    onPointerCancel: press.end,
    onPointerLeave: press.end,
    onContextMenu: (e: MouseEvent<T>) => e.preventDefault(),
    onClick: (e: MouseEvent<T>) => {
      // 读屏可直接激活。触摸或兼容点击只认一次有效抬手，旧触点的尾击不借用下一次按下。
      if (e.detail !== 0) {
        const pending = tap.current;
        if (pending === null || pending.target !== e.currentTarget) return;
        if ("pointerId" in e.nativeEvent && e.nativeEvent.pointerId !== pending.pointerId) return;
      }
      cancelTap();
      onTap?.(e.currentTarget);
    },
  };
}
