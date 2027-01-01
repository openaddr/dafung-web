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
import { LONG_PRESS_MS, onPressInterrupted } from "@app/hooks/use-long-press";

const DIRECTION_THRESHOLD = 5;

interface PreviewCard {
  index: number;
  cardId: string;
  option?: ChoiceOption;
}

interface RackPreview {
  card: PreviewCard | null;
  charging: boolean;
}
const IDLE = { card: null, charging: false };
export type RackPreviewStore = StoreApi<RackPreview>;

/** 每架独立，抬牌、说明和操作订阅同一个指下牌位，草选仍由松手交付。 */
export function createRackPreview(): RackPreviewStore {
  return createStore<RackPreview>(() => IDLE);
}

interface RackContact {
  detach: () => void;
  origin: HTMLElement;
  pointerId: number;
  pointerType: string;
  x: number;
  y: number;
  sliding: boolean;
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

/** 暂存指下的陈列项。撤销预览时无需回写原草选。 */
export function useHandRackGesture(
  layoutKey: string,
  preview: RackPreviewStore,
  cards: readonly PreviewCard[],
  activate: (index: number, kind: "tap" | "slide" | "inspect") => void,
) {
  const active = useRef<RackContact | null>(null);
  const cancel = useCallback(() => {
    const contact = active.current;
    if (contact === null) return;
    active.current = null;
    contact.detach();
    window.clearTimeout(contact.glow);
    preview.setState(IDLE);
  }, [preview]);

  useLayoutEffect(() => cancel, [layoutKey, cancel]);

  const press = (event: PointerEvent<HTMLDivElement>) => {
    // 安卓可能把空白的按下派发到近旁按钮。按抬牌前的原触点找顶层牌，捕获也归它。
    const rack = event.currentTarget;
    const hit = rack.ownerDocument.elementFromPoint(event.clientX, event.clientY);
    if (hit !== null && !rack.contains(hit)) return;
    const card = hit && hit.closest<HTMLButtonElement>("button[data-rack-index]");
    if (card === null || !event.isPrimary || event.button !== 0 || cardBlocked(card)) return;
    cancel();
    card.setPointerCapture(event.pointerId);
    const index = Number(card.dataset.rackIndex);
    active.current = {
      detach: onPressInterrupted(cancel),
      origin: card,
      pointerId: event.pointerId,
      pointerType: event.pointerType,
      x: event.clientX,
      y: event.clientY,
      sliding: false,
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
    if (!contact.sliding) {
      const dx = Math.abs(x - contact.x);
      const dy = Math.abs(y - contact.y);
      if (Math.max(dx, dy) < DIRECTION_THRESHOLD) return;
      // 竖滑交给原生滚动，松手不会选牌或打开详情。
      if (dy > dx) return cancel();
      window.clearTimeout(contact.glow);
      contact.sliding = true;
      if (preview.getState().charging) preview.setState({ charging: false });
    }
    const { first, edges, right, top, bottom } = contact.band;
    if (x < edges[0] || x > right || y < top || y > bottom) return cancel();
    let index = first;
    for (let i = 1; i < edges.length && edges[i] <= x; i++) index++;
    if (index !== contact.index) {
      contact.index = index;
      preview.setState({ card: cards[index] });
    }
  };

  const release = (event: PointerEvent) => {
    move(event);
    const contact = active.current;
    if (contact === null || contact.pointerId !== event.pointerId) return;
    cancel();
    const { index, pressedAt } = contact;
    if (contact.sliding) return activate(index, "slide");
    // WebView 可能延迟派发松手。按住期间只亮微光，松手时用同一触点的原始时间戳判定。
    const duration = event.nativeEvent.timeStamp - pressedAt;
    activate(index, duration >= LONG_PRESS_MS ? "inspect" : "tap");
  };

  const interrupt = (event: PointerEvent) => {
    if (event.pointerId === active.current?.pointerId) cancel();
  };

  return {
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
  };
}
