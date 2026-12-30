import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { GameController } from "@app/controllers/controller";
import { useDialogStackSlot } from "@app/hooks/dialog-stack";
import { HintBar } from "@app/screens/shared/HintBar";
import { useGameStore, type SeatAction, type SeatView } from "@app/store/gameStore";
import { ReactionReading } from "./ActionBar";
import { HandRack, JinnangDetailSheet } from "./HandRack";
import type { useMatchSeats } from "./match-seats";
import { ReactionAnnouncement, ReactionBanner, useReactionReminder } from "./ReactionBanner";
import { ReactionEntry, useReactionExpired } from "./ReactionCountdown";
import { useReactionPlay } from "./reaction-play";
import { useReactionRack } from "./reaction-rack";

/** 应答牌架与暂收入口共用同一窗号。提交后继续占用右栏直到回执与局面相符。 */
export function useReactionResponse(
  controller: GameController,
  seatView: SeatView,
  { hand, inspectionMarch, seatBoard }: ReturnType<typeof useMatchSeats>,
  answer: SeatAction,
  panelContent: RefObject<HTMLDivElement | null>,
  {
    connDown,
    preparing,
    pending,
    gameDialogOpen,
    roundInHeading,
    suspendReading,
  }: {
    connDown: boolean;
    preparing?: boolean;
    pending: boolean;
    gameDialogOpen: boolean;
    roundInHeading: boolean;
    suspendReading: (origin?: Element | null) => void;
  },
) {
  const {
    identity,
    scope: reactionScope,
    window: reaction,
    awaitingReceipt,
    lastAnswer,
  } = useReactionPlay(seatView, seatBoard, answer, controller, pending);
  const { snapshot, decisionPoint, interactive } = seatView;
  const liveWindow = snapshot.pendingReaction?.view;
  const hint = useGameStore((s) =>
    s.hintReaction === null || s.hintReaction === reactionScope ? s.hint : null,
  );
  const hintLevel = useGameStore((s) => s.hintLevel);
  const responseKey =
    reaction === null
      ? null
      : JSON.stringify([reactionScope, decisionPoint, hand, reaction.hand.playable]);
  const [response, setResponse] = useState<{
    scope: string;
    opened: boolean;
    order: number;
  } | null>(null);
  // 连续询问沿用已展开的操作区。暂收只对原窗有效。
  const responding = reaction !== null && response?.opened === true;
  // 连问只数本次展开中向本席提出的问题，读屏无须读出权威窗号。
  if (responding && reactionScope !== null && response.scope !== reactionScope) {
    setResponse({ scope: reactionScope, opened: true, order: response.order + 1 });
  }
  const reactionVisible = reaction !== null && !connDown && !preparing;
  const reactionExpired = useReactionExpired(reaction === null ? null : reaction.deadlineAt);
  const reactionLocked = reactionExpired || reaction?.action.locked === true;
  const { responseInspection, setResponseInspection, saveResponse, onResponseFocus, responseRack } =
    useReactionRack({
      panelContent,
      responseKey,
      responding,
      connDown,
      activeHand: responding && reactionVisible && !reactionLocked ? reaction.hand : null,
    });
  const showReactionEntry = reactionVisible && (!responding || responseInspection !== null);
  const march =
    responding && seatView.reaction?.kind === "march" && seatView.reaction.selectedCard !== null
      ? seatView.reaction
      : null;
  const marchChoiceScope =
    march !== null &&
    march.marchTargets.length > 1 &&
    reactionVisible &&
    !reactionLocked &&
    !gameDialogOpen &&
    responseInspection === null
      ? responseKey
      : null;
  useReactionReminder(identity, interactive && reactionVisible ? reaction.deadlineAt : null, {
    lastAnswer,
    series: reaction === null ? null : reaction.series,
    watching:
      (responding || awaitingReceipt) &&
      !reactionExpired &&
      !connDown &&
      !preparing &&
      !gameDialogOpen &&
      responseInspection === null,
  });
  function minimizeReaction() {
    if (reactionScope === null || responseKey === null || awaitingReceipt) return;
    saveResponse(responseKey);
    setResponse({ scope: reactionScope, opened: false, order: 0 });
  }
  const reading = useRef<HTMLDivElement>(null);
  const responsePanel = useRef<HTMLDivElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    if (reactionScope === null && !awaitingReceipt) setResponse(null);
  }, [reactionScope, awaitingReceipt]);
  useLayoutEffect(() => {
    if (reading.current !== null) reading.current.scrollTop = 0;
  }, [reactionScope]);
  useLayoutEffect(() => {
    // 同窗暂收后牌架先恢复有效牌位。仅在新窗或没有原牌位时从公告读起。
    if (!responding || responsePanel.current!.contains(document.activeElement)) return;
    title.current!.focus({ preventScroll: true });
  }, [responding, responseKey]);
  useDialogStackSlot(responding && reactionVisible, false, () => {
    if (reactionLocked || !controller.interactive) return;
    if (march?.canClearMarchTarget) answer({ type: "back" });
    else minimizeReaction();
  });

  function openReaction(origin?: Element | null) {
    if (
      !reactionVisible ||
      reactionLocked ||
      controller.seatView.decisionPoint !== decisionPoint ||
      reactionScope === null ||
      performance.now() >= reaction.deadlineAt
    )
      return;
    if (responding) {
      setResponseInspection(null);
      return;
    }
    suspendReading(origin);
    setResponse({ scope: reactionScope, opened: true, order: 1 });
  }

  return {
    responding,
    march,
    marchChoiceScope,
    waitForReaction: responding || awaitingReceipt,
    reactionVisible,
    reactionLocked,
    openReaction,
    autoOpen: reactionScope !== null && response?.scope !== reactionScope,
    entry: showReactionEntry ? (
      <ReactionEntry
        scope={reactionScope}
        actor={reaction.notice.actor}
        subject={reaction.notice.subject}
        deadlineAt={reaction.deadlineAt}
        durationMs={reaction.durationMs}
        expired={reactionExpired}
        locked={reactionLocked}
        onPress={openReaction}
      />
    ) : null,
    hint: !responding && <HintBar hint={hint} level={hintLevel} overlayTopClass="top-2 z-10" />,
    actions: responding ? (
      <ReactionBanner
        key={responseKey}
        preview={responseRack.preview}
        {...reaction.action}
        deadlineAt={reaction.deadlineAt}
        durationMs={reaction.durationMs}
        expired={reactionExpired}
        error={hintLevel === "error" ? hint : null}
      />
    ) : awaitingReceipt ? (
      <div className="reaction-action-bar" role="status">
        正在提交…
      </div>
    ) : null,
    panel: responding && (
      <div
        ref={responsePanel}
        className="reaction-response"
        data-inspection={inspectionMarch !== null || undefined}
        data-exploring={
          (liveWindow?.kind === "pindian" && liveWindow.preview.kind === "treasure") || undefined
        }
      >
        <div className="reaction-reading" ref={reading}>
          <ReactionAnnouncement
            titleRef={title}
            seq={reaction.hand.seq}
            order={response.order}
            text={reaction.notice.text}
            range={
              roundInHeading
                ? `${reaction.notice.range} · 第${snapshot.round}轮`
                : reaction.notice.range
            }
            pending={awaitingReceipt}
            onMinimize={minimizeReaction}
          />
          <ReactionReading
            key={responseKey}
            preview={responseRack.preview}
            selected={reaction.hand.selection?.cardId}
          />
          {march && (
            <span role="status" className="sr-only">
              {march.selectedMarchTarget === null
                ? `可在沙盘选择拦停城池，${march.marchTargets.map((id) => seatBoard.cities[id].tile.name).join("、")}`
                : `已选拦停城池，${seatBoard.cities[march.selectedMarchTarget].tile.name}`}
            </span>
          )}
        </div>
        <fieldset
          key={responseKey}
          className="m-0 min-w-0 border-0 p-0"
          disabled={reactionLocked}
          onFocus={onResponseFocus}
        >
          <HandRack
            {...responseRack}
            suspended={reactionLocked || gameDialogOpen || connDown}
            hand={hand}
            reaction={reaction.hand}
          />
        </fieldset>
      </div>
    ),
    detail: responding && responseInspection !== null && (
      <JinnangDetailSheet
        cardId={responseInspection.cardId}
        unavailableReason={responseInspection.unavailableReason}
        onClose={() => setResponseInspection(null)}
      />
    ),
  };
}
