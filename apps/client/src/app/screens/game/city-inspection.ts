import { useCallback, useLayoutEffect, useRef, type RefObject } from "react";
import type { SeatBoard } from "@dafung/core/protocol/seat-queries";
import type { GameController } from "@app/controllers/controller";
import { pendingCities } from "@app/fx/city-strike";
import { useFxStore } from "@app/fx/fxStore";
import type { GameSnapshot } from "@app/store/gameStore";
import type { useCapitalPick } from "./useCapitalPick";

/** 查城前记住原视图，连查多城也只在退出时交还滚动位置和焦点。 */
export function useCityInspection(
  controller: GameController,
  phase: GameSnapshot["phase"],
  tokenBoard: SeatBoard,
  {
    selectableTiles,
    onTileClick,
  }: Pick<ReturnType<typeof useCapitalPick>, "selectableTiles" | "onTileClick">,
  panelContent: RefObject<HTMLDivElement | null>,
  {
    quickTileIndex,
    peeking,
    broadcastVisible,
    rememberBroadcastScroll,
  }: {
    quickTileIndex: number | null;
    peeking: boolean;
    broadcastVisible: boolean;
    rememberBroadcastScroll: () => void;
  },
) {
  const quickTitle = useRef<HTMLHeadingElement>(null);
  const quickOrigin = useRef<HTMLElement | SVGElement | null>(null);
  const resourceScroll = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (quickTileIndex === null && resourceScroll.current === null && quickOrigin.current === null)
      return;
    const viewport = panelContent.current;
    if (viewport === null) throw new Error("城池快查缺少右栏正文");
    if (quickTileIndex !== null) {
      viewport.scrollTop = 0;
      quickTitle.current!.focus({ preventScroll: true });
      return;
    }
    if (resourceScroll.current !== null) {
      if (!viewport.hasAttribute("data-broadcast-scroll"))
        viewport.scrollTop = resourceScroll.current;
      resourceScroll.current = null;
    }
    const origin = quickOrigin.current;
    quickOrigin.current = null;
    if (origin?.isConnected && !origin.closest("[hidden], [inert], :disabled"))
      origin.focus({ preventScroll: true });
  }, [quickTileIndex, panelContent]);
  const inspectTile = useCallback(
    (tileIndex: number) => {
      // 快查只交还此次查看的城格。停留或从其他面板返回时不打断后续行军。
      if (phase === "Playing") {
        tokenBoard.seats.forEach((player, seat) => {
          if (player.position === tileIndex) controller.alignMarch(seat);
        });
        const payments = useFxStore
          .getState()
          .strike.pending.filter((entry) =>
            pendingCities(entry).some(({ strike }) => strike.tileIndex === tileIndex),
          );
        if (payments.length) controller.alignStrikes({ payments });
      }
      // 连查多城只保存第一次的来源。暂收抉择由弹窗栈还焦，直接改选都城则留在新选择。
      if (selectableTiles?.has(tileIndex)) quickOrigin.current = null;
      else if (quickTileIndex === null && !peeking) {
        const source = document.activeElement;
        if (source instanceof HTMLElement || source instanceof SVGElement)
          quickOrigin.current = source;
      }
      if (quickTileIndex === null && (peeking || phase === "Playing")) {
        if (broadcastVisible) rememberBroadcastScroll();
        else {
          const viewport = panelContent.current;
          if (viewport === null) throw new Error("城池快查缺少右栏正文");
          resourceScroll.current = viewport.scrollTop;
        }
      }
      onTileClick(tileIndex);
    },
    [
      peeking,
      phase,
      controller,
      tokenBoard.seats,
      selectableTiles,
      quickTileIndex,
      panelContent,
      broadcastVisible,
      rememberBroadcastScroll,
      onTileClick,
    ],
  );

  return { quickTitle, inspectTile };
}
