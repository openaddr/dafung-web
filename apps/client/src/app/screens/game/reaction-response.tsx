import { useCallback, useLayoutEffect, useState, type RefObject } from "react";
import type { SeatIntent, SeatInteractionView } from "@dafung/core/protocol/seat-interaction";
import type { GameController } from "@app/controllers/controller";
import { hasOpenGameDialog, useDialogStackSlot } from "@app/hooks/dialog-stack";
import { HintBar } from "@app/screens/shared/HintBar";
import { useGameStore, type GameSnapshot } from "@app/store/gameStore";
import { ReactionReading } from "./ActionBar";
import type { useGameDialogPeek } from "./dialog-peek";
import { HandRack, JinnangDetailSheet } from "./HandRack";
import type { useMatchSeats } from "./match-seats";
import { ReactionAnnouncement, ReactionBanner, useReactionReminder } from "./ReactionBanner";
import { ReactionEntry, useReactionExpired } from "./ReactionCountdown";
import type { useReactionPlay } from "./reaction-play";
import { useReactionRack } from "./reaction-rack";

/** 应答牌架与暂收入口共用同一窗号。提交后继续占用右栏直到回执与局面相符。 */
export function useReactionResponse(
  {
    identity,
    scope: reactionScope,
    window: reaction,
    awaitingReceipt: awaitingReactionReceipt,
  }: ReturnType<typeof useReactionPlay>,
  { snapshot, decisionPoint, interactive }: SeatInteractionView<GameSnapshot>,
  { hand, inspectionMarch }: Pick<ReturnType<typeof useMatchSeats>, "hand" | "inspectionMarch">,
  act: (intent: SeatIntent) => void,
  panelContent: RefObject<HTMLDivElement | null>,
  { connDown, preparing }: { connDown: boolean; preparing?: boolean },
) {
  const liveWindow = snapshot.pendingReaction?.view;
  const hint = useGameStore((s) =>
    s.hintReaction === null || s.hintReaction === reactionScope ? s.hint : null,
  );
  const hintLevel = useGameStore((s) => s.hintLevel);
  const responseKey =
    reaction === null
      ? null
      : JSON.stringify([reactionScope, decisionPoint, hand, reaction.hand.playable]);
  const [response, setResponse] = useState<{ scope: string; opened: boolean } | null>(null);
  // 连续询问沿用已展开的操作区。暂收只对原窗有效。
  const responding = reaction !== null && response?.opened === true;
  const waitForReaction = responding || awaitingReactionReceipt;
  const reactionVisible = reaction !== null && !connDown && !preparing;
  const reactionDeadline = reaction === null ? null : reaction.deadlineAt;
  useReactionReminder(identity, interactive && reactionVisible ? reaction.deadlineAt : null);
  const reactionExpired = useReactionExpired(reactionDeadline);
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
  const minimizeReaction = useCallback(() => {
    if (reactionScope === null || responseKey === null || awaitingReactionReceipt) return;
    saveResponse(responseKey);
    setResponse({ scope: reactionScope, opened: false });
  }, [reactionScope, responseKey, awaitingReactionReceipt, saveResponse]);
  useLayoutEffect(() => {
    if (reactionScope === null && !awaitingReactionReceipt) setResponse(null);
  }, [reactionScope, awaitingReactionReceipt]);
  useDialogStackSlot(responding && reactionVisible, false, () => {
    if (reactionLocked) return;
    if (reaction?.hand.selection != null) act({ type: "cancel" });
    else minimizeReaction();
  });

  const enter = useCallback(
    (controller: GameController, suspend: () => void) => {
      if (
        !reactionVisible ||
        reactionLocked ||
        controller.seatView.decisionPoint !== decisionPoint ||
        reactionScope === null ||
        reactionDeadline === null ||
        performance.now() >= reactionDeadline
      )
        return;
      if (responding) {
        setResponseInspection(null);
        return;
      }
      suspend();
      setResponse({ scope: reactionScope, opened: true });
    },
    [
      reactionVisible,
      reactionLocked,
      reactionScope,
      reactionDeadline,
      decisionPoint,
      responding,
      setResponseInspection,
    ],
  );

  function actionBar() {
    if (responding) {
      return (
        <ReactionBanner
          key={responseKey}
          preview={responseRack.preview}
          {...reaction.action}
          deadlineAt={reaction.deadlineAt}
          durationMs={reaction.durationMs}
          expired={reactionExpired}
          error={hintLevel === "error" ? hint : null}
        />
      );
    }
    if (awaitingReactionReceipt)
      return (
        <div className="reaction-action-bar" role="status">
          正在提交…
        </div>
      );
    return null;
  }

  function panel(roundInHeading: boolean, gameDialogOpen: boolean) {
    return (
      responding && (
        <div
          key={responseKey}
          className="reaction-response"
          data-inspection={inspectionMarch !== null || undefined}
          data-exploring={
            (liveWindow?.kind === "pindian" && liveWindow.preview.kind === "treasure") || undefined
          }
        >
          <div className="reaction-reading">
            <ReactionAnnouncement
              text={reaction.notice.text}
              range={
                roundInHeading
                  ? `${reaction.notice.range} · 第${snapshot.round}轮`
                  : reaction.notice.range
              }
              pending={awaitingReactionReceipt}
              onMinimize={minimizeReaction}
            />
            <ReactionReading
              preview={responseRack.preview}
              selected={reaction.hand.selection?.cardId}
            />
          </div>
          <fieldset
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
      )
    );
  }

  return {
    responding,
    waitForReaction,
    reactionVisible,
    reactionLocked,
    showReactionEntry,
    hint: !responding && <HintBar hint={hint} level={hintLevel} overlayTopClass="top-2 z-10" />,
    actions: actionBar(),
    panel,
    detail: responding && responseInspection !== null && (
      <JinnangDetailSheet
        cardId={responseInspection.cardId}
        unavailableReason={responseInspection.unavailableReason}
        onClose={() => setResponseInspection(null)}
      />
    ),
    entry: {
      enter,
      autoOpen: reactionScope !== null && response?.scope !== reactionScope,
      render: (openReaction: (origin?: Element | null) => void) =>
        showReactionEntry ? (
          <ReactionEntry
            key={reactionScope}
            actor={reaction.notice.actor}
            subject={reaction.notice.subject}
            deadlineAt={reaction.deadlineAt}
            durationMs={reaction.durationMs}
            expired={reactionExpired}
            locked={reactionLocked}
            onPress={openReaction}
          />
        ) : null,
    },
  };
}

/** 在快查还焦后判断是否自动展开。显式进入和系统返回都复用这个入口。 */
export function useReactionEntry(
  entry: ReturnType<typeof useReactionResponse>["entry"],
  controller: GameController,
  { readingSuspended, suspendReading }: ReturnType<typeof useGameDialogPeek>,
  gameDialogOpen: boolean,
  rememberBroadcastScroll: () => void,
) {
  const { enter, autoOpen } = entry;
  const openReaction = useCallback(
    (origin?: Element | null) =>
      enter(controller, () => {
        rememberBroadcastScroll();
        suspendReading(origin);
      }),
    [enter, controller, rememberBroadcastScroll, suspendReading],
  );
  useLayoutEffect(() => {
    // 弹窗可能在本拍挂载，以提交后的栈为准。
    if (autoOpen && !readingSuspended && !gameDialogOpen && !hasOpenGameDialog()) openReaction();
  }, [autoOpen, readingSuspended, gameDialogOpen, openReaction]);
  return { openReaction, reactionEntry: entry.render(openReaction) };
}
