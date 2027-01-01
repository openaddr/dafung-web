import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type FocusEvent,
  type RefObject,
} from "react";
import { hasOpenGameDialog } from "@app/hooks/dialog-stack";
import type { HandRackHandle, HandReactionWindow, RackInspection } from "./HandRack";
import { createRackPreview } from "./use-hand-rack-gesture";

/** 暂收时记录滚动位置和牌位。断线或切后台回来，只向同一响应窗还焦。 */
export function useReactionRack({
  panelContent,
  responseKey,
  responding,
  connDown,
  activeHand,
}: {
  panelContent: RefObject<HTMLDivElement | null>;
  activeHand: HandReactionWindow | null;
  responseKey: string | null;
  responding: boolean;
  connDown: boolean;
}) {
  const responseRack = useRef<HandRackHandle>(null);
  const [responsePreview] = useState(createRackPreview);
  const rackViewport = useRef<HTMLDivElement>(null);
  const savedResponse = useRef<{
    key: string;
    scrollTop: number;
    rackTop: number;
    handIndex: string | undefined;
  } | null>(null);
  const [responseInspection, setResponseInspection] = useState<RackInspection | null>(null);
  const saveResponse = useCallback(
    (key: string) => {
      const viewport = panelContent.current;
      const rack = rackViewport.current;
      if (viewport === null || rack === null) throw new Error("暂收响应窗缺少右栏牌架");
      // 激活减号时焦点已经离开牌架，沿用同一响应窗最后聚焦的牌位。
      savedResponse.current = {
        key,
        scrollTop: viewport.scrollTop,
        rackTop: rack.scrollTop,
        handIndex: savedResponse.current?.key === key ? savedResponse.current.handIndex : undefined,
      };
      setResponseInspection(null);
    },
    [panelContent],
  );
  const onResponseFocus = ({ target }: FocusEvent<HTMLFieldSetElement>) => {
    if (responseKey === null || !(target instanceof HTMLButtonElement)) return;
    const { handIndex } = target.dataset;
    if (handIndex !== undefined)
      savedResponse.current = { key: responseKey, handIndex, scrollTop: 0, rackTop: 0 };
  };
  useLayoutEffect(() => {
    // 暂收后只接续同一窗、同一决策点和原手牌。连续开窗时从新公告读起。
    setResponseInspection(null);
    if (savedResponse.current?.key !== responseKey) savedResponse.current = null;
    if (!responding) return;
    const viewport = panelContent.current;
    if (viewport === null) throw new Error("响应窗缺少右栏正文");
    const saved = savedResponse.current;
    savedResponse.current = null;
    const rack = rackViewport.current!;
    viewport.scrollTop = saved === null ? 0 : saved.scrollTop;
    if (saved === null) return;
    rack.scrollTop = saved.rackTop;
    if (saved.handIndex !== undefined) {
      if (responseRack.current === null) throw new Error("响应窗缺少手牌架");
      responseRack.current.focusCard(Number(saved.handIndex));
    }
  }, [responding, responseKey, panelContent]);
  const interruptedResponse = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (connDown || document.visibilityState === "hidden") {
      if (responding && interruptedResponse.current === null)
        interruptedResponse.current = responseKey;
      return;
    }
    const interrupted = interruptedResponse.current;
    interruptedResponse.current = null;
    // 断线会禁用牌架，WebView 可能已在遮罩挂载前移除焦点。仅续接同窗仍能操作的牌位。
    if (
      interrupted === null ||
      interrupted !== responseKey ||
      activeHand === null ||
      responseInspection !== null ||
      hasOpenGameDialog() ||
      document.activeElement?.closest(".reaction-action-bar")
    )
      return;
    const saved = savedResponse.current?.handIndex;
    const card =
      activeHand.playable.find(({ handIndex }) => String(handIndex) === saved) ??
      activeHand.selection;
    if (card) responseRack.current!.focusCard(card.handIndex);
  }, [connDown, activeHand, responding, responseKey, responseInspection]);
  return {
    responseInspection,
    setResponseInspection,
    saveResponse,
    onResponseFocus,
    rackViewport,
    responseRack: {
      ref: responseRack,
      preview: responsePreview,
      scope: responseKey,
      detailKey: responseInspection?.key ?? null,
      onInspect: setResponseInspection,
    },
  };
}
