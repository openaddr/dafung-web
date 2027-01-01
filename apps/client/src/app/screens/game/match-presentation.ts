import { useLayoutEffect } from "react";
import { alignOnInput, type GameController } from "@app/controllers/controller";
import { finishDuelSigns } from "@app/fx/DuelSignsOverlay";
import { useFxStore } from "@app/fx/fxStore";
import { useCardDialogMotion } from "@app/fx/JinnangMotion";
import { PUBLIC_CARDS } from "@app/fx/timings";
import { confirmedFireWall, pawnEffect, visiblePublicCards } from "@app/fx/public-cards";
import { usePrefersReducedMotion } from "@app/hooks/use-media-query";
import type { GameSnapshot, SeatView } from "@app/store/gameStore";
import type { useMatchSeats } from "./match-seats";

export function useVictoryPrelude(snapshot: GameSnapshot) {
  const victoryPrelude = useFxStore(({ victoryPresentation }) =>
    victoryPresentation?.phase === "prelude" && victoryPresentation.gameId === snapshot.gameId
      ? victoryPresentation
      : null,
  );
  const duelPrelude = victoryPrelude?.hasDuel === true;
  const verdictPending = useFxStore((s) => s.pendingDuels.length > 0);
  // 决胜在判词拍揭晓。直接判胜要等本回合的退场、燃烧和归账交给画卷。
  const winnerPending = victoryPrelude !== null && (!duelPrelude || verdictPending);
  // 画卷接管前保留当前资源页和查阅入口，实际操作权始终取座位副本。
  const gameOver = snapshot.phase === "GameOver" && victoryPrelude === null;
  return { victoryPrelude, duelPrelude, winnerPending, gameOver };
}

/** 只在打开查阅或让出操作权的那一拍收束演出。减动时持续对齐新收到的事件。 */
export function useMatchPresentation(
  controller: GameController,
  seatView: SeatView,
  { playback }: ReturnType<typeof useMatchSeats>,
  {
    gameDialogOpen,
    duelPrelude,
    inspectingLanding,
    cityTargeting,
    skillSwapPoint,
  }: {
    gameDialogOpen: boolean;
    duelPrelude: boolean;
    inspectingLanding: boolean;
    cityTargeting: boolean;
    skillSwapPoint: string | null;
  },
) {
  const { snapshot, decisionPoint, autopilotOn, seat: selfSeat } = seatView;
  const liveWindow = snapshot.pendingReaction?.view;
  // 行军接管的棋子:fxStore.marching → BoardView.skipTokenIds,
  // 行军期间 React 声明式定位让位给 useMarch 的逐段命令式动画。
  const marching = useFxStore((s) => s.marching);
  const exploration = useFxStore((s) => s.treasureExploration);
  const playedCards = useFxStore((s) => s.publicCards);
  const pendingCards = useFxStore((s) => s.pendingPublicCards);
  const { pending: pendingStrikes, frame: strikeFrame } = playback;
  const reducedMotion = usePrefersReducedMotion();
  // 打开弹窗时交还当前飞牌，停留期间收到的新探宝照常揭晓。
  useLayoutEffect(() => {
    if (gameDialogOpen) controller.alignTreasureExploration();
  }, [controller, gameDialogOpen]);
  useLayoutEffect(() => {
    if (reducedMotion) useFxStore.getState().freezeBoardMotion();
  }, [reducedMotion]);
  useLayoutEffect(() => {
    if (!reducedMotion) return;
    // 只有减动或恢复可以跳过判词。主动核账不揭晓胜者。
    if (duelPrelude) useFxStore.setState({ pendingDuels: [] });
    finishDuelSigns();
  }, [duelPrelude, reducedMotion]);
  const alignExploration =
    decisionPoint !== null &&
    seatView.decisionOptions != null &&
    !alignOnInput(seatView) &&
    !autopilotOn;
  useLayoutEffect(() => {
    // 出牌和落地选项不打断飞牌。实际草选或提交由控制器同拍收束。
    if (alignExploration || liveWindow !== undefined || reducedMotion)
      controller.alignTreasureExploration();
  }, [controller, alignExploration, exploration, liveWindow, reducedMotion]);
  const waitingSupply = useFxStore((s) => s.pendingSupplies.length > 0);
  useLayoutEffect(() => {
    if (inspectingLanding) controller.alignForInput();
  }, [controller, inspectingLanding]);
  useLayoutEffect(() => {
    if (reducedMotion && (marching.size > 0 || waitingSupply)) controller.alignMarches();
  }, [controller, reducedMotion, marching, waitingSupply]);
  useLayoutEffect(() => {
    if (reducedMotion) controller.alignStrikes("reduce");
  }, [controller, reducedMotion, pendingStrikes, pendingCards]);

  const { table: publicTable, frame: publicFrame } = visiblePublicCards(snapshot, playedCards);
  const swapResult =
    publicFrame &&
    pawnEffect(publicFrame)?.kind === "skillSwap" &&
    snapshot.turnPhase !== "AwaitingSkillSwap"
      ? publicFrame.id
      : null;
  useLayoutEffect(() => {
    if (swapResult === null) return;
    const timer = setTimeout(
      () => useFxStore.getState().fadePublicCards(swapResult),
      PUBLIC_CARDS.holdMs,
    );
    return () => clearTimeout(timer);
  }, [swapResult]);
  const cardDialogMotion = useCardDialogMotion(
    publicFrame,
    pendingCards,
    snapshot.gameId,
    selfSeat,
    skillSwapPoint,
  );
  const fireWall = confirmedFireWall(publicTable);
  // 全范围免伤时没有城损回执。静摆原牌时沿用公告中的火源和空受击清单。
  const emptyFireWall = publicFrame?.enter === null && fireWall?.ids.length === 0;
  const showingTargets =
    publicFrame?.leaving !== true &&
    (liveWindow !== undefined ||
      !publicFrame?.strike ||
      emptyFireWall ||
      // 零实扣的终判也停在 target，收到城损回执后就不再是待结算预览。
      (strikeFrame?.strike === publicFrame.strike &&
        strikeFrame.stage === "target" &&
        strikeFrame.loss === null));
  const announcedTargets =
    !cityTargeting &&
    (publicTable?.kind === "jinnang" || publicTable?.kind === "skill") &&
    showingTargets &&
    (fireWall !== null ||
      publicTable.stage === "waiting" ||
      publicTable.stage === "settling" ||
      (publicTable.stage === "played" && publicFrame?.enter === "root"))
      ? publicTable.targets
      : null;
  const announcedInspectionTile =
    publicTable?.kind === "inspection" && publicTable.stage === "waiting"
      ? publicTable.tileIndex
      : undefined;
  return {
    marching,
    exploration,
    publicTable,
    publicFrame,
    cardDialogMotion,
    showingTargets,
    announcedTargets,
    announcedInspectionTile,
  };
}
