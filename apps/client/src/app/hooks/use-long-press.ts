import { useCallback, useEffect, useRef, type MouseEvent, type PointerEvent } from "react";

const PRESS_MOVE_SLOP_PX = 10;
export const LONG_PRESS_MS = 500;

export interface PressTrace {
  pressedAt: number;
  armedAt: number;
  firedAt?: number;
  endedAt?: number;
  result?: "timer" | "release" | "tap" | "move" | "cancel";
}

interface Contact {
  target: Element;
  pointerId: number;
  x: number;
  y: number;
  hold?: { trace: PressTrace; fire: () => void };
}

/** 主指起按给即时反馈。长按、滑动和取消只吞本次手势的尾随点击。 */
export function useLongPress() {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const contact = useRef<Contact | null>(null);
  const consumed = useRef<Contact | null>(null);

  const release = useCallback(() => {
    const down = contact.current;
    if (down?.hold && !down.hold.trace.result) down.hold.trace.result = "cancel";
    down?.target.removeAttribute("data-pressing");
    contact.current = null;
    if (timer.current !== null) {
      clearTimeout(timer.current);
      timer.current = null;
    }
  }, []);
  useEffect(() => release, [release]);

  const move = (e: PointerEvent, inside = true) => {
    const down = contact.current;
    if (down === null || e.pointerId !== down.pointerId) return;
    if (!inside || Math.hypot(e.clientX - down.x, e.clientY - down.y) > PRESS_MOVE_SLOP_PX) {
      if (down.hold) {
        down.hold.trace.endedAt = e.nativeEvent.timeStamp;
        down.hold.trace.result = "move";
      }
      consumed.current = down;
      release();
    }
  };

  return {
    release,
    start(e: PointerEvent, onFire?: () => void, observe?: (trace: PressTrace) => void) {
      if (!e.isPrimary) return;
      release();
      consumed.current = null;
      const down: Contact = {
        target: e.currentTarget,
        pointerId: e.pointerId,
        x: e.clientX,
        y: e.clientY,
      };
      contact.current = down;
      down.target.setAttribute("data-pressing", "");
      if (onFire) {
        const trace: PressTrace = {
          pressedAt: e.nativeEvent.timeStamp,
          armedAt: performance.now(),
        };
        observe?.(trace);
        const fire = () => {
          trace.result = trace.endedAt === undefined ? "timer" : "release";
          trace.firedAt = performance.now();
          consumed.current = down;
          release();
          onFire();
        };
        down.hold = { trace, fire };
        timer.current = setTimeout(fire, LONG_PRESS_MS);
      }
    },
    move,
    end(e: PointerEvent, inside = true) {
      const down = contact.current;
      if (down === null || e.pointerId !== down.pointerId) {
        const fired = consumed.current;
        if (
          e.type === "pointerup" &&
          fired?.pointerId === e.pointerId &&
          fired.hold?.trace.result === "timer"
        )
          fired.hold.trace.endedAt = e.nativeEvent.timeStamp;
        return false;
      }
      if (down.hold) down.hold.trace.endedAt = e.nativeEvent.timeStamp;
      if (e.type === "pointerup" && e.currentTarget === down.target) {
        move(e, inside);
        if (contact.current === null) return false;
        // WebView 长帧后可能先派松手，再跑到期的定时器。两个入口只消费这一次按压。
        if (down.hold) {
          if (e.nativeEvent.timeStamp - down.hold.trace.pressedAt >= LONG_PRESS_MS) {
            down.hold.fire();
            return false;
          }
          down.hold.trace.result = "tap";
        }
      } else consumed.current = down;
      release();
      return consumed.current !== down;
    },
    consumeClick(e: MouseEvent) {
      const down = consumed.current;
      // 无障碍激活没有前置 pointerdown，也不属于之前的指针手势。
      if (down === null || e.detail === 0 || e.currentTarget !== down.target) return false;
      if ("pointerId" in e.nativeEvent && e.nativeEvent.pointerId !== down.pointerId) return false;
      consumed.current = null;
      return true;
    },
  };
}
