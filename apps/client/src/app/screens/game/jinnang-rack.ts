import { useLayoutEffect, useRef, useState } from "react";
import type { GameController } from "@app/controllers/controller";
import type { SeatView } from "@app/store/gameStore";
import type { HandRackHandle } from "./HandRack";
import type { useJinnangPlay } from "./jinnang-play";
import { createRackPreview } from "./use-hand-rack-gesture";

/** 取消目标时记录提交所用的决策点与整手牌，回到原牌位。 */
export function useJinnangRack(
  controller: GameController,
  { snapshot, seat: selfSeat, decisionPoint }: SeatView,
  hand: readonly string[],
  jinnang: ReturnType<typeof useJinnangPlay>,
  active: boolean,
) {
  const handRack = useRef<HandRackHandle>(null);
  const [handPreview] = useState(createRackPreview);
  const [pendingFocus, setPendingFocus] = useState<{
    turn: number;
    point: string;
    hand: readonly string[];
    handIndex: number;
  } | null>(null);
  const cancelJinnang = () => {
    if (!jinnang?.action.canCancel) return;
    const { onCancel, targetCard } = jinnang.action;
    const result = onCancel();
    if (targetCard === undefined || result?.status !== "submitted") return;
    if (decisionPoint === null) throw new Error("取消锦囊目标段缺少决策点");
    setPendingFocus({
      turn: snapshot.turnNumber,
      point: decisionPoint,
      hand,
      handIndex: targetCard.handIndex,
    });
  };
  const myTurn = snapshot.phase === "Playing" && snapshot.activeIndex === selfSeat;
  const receipt = pendingFocus && controller.decisionReceiptAt(pendingFocus.point);
  const canSelect = active && jinnang?.hand.canSelect === true;
  useLayoutEffect(() => {
    if (!canSelect) return;
    return handPreview.subscribe(({ card }, previous) => {
      if (card !== null && previous.card === null) controller.beginCardSelection();
    });
  }, [canSelect, controller, handPreview]);
  useLayoutEffect(() => {
    if (pendingFocus === null) return;
    const { turn, point, hand: originalHand, handIndex } = pendingFocus;
    if (
      turn !== snapshot.turnNumber ||
      !myTurn ||
      hand.length !== originalHand.length ||
      hand.some((card, index) => card !== originalHand[index]) ||
      receipt === null
    ) {
      setPendingFocus(null);
      return;
    }
    // 受理回执与权威局面可分拍到达，等回到同一手牌架后再恢复焦点。
    if (receipt !== "accepted" || decisionPoint === point || !canSelect) return;
    const rack = handRack.current;
    if (rack === null) throw new Error("锦囊目标段取消后缺少手牌架");
    rack.focusCard(handIndex);
    setPendingFocus(null);
  }, [receipt, decisionPoint, hand, pendingFocus, myTurn, snapshot.turnNumber, canSelect]);
  // 出牌阶段以外也能查本轮机会。只看本席公开的用计记录，同名原牌不计入。
  const stratagem = snapshot.phase === "Playing" ? snapshot.trend?.stratagem : undefined;
  return {
    cancelJinnang,
    rack: {
      ref: handRack,
      preview: handPreview,
      stratagemId: stratagem?.cardId,
      stratagemUsed: stratagem?.usedSeats.includes(selfSeat),
      scope: JSON.stringify([snapshot.gameId, selfSeat, decisionPoint]),
    },
  };
}
