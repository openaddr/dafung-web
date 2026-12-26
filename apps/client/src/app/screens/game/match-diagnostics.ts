import { useCallback, useLayoutEffect, useRef } from "react";
import type { GameController } from "@app/controllers/controller";
import type { GameDiagnosticControl, GameDiagnosticControls } from "@app/game-diagnostic-timeline";
import { mountGameDiagnostics, observeGameDiagnosticControls } from "@app/game-diagnostics";
import type { GameSnapshot } from "@app/store/gameStore";
import type { SeatInteractionView } from "@dafung/core/protocol/seat-interaction";
import { VERSION } from "../../../version";
import type { useJinnangPlay } from "./jinnang-play";
import type { useReactionResponse } from "./reaction-response";
import { reactionDiagnostics } from "./reaction-play";

function diagnosticControl(visible: boolean, available: boolean): GameDiagnosticControl {
  return !visible ? "hidden" : available ? "available" : "locked";
}

interface MatchControls {
  preparing?: boolean;
  peeking: boolean;
  capitalOffered: boolean;
  capitalAvailable: boolean;
  jinnangAction: Pick<
    NonNullable<ReturnType<typeof useJinnangPlay>>["action"],
    "primaryAction" | "canPass"
  > | null;
  response: Pick<ReturnType<typeof useReactionResponse>, "reactionVisible" | "reactionLocked">;
  target: GameDiagnosticControls["target"];
}

/** 跟随屏幕实际开放的入口采集。抉择面板各自报告显隐，采集时再读最新座位选择。 */
export function useMatchDiagnostics(
  controller: GameController,
  { snapshot, interactive }: SeatInteractionView<GameSnapshot>,
  {
    preparing,
    peeking,
    capitalOffered,
    capitalAvailable,
    jinnangAction,
    response,
    target,
  }: MatchControls,
) {
  const readDiagnosticDecisions = useCallback(
    (_state: GameSnapshot, _seat: number, canAct: boolean) => ({
      capitalChoices:
        controller.seatView.capital?.options.map((option) => option.tileIndex) ?? null,
      reaction: reactionDiagnostics(controller.seatView.reaction, canAct),
    }),
    [controller],
  );
  const diagnosticCapital = diagnosticControl(
    !preparing && !peeking && capitalOffered,
    capitalAvailable,
  );
  const diagnosticJinnang = diagnosticControl(
    !preparing && jinnangAction !== null,
    jinnangAction?.primaryAction === null ? jinnangAction.canPass : interactive,
  );
  const diagnosticReaction = diagnosticControl(response.reactionVisible, !response.reactionLocked);
  const decisionScrollControl = useRef<GameDiagnosticControl>("hidden");
  const onDecisionVisibilityChange = useCallback(
    (visible: boolean) => {
      const decisionScroll = visible ? "available" : "hidden";
      decisionScrollControl.current = decisionScroll;
      observeGameDiagnosticControls(controller, snapshot.gameId, { decisionScroll });
    },
    [controller, snapshot.gameId],
  );
  const diagnosticTarget = preparing || peeking ? null : target;
  useLayoutEffect(
    () =>
      mountGameDiagnostics(controller, snapshot.gameId, VERSION, readDiagnosticDecisions, {
        capital: diagnosticCapital,
        jinnang: diagnosticJinnang,
        reaction: diagnosticReaction,
        decisionScroll: preparing ? "hidden" : decisionScrollControl.current,
        target: diagnosticTarget,
        peeking,
        preparing: preparing === true,
      }),
    [
      controller,
      snapshot.gameId,
      readDiagnosticDecisions,
      diagnosticCapital,
      diagnosticJinnang,
      diagnosticReaction,
      diagnosticTarget,
      peeking,
      preparing,
    ],
  );

  return onDecisionVisibilityChange;
}
