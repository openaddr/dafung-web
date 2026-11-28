// 决策卷轴使用座位视图和地图目录，玩家选择交给控制器。
// 挂载于 GameScreen #scroll-layer(absolute 覆盖,pointer-events 由各弹层自身开启)。
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { SeatBoard } from "@dafung/core/protocol/seat-queries";
import { useGameStore, useStablePlayers, type GameSnapshot } from "@app/store/gameStore";
import { getController } from "@app/controllers/registry";
import { getAudio } from "@app/fx/audio";
import { useFxStore } from "@app/fx/fxStore";
import { checkpointGameDiagnostics } from "@app/game-diagnostics";
import { gameArchiveFailureText } from "@app/game-diagnostic-record";
import { DialogPeekDecision } from "@app/hooks/dialog-stack";
import { waitForGameArchive } from "@app/gameLogArchive";
import { BankruptcyScroll } from "./BankruptcyScroll";
import { ConfirmDialog } from "./ConfirmDialog";
import { HeroPickScroll } from "./HeroPickScroll";
import { VictoryScreen } from "./VictoryScreen";
import { SkillChoiceBanner } from "../SkillChoiceBanner";

interface DecisionScrollLayerProps {
  snapshot: GameSnapshot;
  seatBoard: SeatBoard;
  viewSeat: number;
  interactive: boolean;
  connectionDown: boolean;
  decisionKey: string | null;
  parked: boolean;
  onDecisionVisibilityChange?: (visible: boolean) => void;
}

export function decisionScrollIdentity(snapshot: GameSnapshot, viewSeat: number): string | null {
  if (snapshot.phase !== "Playing") return null;
  const identity = [
    snapshot.gameId,
    snapshot.turnNumber,
    snapshot.activeIndex,
    snapshot.decisionOwner,
    viewSeat,
    snapshot.turnPhase,
  ];
  switch (snapshot.turnPhase) {
    case "AwaitingBankruptcySettle":
      return JSON.stringify([...identity, snapshot.pendingDebt]);
    case "AwaitingHeroPick":
      return JSON.stringify([...identity, snapshot.offeredHeroes]);
    default:
      return null;
  }
}

export function DecisionScrollLayer({
  snapshot,
  seatBoard,
  viewSeat,
  interactive,
  connectionDown,
  decisionKey,
  parked,
  onDecisionVisibilityChange,
}: DecisionScrollLayerProps) {
  const controller = getController();
  const seatView = useGameStore((state) => state.seatView);
  // 连接遮罩先接管输入，保留同一抉择的正文和滚动。
  const showDecision = interactive || parked || connectionDown;
  // 玩家行值等复用，终榜消费稳定引用。
  const players = useStablePlayers(snapshot.players);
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

  // 当前相位的抉择和终局由对局页传入的座位视图决定。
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
      return (
        <VictoryScreen
          key={snapshot.gameId}
          gameId={snapshot.gameId}
          winner={winner}
          players={players}
          round={snapshot.round}
          seatBoard={seatBoard}
          winReason={snapshot.winReason}
          onRestart={restartGame}
        />
      );
    }

    if (showDecision && seatView?.decisionPoint != null && seatView.bankruptcy !== null) {
      const { bankruptcy, decisionPoint } = seatView;
      return (
        <BankruptcyScroll
          key={decisionPoint}
          guohao={players[viewSeat].guohao}
          seatBoard={seatBoard}
          view={bankruptcy}
          onIntent={(intent) =>
            interactive && !parked ? controller?.dispatchIntent(intent, decisionPoint) : undefined
          }
        />
      );
    }

    // 出牌阶段由 GameScreen 的锦囊与名将页承接。待决触发技使用卷轴。

    if (seatView?.decisionPoint != null && seatView.skillChoice !== null) {
      const { skillChoice, decisionPoint } = seatView;
      return (
        <SkillChoiceBanner
          key={decisionPoint}
          view={skillChoice}
          interactive={interactive && !parked}
          onIntent={(intent) => {
            if (interactive && !parked) controller?.dispatchIntent(intent, decisionPoint);
          }}
        />
      );
    }

    // 招募无候选时仍可求书或跳过。
    if (
      seatView?.decisionPoint != null &&
      seatView.decisionOptions?.kind === "recruitment" &&
      !seatView.autopilotOn
    ) {
      const { decisionPoint, decisionOptions } = seatView;
      return (
        <HeroPickScroll
          key={decisionPoint}
          tileName={seatBoard.cities[players[viewSeat].position].tile.name}
          options={decisionOptions.options}
          interactive={interactive && !parked}
          onChoose={(optionId) => {
            if (interactive && !parked)
              controller?.dispatchIntent({ type: "chooseRecruitment", optionId }, decisionPoint);
          }}
        />
      );
    }

    return null;
  })();

  const visibleDecision =
    decisionKey !== null &&
    child !== null &&
    !parked &&
    interactive &&
    viewSeat === snapshot.decisionOwner;
  useLayoutEffect(() => {
    onDecisionVisibilityChange?.(visibleDecision);
  }, [onDecisionVisibilityChange, visibleDecision]);
  // 同一抉择可短暂收起、失去操作权或被详情盖住，展纸声跟首次呈现走。
  const announcedDecision = useRef<string | null>(null);
  const visibleDecisionKey = visibleDecision ? decisionKey : null;
  useEffect(() => {
    if (decisionKey === null) announcedDecision.current = null;
    if (visibleDecisionKey === null || announcedDecision.current === visibleDecisionKey) return;
    announcedDecision.current = visibleDecisionKey;
    getAudio().play("scrollOpen");
  }, [decisionKey, visibleDecisionKey]);

  return (
    <>
      {child?.type === VictoryScreen ? (
        <div className="contents" inert={restartError !== null}>
          {child}
        </div>
      ) : (
        <DialogPeekDecision.Provider key={decisionKey} value={decisionKey}>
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
