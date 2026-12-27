import { useCallback, useLayoutEffect, useRef, type PointerEvent } from "react";

const PRESS_MOVE_SLOP_PX = 10;
export const LONG_PRESS_MS = 500;

export interface PressTrace {
  pressedAt: number;
  armedAt: number;
  firedAt?: number;
  endedAt?: number;
  result?: "timer" | "release" | "tap" | "move" | "cancel";
}

/** 只在触点存续期间监听，松手、取消和卸载都由该触点解除监听。 */
export function onPressInterrupted(cancel: () => void) {
  window.addEventListener("blur", cancel);
  window.addEventListener("resize", cancel);
  window.addEventListener("dafung-safe-area", cancel);
  document.addEventListener("visibilitychange", cancel);
  return () => {
    window.removeEventListener("blur", cancel);
    window.removeEventListener("resize", cancel);
    window.removeEventListener("dafung-safe-area", cancel);
    document.removeEventListener("visibilitychange", cancel);
  };
}

interface Contact {
  detach: () => void;
  target: Element;
  pointerId: number;
  x: number;
  y: number;
  hold?: { trace: PressTrace; fire: () => void; timer: ReturnType<typeof setTimeout> };
}

/** 主指起按给即时反馈。仅在原触点有效抬手且未达长按时返回轻触。 */
export function useLongPress(scope?: string | number | boolean | null) {
  const contact = useRef<Contact | null>(null);
  const fired = useRef<{ pointerId: number; trace: PressTrace } | null>(null);

  const release = useCallback(() => {
    const down = contact.current;
    if (down === null) return;
    contact.current = null;
    down.detach();
    down.target.removeAttribute("data-pressing");
    if (down.hold) {
      clearTimeout(down.hold.timer);
      if (!down.hold.trace.result) down.hold.trace.result = "cancel";
    }
  }, []);
  useLayoutEffect(() => release, [release, scope]);

  const move = (e: PointerEvent, inside = true) => {
    const down = contact.current;
    if (down === null || e.pointerId !== down.pointerId) return;
    if (!inside || Math.hypot(e.clientX - down.x, e.clientY - down.y) > PRESS_MOVE_SLOP_PX) {
      if (down.hold) {
        down.hold.trace.endedAt = e.nativeEvent.timeStamp;
        down.hold.trace.result = "move";
      }
      release();
    }
  };

  return {
    start(e: PointerEvent, onFire?: () => void, observe?: (trace: PressTrace) => void) {
      if (!e.isPrimary) return;
      release();
      fired.current = null;
      const down: Contact = {
        detach: onPressInterrupted(release),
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
          if (trace.result === "timer") fired.current = { pointerId: down.pointerId, trace };
          release();
          onFire();
        };
        down.hold = { trace, fire, timer: setTimeout(fire, LONG_PRESS_MS) };
      }
    },
    move,
    end(e: PointerEvent, inside = true) {
      const down = contact.current;
      if (down === null || e.pointerId !== down.pointerId) {
        if (e.type === "pointerup" && fired.current?.pointerId === e.pointerId) {
          fired.current.trace.endedAt = e.nativeEvent.timeStamp;
          fired.current = null;
        }
        return false;
      }
      if (down.hold) down.hold.trace.endedAt = e.nativeEvent.timeStamp;
      const tap = e.type === "pointerup" && e.currentTarget === down.target;
      if (tap) {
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
      }
      release();
      return tap;
    },
  };
}
