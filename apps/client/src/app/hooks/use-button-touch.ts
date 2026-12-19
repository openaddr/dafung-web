import { useLayoutEffect, type MouseEvent, type PointerEvent, type TouchEvent } from "react";
import { useLongPress, type PressTrace } from "./use-long-press";

function blocked(button: HTMLElement) {
  return button.closest("[inert], [hidden], :disabled, [aria-disabled=true]") !== null;
}

// 安卓隐式捕获后事件目标仍是起按点。滑到边界外或新弹层盖住控件时要按实际落点撤回。
function inside({ currentTarget, clientX, clientY }: PointerEvent<HTMLElement>) {
  return (
    !blocked(currentTarget) && currentTarget.contains(document.elementFromPoint(clientX, clientY))
  );
}

/** 安卓 WebView 在长帧后可能只派发 down/up。触屏松手时激活原生按钮，仍由 Base UI 处理 click。
 * 同一组按钮可共用。复用原节点时传入决策点或可操作状态，换窗即撤销按压。 */
export function useButtonTouch(
  scope?: string | number | boolean | null,
  hold?: { inspect(target: HTMLElement): void; observe?(trace: PressTrace): void },
) {
  const press = useLongPress();
  const { release } = press;
  useLayoutEffect(() => {
    window.addEventListener("blur", release);
    window.addEventListener("resize", release);
    document.addEventListener("visibilitychange", release);
    return () => {
      window.removeEventListener("blur", release);
      window.removeEventListener("resize", release);
      document.removeEventListener("visibilitychange", release);
      release();
    };
  }, [release, scope]);
  return {
    "data-tap-target": "",
    onPointerDown(event: PointerEvent<HTMLElement>) {
      if (
        (event.pointerType === "touch" || event.pointerType === "pen") &&
        event.button === 0 &&
        !blocked(event.currentTarget)
      ) {
        const target = event.currentTarget;
        press.start(event, hold && (() => hold.inspect(target)), hold?.observe);
      }
    },
    onPointerMove(event: PointerEvent<HTMLElement>) {
      press.move(event, inside(event));
    },
    onPointerCancel: press.end,
    onPointerLeave: press.end,
    onLostPointerCapture: press.end,
    onPointerUp(event: PointerEvent<HTMLElement>) {
      if (press.end(event, inside(event))) event.currentTarget.click();
    },
    onTouchEnd: (event: TouchEvent) => event.preventDefault(),
    onClickCapture(event: MouseEvent<HTMLElement>) {
      // 原生 click()、读屏和键盘激活都没有点击计数。阻止 WebView 的触摸或兼容鼠标尾击。
      if (event.detail === 0 && !blocked(event.currentTarget)) return;
      event.preventDefault();
      event.stopPropagation();
    },
    onContextMenu: (event: MouseEvent) => event.preventDefault(),
  };
}
