import { useCallback, useRef, useState } from "react";
import type { SeatInteractionView } from "@dafung/core/protocol/seat-interaction";
import type { GameController } from "@app/controllers/controller";
import type { GameSnapshot } from "@app/store/gameStore";
import type { HandRackHandle, HandRackPosition } from "./HandRack";
import type { useJinnangPlay } from "./jinnang-play";
import { createRackPreview } from "./use-hand-rack-gesture";

/** 普通牌架按局和席位记忆牌位。取消目标时记录提交所用的决策点与整手牌。 */
export function useJinnangRack(
  controller: GameController,
  { snapshot, seat: selfSeat, decisionPoint }: SeatInteractionView<GameSnapshot>,
  hand: readonly string[],
  jinnang: ReturnType<typeof useJinnangPlay>,
) {
  const handRack = useRef<HandRackHandle>(null);
  const [handPreview] = useState(createRackPreview);
  const handPosition = useRef<HandRackPosition | null>(null);
  const [jinnangCancelReturn, setJinnangCancelReturn] = useState<{
    gameId: string;
    seat: number;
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
    setJinnangCancelReturn({
      gameId: snapshot.gameId,
      seat: selfSeat,
      turn: snapshot.turnNumber,
      point: decisionPoint,
      hand,
      handIndex: targetCard.handIndex,
    });
  };
  const myTurnUp = snapshot.phase === "Playing" && snapshot.activeIndex === selfSeat;
  const cancelReceipt =
    jinnangCancelReturn === null ? null : controller.decisionReceiptAt(jinnangCancelReturn.point);
  const restoreHandFocus = useCallback(
    (canRestoreHandFocus: boolean) => {
      if (jinnangCancelReturn === null) return;
      const { gameId, seat, turn, point, hand: originalHand, handIndex } = jinnangCancelReturn;
      if (
        gameId !== snapshot.gameId ||
        seat !== selfSeat ||
        turn !== snapshot.turnNumber ||
        !myTurnUp ||
        hand.length !== originalHand.length ||
        hand.some((card, index) => card !== originalHand[index]) ||
        cancelReceipt === null
      ) {
        setJinnangCancelReturn(null);
        return;
      }
      // 受理回执与权威局面可分拍到达，等回到同一手牌架后再恢复焦点。
      if (cancelReceipt !== "accepted" || decisionPoint === point || !canRestoreHandFocus) return;
      const rack = handRack.current;
      if (rack === null) throw new Error("锦囊目标段取消后缺少手牌架");
      rack.focusCard(handIndex);
      setJinnangCancelReturn(null);
    },
    [
      cancelReceipt,
      decisionPoint,
      hand,
      jinnangCancelReturn,
      myTurnUp,
      selfSeat,
      snapshot.gameId,
      snapshot.turnNumber,
    ],
  );
  return {
    cancelJinnang,
    rack: {
      ref: handRack,
      preview: handPreview,
      memory: handPosition,
      memoryScope: JSON.stringify([snapshot.gameId, selfSeat]),
      scope: JSON.stringify([snapshot.gameId, selfSeat, decisionPoint]),
    },
    restoreHandFocus,
  };
}
