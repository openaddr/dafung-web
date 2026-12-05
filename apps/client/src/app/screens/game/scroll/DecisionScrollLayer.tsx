import { RoundSkillDraftScroll } from "./RoundSkillDraftScroll";
// 抉择卷轴沿用对局屏这一拍的座位视图和玩家意图入口。
// 挂载于 GameScreen #scroll-layer(absolute 覆盖,pointer-events 由各弹层自身开启)。
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { heldSkillOf } from "@dafung/core/engine/held-skills";
import type {
  SeatIntent,
  SeatIntentResult,
  SeatInteractionView,
} from "@dafung/core/protocol/seat-interaction";
import type { SeatBoard } from "@dafung/core/protocol/seat-queries";
import type { GameSnapshot } from "@app/store/gameStore";
import { getController } from "@app/controllers/registry";
import { getAudio } from "@app/fx/audio";
import { useFxStore } from "@app/fx/fxStore";
import { checkpointGameDiagnostics } from "@app/game-diagnostics";
import { gameArchiveFailureText } from "@app/game-diagnostic-record";
import { DialogPeekDecision } from "@app/hooks/dialog-stack";
import { waitForGameArchive } from "@app/gameLogArchive";
import { BankruptcyScroll } from "./BankruptcyScroll";
import { ConfirmDialog } from "./ConfirmDialog";
import { SkillSwapScroll } from "./SkillSwapScroll";
import { VictoryScreen } from "./VictoryScreen";
import { SkillChoiceBanner } from "../SkillChoiceBanner";

interface DecisionScrollLayerProps {
  seatView: SeatInteractionView<GameSnapshot>;
  seatBoard: SeatBoard;
  players: GameSnapshot["players"];
  interactive: boolean;
  bankruptcyReady: boolean;
  act: (intent: SeatIntent) => SeatIntentResult;
  onDecisionVisibilityChange?: (visible: boolean) => void;
}

export function DecisionScrollLayer({
  seatView,
  seatBoard,
  players,
  interactive,
  bankruptcyReady,
  act,
  onDecisionVisibilityChange,
}: DecisionScrollLayerProps) {
  const { snapshot, seat, decisionPoint, bankruptcy, skillChoice } = seatView;
  const restarting = useRef(false);
  const victoryPreludePending = useFxStore(
    ({ victoryPresentation }) =>
      victoryPresentation?.phase === "prelude" && victoryPresentation.gameId === snapshot.gameId,
  );
  const [restartError, setRestartError] = useState<string | null>(null);
  const restartGame = useCallback(() => {
    if (restarting.current) return;
    restarting.current = true;
    const { gameId } = snapshot;
    void (async () => {
      const captureFailure = await checkpointGameDiagnostics(gameId).then(
        () => null,
        (error: unknown) => (error instanceof Error ? error.message : String(error)),
      );
      const failures = await waitForGameArchive(gameId);
      if (getController()?.seatSnapshot?.gameId !== gameId) return;
      const messages = failures.map(gameArchiveFailureText);
      if (captureFailure !== null && !failures.some((failure) => failure.kind === "capture")) {
        messages.push(gameArchiveFailureText({ kind: "capture", message: captureFailure }));
      }
      if (messages.length === 0) location.reload();
      else setRestartError(messages.join("；"));
    })();
  }, [snapshot.gameId]);

  const child = (() => {
    if (snapshot.phase === "GameOver") {
      if (snapshot.winReason === "aborted") {
        return <VictoryScreen key={snapshot.gameId} winReason="aborted" onRestart={restartGame} />;
      }
      if (victoryPreludePending) return null;
      const winner = players.find((p) => p.id === snapshot.winner);
      if (winner === undefined || snapshot.winReason === "None") {
        throw new Error("终局快照缺胜者或胜因");
      }
      if (snapshot.statistics === null) throw new Error("终局快照缺对局统计");
      return (
        <VictoryScreen
          key={snapshot.gameId}
          gameId={snapshot.gameId}
          winner={winner}
          players={players}
          statistics={snapshot.statistics}
          selfSeat={seat}
          round={snapshot.round}
          seatBoard={seatBoard}
          winReason={snapshot.winReason}
          onRestart={restartGame}
        />
      );
    }

    if (decisionPoint === null) return null;
    const controls = {
      interactive,
      onIntent: (intent: SeatIntent) => (interactive ? act(intent) : undefined),
    };
    if (bankruptcyReady && bankruptcy !== null) {
      return (
        <BankruptcyScroll
          {...controls}
          guohao={players[seat].guohao}
          seatBoard={seatBoard}
          view={bankruptcy}
        />
      );
    }

    if (seatView.roundSkillDraft !== null)
      return (
        <RoundSkillDraftScroll
          {...controls}
          round={snapshot.round}
          heldSkills={players[seat].heldSkills}
          view={seatView.roundSkillDraft}
        />
      );
    if (seatView.skillSwap !== null)
      return <SkillSwapScroll {...controls} view={seatView.skillSwap} />;
    if (skillChoice !== null) {
      const { ownerSeat, skillId } = skillChoice.decision;
      return (
        <SkillChoiceBanner
          {...controls}
          view={skillChoice}
          heldSkill={heldSkillOf(snapshot.players[ownerSeat], skillId)}
          round={snapshot.round}
        />
      );
    }

    return null;
  })();

  const visibleDecisionKey = child !== null && interactive ? decisionPoint : null;
  const visibleDecision = visibleDecisionKey !== null;
  useLayoutEffect(() => {
    onDecisionVisibilityChange?.(visibleDecision);
  }, [onDecisionVisibilityChange, visibleDecision]);
  // 同一抉择可短暂收起、失去操作权或被详情盖住，展纸声跟首次呈现走。
  const announcedDecision = useRef<string | null>(null);
  useEffect(() => {
    if (decisionPoint === null) announcedDecision.current = null;
    if (visibleDecisionKey === null || announcedDecision.current === visibleDecisionKey) return;
    announcedDecision.current = visibleDecisionKey;
    getAudio().play("scrollOpen");
  }, [decisionPoint, visibleDecisionKey]);

  return (
    <>
      {child?.type === VictoryScreen ? (
        <div className="contents" inert={restartError !== null}>
          {child}
        </div>
      ) : (
        <DialogPeekDecision.Provider key={decisionPoint} value={decisionPoint}>
          {child}
        </DialogPeekDecision.Provider>
      )}
      {restartError !== null && (
        <ConfirmDialog
          title="对局诊断保存失败"
          confirmLabel="继续再战"
          cancelLabel="返回终局"
          danger
          onConfirm={() => location.reload()}
          onCancel={() => {
            restarting.current = false;
            setRestartError(null);
          }}
        >
          {restartError}
        </ConfirmDialog>
      )}
    </>
  );
}
