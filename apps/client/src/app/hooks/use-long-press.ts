import { useEffect, useRef, type MouseEvent, type PointerEvent } from "react";

const PRESS_MOVE_SLOP_PX = 10;

interface Contact {
  target: Element;
  pointerId: number;
  x: number;
  y: number;
}

/** 主指起按给即时反馈。长按、滑动和取消只吞本次手势的尾随点击。 */
export function useLongPress() {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const contact = useRef<Contact | null>(null);
  const consumed = useRef<Contact | null>(null);

  const release = () => {
    contact.current?.target.removeAttribute("data-pressing");
    contact.current = null;
    if (timer.current !== null) {
      clearTimeout(timer.current);
      timer.current = null;
    }
  };
  useEffect(() => release, []);

  const move = (e: PointerEvent) => {
    const down = contact.current;
    if (down === null || e.pointerId !== down.pointerId) return;
    if (Math.hypot(e.clientX - down.x, e.clientY - down.y) > PRESS_MOVE_SLOP_PX) {
      consumed.current = down;
      release();
    }
  };

  return {
    armed: () => timer.current !== null,
    start(e: PointerEvent, onFire?: () => void, ms = 500) {
      if (!e.isPrimary) return;
      release();
      consumed.current = null;
      const down = { target: e.currentTarget, pointerId: e.pointerId, x: e.clientX, y: e.clientY };
      contact.current = down;
      down.target.setAttribute("data-pressing", "");
      if (onFire) {
        timer.current = setTimeout(() => {
          consumed.current = down;
          release();
          onFire();
        }, ms);
      }
    },
    move,
    end(e: PointerEvent) {
      if (e.pointerId !== contact.current?.pointerId) return;
      if (e.type === "pointerup") move(e);
      else consumed.current = contact.current;
      release();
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
