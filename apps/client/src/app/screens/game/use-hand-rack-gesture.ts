import {
  useCallback,
  useLayoutEffect,
  useRef,
  type FocusEvent,
  type MouseEvent,
  type PointerEvent,
} from "react";
import { createStore, type StoreApi } from "zustand/vanilla";
import type { ChoiceOption } from "@dafung/core/engine/choices";
import { LONG_PRESS_MS } from "@app/hooks/use-long-press";

const DIRECTION_THRESHOLD = 5;
const FLIP_DISTANCE = 24;

interface PreviewCard {
  index: number;
  cardId: string;
  option?: ChoiceOption;
}

interface RackPreview {
  card: PreviewCard | null;
  charging: boolean;
}
const IDLE: RackPreview = { card: null, charging: false };
export type RackPreviewStore = StoreApi<RackPreview>;

/** 每架独立，抬牌、说明和操作订阅同一个指下牌位，草选仍由松手交付。 */
export function createRackPreview(): RackPreviewStore {
  return createStore<RackPreview>(() => IDLE);
}

interface RackContact {
  origin: HTMLElement;
  pointerId: number;
  pointerType: string;
  x: number;
  y: number;
  axis: "horizontal" | "vertical" | null;
  row: HeldRow | null;
}

interface HeldRow {
  index: number;
  band: ReturnType<typeof measureRow>;
  pressedAt: number;
  glow: number;
}

// 按下时一次固定本排的陈列起点和边界，横滑不再读取预览抬牌后的布局。
function measureRow(row: HTMLElement) {
  const first = row.firstElementChild as HTMLButtonElement;
  const bounds = Array.from(row.children, (card) => card.getBoundingClientRect());
  const band = row.getBoundingClientRect();
  return {
    first: Number(first.dataset.rackIndex),
    edges: bounds.map(({ left }) => left),
    right: bounds[bounds.length - 1].right,
    top: Math.min(band.top, ...bounds.map(({ top }) => top)),
    bottom: Math.max(band.bottom, ...bounds.map(({ bottom }) => bottom)),
  };
}

/** 右栏暂时切到查图、弹窗或应答时，原来的按钮仍可能挂载。 */
export function cardBlocked(origin: HTMLElement) {
  return origin.closest("[hidden], [inert], :disabled") !== null;
}

function stopGlow(contact: RackContact) {
  if (contact.row !== null) window.clearTimeout(contact.row.glow);
}

/** 暂存指下的陈列项。撤销预览时无需回写原草选。 */
export function useHandRackGesture(
  layoutKey: string,
  preview: RackPreviewStore,
  cards: readonly PreviewCard[],
  activate: (index: number, kind: "tap" | "slide" | "inspect") => void,
  flip: (direction: -1 | 1) => void,
) {
  const active = useRef<RackContact | null>(null);
  const cancel = useCallback(() => {
    const contact = active.current;
    if (contact === null) return;
    active.current = null;
    stopGlow(contact);
    preview.setState(IDLE, true);
  }, [preview]);

  useLayoutEffect(() => {
    window.addEventListener("blur", cancel);
    window.addEventListener("resize", cancel);
    document.addEventListener("visibilitychange", cancel);
    return () => {
      window.removeEventListener("blur", cancel);
      window.removeEventListener("resize", cancel);
      document.removeEventListener("visibilitychange", cancel);
      cancel();
    };
  }, [layoutKey, cancel]);

  const start = (event: PointerEvent<HTMLElement>, origin: HTMLElement) => {
    if (!event.isPrimary || event.button !== 0 || cardBlocked(origin)) return null;
    cancel();
    origin.setPointerCapture(event.pointerId);
    const contact: RackContact = {
      origin,
      pointerId: event.pointerId,
      pointerType: event.pointerType,
      x: event.clientX,
      y: event.clientY,
      axis: null,
      row: null,
    };
    active.current = contact;
    return contact;
  };

  const press = (event: PointerEvent<HTMLDivElement>) => {
    // 安卓可能把空白的按下派发到近旁按钮。按抬牌前的原触点找顶层牌，捕获也归它。
    const rack = event.currentTarget;
    const hit = rack.ownerDocument.elementFromPoint(event.clientX, event.clientY);
    if (hit !== null && !rack.contains(hit)) return;
    const card = hit && hit.closest<HTMLButtonElement>("button[data-rack-index]");
    if (card === null) {
      if (rack.hasAttribute("data-grouped")) start(event, rack);
      return;
    }
    const contact = start(event, card);
    if (contact === null) return;
    const index = Number(card.dataset.rackIndex);
    contact.row = {
      index,
      band: measureRow(card.parentElement!),
      pressedAt: event.nativeEvent.timeStamp,
      glow: window.setTimeout(() => preview.setState({ charging: true }), 300),
    };
    preview.setState({ card: cards[index], charging: false });
  };

  const move = (event: PointerEvent) => {
    const contact = active.current;
    if (contact === null || contact.pointerId !== event.pointerId) return;
    if (cardBlocked(contact.origin)) return cancel();
    const { clientX: x, clientY: y } = event;
    if (contact.axis === null) {
      const dx = Math.abs(x - contact.x);
      const dy = Math.abs(y - contact.y);
      if (Math.max(dx, dy) < DIRECTION_THRESHOLD) return;
      stopGlow(contact);
      contact.axis = dy > dx ? "vertical" : "horizontal";
      if (contact.axis === "vertical") preview.setState(IDLE, true);
      else if (preview.getState().charging) preview.setState({ charging: false });
    }
    if (contact.axis === "vertical" || contact.row === null) return;
    const { first, edges, right, top, bottom } = contact.row.band;
    if (x < edges[0] || x > right || y < top || y > bottom) return cancel();
    let index = first;
    for (let i = 1; i < edges.length && edges[i] <= x; i++) index++;
    if (index !== contact.row.index) {
      contact.row.index = index;
      preview.setState({ card: cards[index] });
    }
  };

  const release = (event: PointerEvent) => {
    move(event);
    const contact = active.current;
    if (contact === null || contact.pointerId !== event.pointerId) return;
    cancel();
    if (contact.axis === "vertical") {
      const distance = event.clientY - contact.y;
      if (Math.abs(distance) >= FLIP_DISTANCE) flip(distance < 0 ? 1 : -1);
      return;
    }
    if (contact.row === null) return;
    const { index, pressedAt } = contact.row;
    if (contact.axis === "horizontal") return activate(index, "slide");
    // WebView 可能延迟派发松手。按住期间只亮微光，松手时用同一触点的原始时间戳判定。
    const duration = event.nativeEvent.timeStamp - pressedAt;
    activate(index, duration >= LONG_PRESS_MS ? "inspect" : "tap");
  };

  const interrupt = (event: PointerEvent) => {
    if (event.pointerId === active.current?.pointerId) cancel();
  };

  return {
    events: {
      onPointerDown: press,
      onPointerMove: move,
      onPointerUp: release,
      onPointerCancel: interrupt,
      onLostPointerCapture: interrupt,
      onMouseDownCapture: (event: MouseEvent<HTMLDivElement>) => {
        // WebView 在松手后补发兼容按下。下个触点已接管时，旧牌或架内留白不能再夺焦。
        if (active.current?.pointerType === "touch") event.preventDefault();
      },
      onBlur: (event: FocusEvent) => {
        if (active.current?.origin === event.target) cancel();
      },
    },
  };
}
