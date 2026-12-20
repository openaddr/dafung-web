import { useCallback, useLayoutEffect, useState } from "react";
import { SKILL_SWAP_CARD } from "@dafung/core/engine/jinnang";
import type {
  SeatIntent,
  SeatIntentResult,
  SeatInteractionView,
} from "@dafung/core/protocol/seat-interaction";
import type { GameSnapshot } from "@app/store/gameStore";
import { useNetStore } from "@app/store/netStore";
import type { HandPlayWindow, RackInspection } from "./HandRack";

/** 查阅绑定原牌位。记录应答提交，核对事件批或重连摘要里的实扣。 */
export function useRackInspection(
  seatView: SeatInteractionView<GameSnapshot>,
  hand: readonly string[],
  visibleHand: readonly string[],
  playWindow: HandPlayWindow | undefined,
  act: (intent: SeatIntent) => SeatIntentResult,
) {
  const { snapshot, seat: selfSeat, decisionPoint } = seatView;
  const [savedRack, setSavedRack] = useState<{
    card: RackInspection;
    scope: string;
    hand: readonly string[];
    submitted?: number;
  } | null>(null);
  const answer = (intent: SeatIntent) => {
    const result = act(intent);
    const selected = seatView.reaction?.selectedCard;
    if (savedRack && intent.type === "confirm" && selected && result.status === "submitted")
      setSavedRack((saved) => saved && { ...saved, submitted: selected.handIndex });
    return result;
  };
  // 响应暂时压住普通查阅。复核原牌位、同名牌和出牌资格，后排其他牌
  // 被消耗不影响当前详情。旁观查牌不绑定临时响应窗。
  const rackScope = ({ cardId, handIndex }: RackInspection) =>
    JSON.stringify([
      snapshot.gameId,
      selfSeat,
      visibleHand.slice(0, handIndex + 1),
      playWindow === undefined
        ? null
        : [
            decisionPoint,
            playWindow.canSelect,
            playWindow.options.find((option) => option.handIndex === handIndex),
          ],
      cardId === SKILL_SWAP_CARD ? snapshot.skillSwapUnavailable : null,
    ]);
  const closeRackInspection = useCallback(() => setSavedRack(null), []);
  const rackInspection =
    savedRack && savedRack.scope === rackScope(savedRack.card) ? savedRack.card : null;
  // 本席的实扣牌位只随私有事件到达。按批消费，防止同拍多次应答覆盖上一次。
  useLayoutEffect(() => {
    if (!rackInspection) return;
    return useNetStore.subscribe(({ lastEvents }, previous) => {
      if (!lastEvents || lastEvents === previous.lastEvents) return;
      for (const event of lastEvents) {
        if (event.kind !== "reactionAnswered" || !event.spentCards) continue;
        for (const spent of event.spentCards) {
          if (spent.seat !== selfSeat) continue;
          const { handIndex } = spent;
          if (handIndex === undefined) throw new Error("本席响应缺少实扣牌位");
          if (handIndex <= rackInspection.handIndex) closeRackInspection();
          else
            setSavedRack(
              (saved) =>
                saved && {
                  ...saved,
                  hand: saved.hand.filter((_, index) => index !== handIndex),
                  submitted: undefined,
                },
            );
        }
      }
    });
  }, [rackInspection, selfSeat, closeRackInspection]);
  useLayoutEffect(() => {
    if (!savedRack) return;
    if (!rackInspection) return closeRackInspection();
    const { hand: before, submitted } = savedRack;
    if (before.length === hand.length && before.every((card, i) => card === hand[i])) return;
    // 只收到权威摘要时，须与本席提交的牌位和扣除后的整手牌吻合。
    const paidLater =
      submitted !== undefined &&
      submitted > rackInspection.handIndex &&
      before.length === hand.length + 1 &&
      hand.every((card, i) => card === before[i < submitted ? i : i + 1]);
    const copies = (cards: readonly string[]) =>
      cards.filter((id) => id === rackInspection.cardId).length;
    if (!paidLater && copies(hand) < copies(before)) return closeRackInspection();
    setSavedRack({ ...savedRack, hand, submitted: undefined });
  }, [savedRack, rackInspection, closeRackInspection, hand]);
  return {
    answer,
    rackInspection,
    closeRackInspection,
    inspectRack: (card: RackInspection) => setSavedRack({ card, scope: rackScope(card), hand }),
  };
}
