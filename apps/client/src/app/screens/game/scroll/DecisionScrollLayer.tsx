// 抉择卷轴沿用对局屏这一拍的座位视图和玩家意图入口。
// 挂载于 GameScreen #scroll-layer(absolute 覆盖,pointer-events 由各弹层自身开启)。
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { SeatIntent } from "@dafung/core/protocol/seat-interaction";
import type { SeatBoard } from "@dafung/core/protocol/seat-queries";
import type { GameSnapshot, SeatAction, SeatView } from "@app/store/gameStore";
import { getController } from "@app/controllers/registry";
import { useFxStore } from "@app/fx/fxStore";
import type { PrizeIncome } from "@app/fx/contest-standings";
import type { PublicActionGroup } from "@app/fx/public-actions";
import { checkpointGameDiagnostics } from "@app/game-diagnostics";
import { captureFailureMessage, gameArchiveFailureText } from "@app/game-diagnostic-record";
import { DialogPeekDecision } from "@app/hooks/dialog-stack";
import { waitForGameArchive } from "@app/gameLogArchive";
import { returnHome } from "@app/screens/shared/return-home";
import { BankruptcyScroll } from "./BankruptcyScroll";
import { ConfirmDialog } from "./ConfirmDialog";
import { ContestPrizeScroll } from "./ContestPrizeScroll";
import { SkillSwapScroll } from "./SkillSwapScroll";
import { VictoryScreen } from "./VictoryScreen";
import type { ScrollDecision } from "./scroll-decision";

interface DecisionScrollLayerProps {
  seatView: SeatView;
  scrollDecision: ScrollDecision | null;
  seatBoard: SeatBoard;
  turnGroup?: PublicActionGroup;
  prizeIncome?: PrizeIncome;
  players: GameSnapshot["players"];
  interactive: boolean;
  act: SeatAction;
  onDecisionVisibilityChange?: (visible: boolean) => void;
}

export function DecisionScrollLayer({
  seatView,
  scrollDecision,
  seatBoard,
  turnGroup,
  prizeIncome,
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
  const [restart, setRestart] = useState<{ error: string | null } | null>(null);
  const { gameId } = snapshot;
  const leave = useCallback(() => {
    if (restarting.current !== "saving" || getController()?.seatSnapshot?.gameId !== gameId) return;
    restarting.current = "leaving";
    // 整页重载会跳过 React 卸载，留在原生 Activity 上的旧监听会截获首页返回。
    returnHome();
  }, [gameId]);
  const restartGame = useCallback(() => {
    const controller = getController();
    if (restarting.current !== "idle" || controller?.seatSnapshot?.gameId !== gameId) return;
    restarting.current = "saving";
    setRestart({ error: null });
    // 落印可能还未结束。先撤旧局的演出队列、回调和余音，再等本局归档。
    controller.discardPresentation();
    useFxStore.getState().resetFx();
    void (async () => {
      const captureFailure = await captureFailureMessage(
        checkpointGameDiagnostics(gameId, "restart"),
      );
      const failures = await waitForGameArchive(gameId);
      if (getController() !== controller || controller.seatSnapshot?.gameId !== gameId) return;
      const messages = failures.map(gameArchiveFailureText);
      if (captureFailure !== null && !failures.some((failure) => failure.kind === "capture")) {
        messages.push(gameArchiveFailureText({ kind: "capture", message: captureFailure }));
      }
      if (messages.length === 0) leave();
      else setRestart({ error: messages.join("；") });
    })();
  }, [gameId, leave]);

  const child = (() => {
    if (snapshot.phase === "GameOver") {
      if (snapshot.winReason === "aborted") {
        return (
          <VictoryScreen
            key={gameId}
            winReason="aborted"
            restarting={restart !== null}
            onRestart={restartGame}
          />
        );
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
          log={snapshot.log}
          winner={winner}
          players={players}
          statistics={snapshot.statistics}
          trendContest={snapshot.trendContest}
          contestPrize={snapshot.contestPrize}
          prizeIncome={prizeIncome}
          exitAction={turnGroup?.actions.find((action) => action.bankruptcy)}
          selfSeat={seat}
          round={snapshot.round}
          seatBoard={seatBoard}
          winReason={snapshot.winReason}
          restarting={restart !== null}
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
      case "contestPrize":
        return (
          <ContestPrizeScroll
            {...controls}
            name={snapshot.trendContest!.name}
            cash={players[seat].cash}
            target={snapshot.targetNetWorth}
            view={scrollDecision.view}
          />
        );
      case "bankruptcy":
        return (
          <BankruptcyScroll
            {...controls}
            debtor={players[seat]}
            reservedTreasureId={snapshot.pendingDebt!.reservedTreasureId}
            tradeUpgrade={turnGroup?.actions.find((action) => action.tradeUpgrade)?.tradeUpgrade}
            seatBoard={seatBoard}
            view={scrollDecision.view}
          />
        );
      case "skillSwap":
        return (
          <SkillSwapScroll
            interactive={interactive}
            onIntent={act}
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
        child
      ) : (
        <DialogPeekDecision.Provider key={scrollDecisionPoint} value={scrollDecisionPoint}>
          {child}
        </DialogPeekDecision.Provider>
      )}
      {restart?.error != null && (
        <ConfirmDialog
          title="对局诊断保存失败"
          confirmLabel="继续再战"
          cancelLabel="返回终局"
          onConfirm={leave}
          onCancel={() => {
            restarting.current = "idle";
            setRestart(null);
          }}
        >
          {restart.error}
        </ConfirmDialog>
      )}
    </>
  );
}
