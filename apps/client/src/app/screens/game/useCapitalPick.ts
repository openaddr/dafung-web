import { useCallback, useEffect, useMemo, useState } from "react";
import { CAPITAL_DRAW } from "@app/fx/timings";
import { usePrefersReducedMotion } from "@app/hooks/use-media-query";
import { useGameStore, type GameSnapshot } from "@app/store/gameStore";
import type {
  CapitalInteractionView,
  SeatIntent,
  SeatIntentResult,
  SeatInteractionView,
} from "@dafung/core/protocol/seat-interaction";

export interface CapitalPickPresentation {
  draftOrder: readonly number[];
  draftIndex: number;
  activeSeat: number;
  drawing: boolean;
  decision: {
    point: string;
    view: CapitalInteractionView;
    interactive: boolean;
    onCancel: () => void;
    onConfirm: () => void;
  } | null;
}

export function useCapitalPick({
  seatView,
  readOnly,
  keepInspection,
  act,
  preparing,
  interrupted,
}: {
  seatView: SeatInteractionView<GameSnapshot>;
  readOnly: boolean;
  keepInspection: boolean;
  act: (intent: SeatIntent) => SeatIntentResult;
  preparing?: boolean;
  interrupted: boolean;
}) {
  const { snapshot, capital, interactive, decisionPoint } = seatView;
  const [detail, setDetail] = useState<{ tileIndex: number; draftIndex: number | null } | null>(
    null,
  );
  const [inspectionTile, setInspectionTile] = useState<number | null>(null);
  // 开板时在可见的首帧播放一次。已经就位的屏从当前局面继续。
  const [drawn, setDrawn] = useState(!preparing);
  const reducedMotion = usePrefersReducedMotion();
  const setup = snapshot.phase === "Setup" && snapshot.setupPhase === "PickCapital";
  const draftIndex = setup ? snapshot.currentDraftIndex : null;
  if (detail !== null && detail.draftIndex !== draftIndex) setDetail(null);
  const revealPending = setup && !preparing && !drawn;
  const drawing = revealPending && !reducedMotion && !interrupted && !readOnly;
  const seats = snapshot.draftOrder.length;

  useEffect(() => {
    if (!revealPending) return;
    if (!drawing || document.hidden) {
      setDrawn(true);
      return;
    }
    const ms = CAPITAL_DRAW.flipMs + (seats - 1) * CAPITAL_DRAW.stepMs + CAPITAL_DRAW.holdMs;
    const finish = () => setDrawn(true);
    const timer = window.setTimeout(finish, ms);
    document.addEventListener("visibilitychange", finish);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", finish);
    };
  }, [revealPending, drawing, seats]);

  // 首画已包含这一拍的候选和触区。绘制时由来源屏隔开，翻签不锁操作。
  const localCapital = setup && !readOnly && interactive ? capital : null;
  // 费用只限制确认，沙盘和右栏都能草选任一候选，比较建城费和差额。
  const candidateKey = localCapital?.options.map(({ tileIndex }) => tileIndex).join(",");
  const selectableTiles = useMemo(
    () => (candidateKey ? new Set(candidateKey.split(",").map(Number)) : undefined),
    [candidateKey],
  );
  const closeInspection = useCallback(() => setInspectionTile(null), []);
  const handleCapital = useCallback(
    (intent: SeatIntent) => {
      const result = act(intent);
      if (result.status === "unavailable") useGameStore.getState().pushHint(result.reason, "error");
    },
    [act],
  );
  const selectedTile = localCapital?.selectedOption?.tileIndex;
  const onTileClick = useCallback(
    (tileIndex: number) => {
      if (preparing) return;
      if (readOnly) {
        setInspectionTile(tileIndex);
      } else if (selectableTiles?.has(tileIndex)) {
        setDetail(null);
        // 从快查点回原候选只关闭查阅。选都面板上再次点同一城才撤回草选。
        handleCapital(
          detail === null && selectedTile === tileIndex
            ? { type: "cancel" }
            : { type: "selectCapital", tileIndex },
        );
      } else if (setup || snapshot.phase === "Playing") {
        setDetail({ tileIndex, draftIndex });
      }
    },
    [
      preparing,
      readOnly,
      selectableTiles,
      detail,
      selectedTile,
      handleCapital,
      setup,
      snapshot.phase,
      draftIndex,
    ],
  );

  const opening: CapitalPickPresentation | null = setup
    ? {
        draftOrder: snapshot.draftOrder,
        draftIndex: snapshot.currentDraftIndex,
        activeSeat: snapshot.currentSetupPlayerIndex,
        drawing,
        decision:
          capital === null
            ? null
            : {
                point: decisionPoint!,
                view: capital,
                interactive,
                onCancel: () => handleCapital({ type: "cancel" }),
                onConfirm: () => handleCapital({ type: "confirm" }),
              },
      }
    : null;
  return {
    opening,
    offeredCapitals: setup ? snapshot.offeredCapitals : null,
    selectableTiles,
    selectedCapitalTile: readOnly ? null : (capital?.selectedOption?.tileIndex ?? null),
    onTileClick,
    tileDetail:
      detail !== null && (setup || snapshot.phase === "Playing")
        ? { tileIndex: detail.tileIndex, onClose: () => setDetail(null) }
        : null,
    inspection:
      (readOnly || keepInspection) && inspectionTile !== null
        ? { tileIndex: inspectionTile, onClose: closeInspection }
        : null,
    closeInspection,
  };
}
