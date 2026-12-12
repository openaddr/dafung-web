// 轻点执行 onTap。长按触发后吞掉抬手补发的 click，避免同一次手势触发两次操作。
import { useRef } from "react";
import type { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from "react";
import { useLongPress } from "./use-long-press";

interface TapOrLongPressOptions {
  /** 轻点(click 且长按未触发)回调。 */
  onTap?: () => void;
  /** 长按满窗回调(参=起按时的触发元素,长按是延迟回调,事后再读事件对象不可靠);
   *  pointerdown 时为 null/undefined = 本次起按不武装长按。 */
  onLongPress?: ((trigger: HTMLElement) => void) | null;
  /** 长按判定窗 ms(缺省走 useLongPress 单源默认 500)。 */
  ms?: number;
}

export function useTapOrLongPress(opts: TapOrLongPressOptions) {
  const press = useLongPress();
  // 回调每渲染新引用,读 ref 不进依赖:handlers 只建一次语义,事件时点读最新配置。
  const latest = useRef(opts);
  latest.current = opts;

  return {
    /** 长按已触发 ref(消费方自定义 click 时读后即清;props.onClick 已内置吞抑制)。 */
    fired: press.fired,
    /** 取消尚未触发的长按。 */
    cancel: press.cancel,
    /** onPointer 族 + contextMenu + onClick 整套装法(spread 用)。 */
    props: {
      onPointerDown: (e: ReactPointerEvent<HTMLElement>) => {
        press.cancel();
        const fire = latest.current.onLongPress;
        if (fire) {
          const el = e.currentTarget;
          press.start(e, () => fire(el), latest.current.ms);
        }
      },
      onPointerMove: (e: ReactPointerEvent<HTMLElement>) => press.move(e),
      onPointerUp: () => press.cancel(),
      onPointerCancel: () => press.cancel(),
      onPointerLeave: () => press.cancel(),
      onContextMenu: (e: ReactMouseEvent<HTMLElement>) => {
        e.preventDefault(); // 长按不出系统菜单
      },
      onClick: () => {
        if (press.fired.current) {
          press.fired.current = false; // 长按已触发,吞掉随后的补发 click
          return;
        }
        latest.current.onTap?.();
      },
    },
  };
}
