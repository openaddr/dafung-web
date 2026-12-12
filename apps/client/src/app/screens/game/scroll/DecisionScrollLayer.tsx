// 抉择卷轴沿用对局屏这一拍的座位视图和玩家意图入口。
// 挂载于 GameScreen #scroll-layer(absolute 覆盖,pointer-events 由各弹层自身开启)。
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type {
  SeatIntent,
  SeatIntentResult,
  SeatInteractionView,
} from "@dafung/core/protocol/seat-interaction";
import type { SeatBoard } from "@dafung/core/protocol/seat-queries";
import type { GameSnapshot } from "@app/store/gameStore";
import { getController } from "@app/controllers/registry";
import { useFxStore } from "@app/fx/fxStore";
import { checkpointGameDiagnostics } from "@app/game-diagnostics";
import { gameArchiveFailureText } from "@app/game-diagnostic-record";
import { DialogPeekDecision } from "@app/hooks/dialog-stack";
import { waitForGameArchive } from "@app/gameLogArchive";
import { BankruptcyScroll } from "./BankruptcyScroll";
import { ConfirmDialog } from "./ConfirmDialog";
import { RoundSkillDraftScroll } from "./RoundSkillDraftScroll";
import { SkillSwapScroll } from "./SkillSwapScroll";
import { VictoryScreen } from "./VictoryScreen";
import type { ScrollDecision } from "./scroll-decision";

interface DecisionScrollLayerProps {
  seatView: Pick<SeatInteractionView<GameSnapshot>, "snapshot" | "seat">;
  scrollDecision: ScrollDecision | null;
  seatBoard: SeatBoard;
  players: GameSnapshot["players"];
  interactive: boolean;
  act: (intent: SeatIntent) => SeatIntentResult;
  onDecisionVisibilityChange?: (visible: boolean) => void;
}

export function DecisionScrollLayer({
  seatView,
  scrollDecision,
  seatBoard,
  players,
  interactive,
  act,
  onDecisionVisibilityChange,
}: DecisionScrollLayerProps) {
  const { snapshot, seat } = seatView;
  const scrollDecisionPoint = scrollDecision?.decisionPoint ?? null;
  const restarting = useRef<"idle" | "saving" | "leaving">("idle");
  const victoryPreludePending = useFxStore(
    ({ victoryPresentation }) =>
      victoryPresentation?.phase === "prelude" && victoryPresentation.gameId === snapshot.gameId,
  );
  const [restartError, setRestartError] = useState<string | null>(null);
  const { gameId } = snapshot;
  const leave = useCallback(() => {
    if (restarting.current !== "saving" || getController()?.seatSnapshot?.gameId !== gameId) return;
    restarting.current = "leaving";
    location.reload();
  }, [gameId]);
  const restartGame = useCallback(() => {
    const controller = getController();
    if (restarting.current !== "idle" || controller?.seatSnapshot?.gameId !== gameId) return;
    restarting.current = "saving";
    // 落印可能还未结束。先撤旧局的演出队列、回调和余音，再等本局归档。
    controller.discardPresentation();
    useFxStore.getState().resetFx();
    void (async () => {
      const captureFailure = await checkpointGameDiagnostics(gameId).then(
        () => null,
        (error: unknown) => (error instanceof Error ? error.message : String(error)),
      );
      const failures = await waitForGameArchive(gameId);
      if (getController() !== controller || controller.seatSnapshot?.gameId !== gameId) return;
      const messages = failures.map(gameArchiveFailureText);
      if (captureFailure !== null && !failures.some((failure) => failure.kind === "capture")) {
        messages.push(gameArchiveFailureText({ kind: "capture", message: captureFailure }));
      }
      if (messages.length === 0) leave();
      else setRestartError(messages.join("；"));
    })();
  }, [gameId, leave]);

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

    if (scrollDecision === null) return null;
    const controls = {
      interactive,
      onIntent: (intent: SeatIntent) => (interactive ? act(intent) : undefined),
    };
    switch (scrollDecision.kind) {
      case "bankruptcy":
        return (
          <BankruptcyScroll
            {...controls}
            guohao={players[seat].guohao}
            seatBoard={seatBoard}
            view={scrollDecision.view}
          />
        );
      case "roundSkillDraft":
        return (
          <RoundSkillDraftScroll
            {...controls}
            round={snapshot.round}
            heldSkills={players[seat].heldSkills}
            view={scrollDecision.view}
          />
        );
      case "skillSwap":
        return (
          <SkillSwapScroll
            {...controls}
            round={snapshot.round}
            heldSkills={players[seat].heldSkills}
            view={scrollDecision.view}
          />
        );
    }
  })();

  const visibleDecision = child !== null && interactive && scrollDecisionPoint !== null;
  useLayoutEffect(() => {
    onDecisionVisibilityChange?.(visibleDecision);
  }, [onDecisionVisibilityChange, visibleDecision]);

  return (
    <>
      {child?.type === VictoryScreen ? (
        <div className="contents" inert={restartError !== null}>
          {child}
        </div>
      ) : (
        <DialogPeekDecision.Provider key={scrollDecisionPoint} value={scrollDecisionPoint}>
          {child}
        </DialogPeekDecision.Provider>
      )}
      {restartError !== null && (
        <ConfirmDialog
          title="对局诊断保存失败"
          confirmLabel="继续再战"
          cancelLabel="返回终局"
          danger
          onConfirm={leave}
          onCancel={() => {
            restarting.current = "idle";
            setRestartError(null);
          }}
        >
          {restartError}
        </ConfirmDialog>
      )}
    </>
  );
}
