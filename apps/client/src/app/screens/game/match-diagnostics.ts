import { useCallback, useLayoutEffect, useRef } from "react";
import type { GameController } from "@app/controllers/controller";
import type { GameDiagnosticControl, GameDiagnosticControls } from "@app/game-diagnostic-timeline";
import { recordFrameWork, recordOpeningControls, recordOpeningStage } from "@app/frameDiag";
import { mountGameDiagnostics, observeGameDiagnosticControls } from "@app/game-diagnostics";
import { VERSION } from "../../../version";

export function diagnosticControl(visible: boolean, available: boolean): GameDiagnosticControl {
  return !visible ? "hidden" : available ? "available" : "locked";
}

/** 从本次对局主体渲染入口等到布局效应，含调度等待。放弃的渲染没有提交，严格模式重放同一次效应只记一次。 */
export function useGameCommitWait(gameId: string) {
  const start = performance.now();
  let recorded = false;
  useLayoutEffect(() => {
    if (recorded) return;
    recorded = true;
    recordFrameWork(gameId, "gameCommitWait", start);
  });
}

/** 跟随屏幕实际开放的入口采集。抉择面板各自报告显隐，采集时再读最新座位选择。 */
export function useMatchDiagnostics(
  controller: GameController,
  gameId: string,
  {
    capital,
    jinnang,
    reaction,
    target,
    peeking,
    preparing,
    candidates,
    selected,
    blocked,
  }: Omit<GameDiagnosticControls, "decisionScroll"> & {
    candidates: boolean;
    selected: boolean;
    blocked: boolean;
  },
) {
  const decisionScrollControl = useRef<GameDiagnosticControl>("hidden");
  const onDecisionVisibilityChange = useCallback(
    (visible: boolean) => {
      const decisionScroll = visible ? "available" : "hidden";
      decisionScrollControl.current = decisionScroll;
      observeGameDiagnosticControls(controller, gameId, { decisionScroll });
    },
    [controller, gameId],
  );
  useLayoutEffect(
    () =>
      mountGameDiagnostics(controller, gameId, VERSION, {
        capital,
        jinnang,
        reaction,
        decisionScroll: preparing ? "hidden" : decisionScrollControl.current,
        target,
        peeking,
        preparing,
      }),
    [controller, gameId, capital, jinnang, reaction, target, peeking, preparing],
  );
  useLayoutEffect(() => {
    recordOpeningStage(gameId, "mountedAt");
  }, [gameId]);
  useLayoutEffect(() => {
    if (preparing) return;
    const { interactive, decisionOptions } = controller.seatView;
    const kind = decisionOptions?.kind;
    const available =
      kind === "pickCapital"
        ? capital === "available"
        : kind === "playJinnang"
          ? jinnang === "available"
          : kind === "respondReaction"
            ? reaction === "available"
            : decisionScrollControl.current === "available";
    recordOpeningControls(
      gameId,
      candidates,
      available && interactive && !blocked && !peeking ? kind : undefined,
      selected,
    );
  });

  return onDecisionVisibilityChange;
}
