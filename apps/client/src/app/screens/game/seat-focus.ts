import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { syncMarchPosition } from "@app/fx/useMarch";
import { hasOpenGameDialog } from "@app/hooks/dialog-stack";
import type { SeatView } from "@app/store/gameStore";
import type { useGameDialogPeek } from "./dialog-peek";
import type { useMatchSeats } from "./match-seats";
import type { useReactionResponse } from "./reaction-response";
import type { useResourcePages } from "./resource-pages";
import type { SeatRoles } from "./seat-roles";
import { seatTargetViews } from "./seat-targets";
import type { SeatRailHandle } from "./SeatRail";
import type { useCapitalPick } from "./useCapitalPick";

/** 只在实际交棒时引导一次。查阅期间经过的席位不在返回后补滚，临时无旗也不重置。 */
function useSeatGuide(seat: number | null, reading: boolean, connDown: boolean) {
  const rail = useRef<SeatRailHandle>(null);
  const previous = useRef<number | null>(null);
  const disconnected = useRef(false);
  useLayoutEffect(() => {
    // 归座摘要和撤下连接遮罩可以同拍提交。期间的交棒只更新国号，保持原阅读位置。
    const restoring = connDown || disconnected.current;
    disconnected.current = connDown;
    if (seat === null || previous.current === seat) return;
    previous.current = seat;
    if (!restoring && !reading && !hasOpenGameDialog()) rail.current!.reveal(seat);
  }, [seat, reading, connDown]);
  return rail;
}

/** 手动定位只改变查找的棋子。草选、应答和查阅各自保留原对象，决策签始终读公开席位。 */
export function useSeatFocus(
  view: SeatView,
  { players, tokenBoard, seatBoard }: ReturnType<typeof useMatchSeats>,
  { visibleTurn, turnSeat, actingSeat, actor }: SeatRoles,
  {
    capital: { opening, quickLook },
    dialogPeek: { peeking, minimized, readingSuspended, dialogsSuspended },
    response,
    pages,
    gameDialogOpen,
    connDown,
    showDecision,
    dragging,
    pickTarget,
  }: {
    capital: ReturnType<typeof useCapitalPick>;
    dialogPeek: ReturnType<typeof useGameDialogPeek>;
    response: ReturnType<typeof useReactionResponse>;
    pages: ReturnType<typeof useResourcePages>;
    gameDialogOpen: boolean;
    connDown: boolean;
    showDecision: boolean;
    dragging: boolean;
    pickTarget: (id: number) => void;
  },
) {
  const [locatedSeat, setLocatedSeat] = useState<number>();
  if (locatedSeat !== undefined && players[locatedSeat].isBankrupt) setLocatedSeat(undefined);
  const locateSeat = useCallback(
    (seat: number) => {
      syncMarchPosition(players[seat].id);
      setLocatedSeat((current) => (current === seat ? undefined : seat));
    },
    [players],
  );
  const targets = response.waitForReaction ? null : pages.draftTargets;
  const seatTargeting = targets?.domain === "seat";
  const visibleLocatedSeat = !seatTargeting || peeking ? locatedSeat : undefined;
  // 回合印随实际回合。只有选都、同时选技等无回合的步骤才以决策席为主印。
  const guidedSeat = turnSeat ?? actingSeat;
  const headingSeat = visibleLocatedSeat ?? (guidedSeat === null ? view.seat : guidedSeat);
  const headingDecision =
    !response.waitForReaction &&
    response.entry === null &&
    (showDecision || visibleLocatedSeat !== undefined || actingSeat !== turnSeat)
      ? actor
      : null;

  // 在途演出可能仍指向上一席。只在可见的回合与当前实际回合对齐后引导。
  const currentTurn =
    visibleTurn === view.snapshot.turnNumber && turnSeat === view.snapshot.activeIndex;
  const rail = useSeatGuide(
    opening !== null ? opening.activeSeat : currentTurn ? turnSeat : null,
    gameDialogOpen ||
      quickLook !== null ||
      minimized ||
      dialogsSuspended ||
      showDecision ||
      dragging ||
      view.snapshot.pendingReaction !== null ||
      pages.action?.primaryAction != null,
    connDown,
  );
  // 快查还焦后按提交后的弹窗栈决定是否进入应答，查阅弹窗保留题头入口。
  useLayoutEffect(() => {
    if (response.autoOpen && !readingSuspended && !gameDialogOpen && !hasOpenGameDialog())
      response.openReaction();
  });
  useLayoutEffect(pages.restoreScroll, [pages.restoreScroll]);

  return {
    rail,
    locatedSeat,
    visibleLocatedSeat,
    locateSeat,
    locatePawn:
      !response.waitForReaction && targets === null && view.snapshot.phase === "Playing"
        ? locateSeat
        : undefined,
    cancelLocation: () => setLocatedSeat(undefined),
    headingSeat,
    headingPlayer: tokenBoard.seats[headingSeat],
    headingDecision,
    targets,
    seatTargeting,
    ...seatTargetViews(peeking ? null : targets, view, seatBoard.seats, pickTarget),
  };
}
