import { useCallback, useEffect, useMemo, useState } from "react";
import { usePrefersReducedMotion } from "@app/hooks/use-media-query";
import { useGameStore, type GameSnapshot } from "@app/store/gameStore";
import type {
  CapitalInteractionView,
  SeatIntent,
  SeatIntentResult,
  SeatInteractionView,
} from "@dafung/core/protocol/seat-interaction";

// V27 座次签的翻面与停留节拍，签面和接入选都共用。
export const CAPITAL_DRAW = { flipMs: 420, stepMs: 205, holdMs: 550 } as const;

export interface TileDetailRequest {
  tileIndex: number;
  onClose: () => void;
}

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
}: {
  seatView: SeatInteractionView<GameSnapshot>;
  readOnly: boolean;
  keepInspection: boolean;
  act: (intent: SeatIntent) => SeatIntentResult;
  preparing?: boolean;
}) {
  const { snapshot, capital, interactive, decisionPoint } = seatView;
  const [detailTile, setDetailTile] = useState<number | null>(null);
  const [inspectionTile, setInspectionTile] = useState<number | null>(null);
  // 开板时在可见的首帧播放一次。已经就位的屏从当前局面继续。
  const [drawn, setDrawn] = useState(!preparing);
  const reducedMotion = usePrefersReducedMotion();
  const setup = snapshot.phase === "Setup" && snapshot.setupPhase === "PickCapital";
  const revealPending = setup && !preparing && !drawn;
  const drawing = revealPending && !reducedMotion;
  const seats = snapshot.draftOrder.length;

  useEffect(() => {
    if (!revealPending) return;
    if (reducedMotion) {
      setDrawn(true);
      return;
    }
    const ms = CAPITAL_DRAW.flipMs + (seats - 1) * CAPITAL_DRAW.stepMs + CAPITAL_DRAW.holdMs;
    const finish = window.setTimeout(() => setDrawn(true), ms);
    return () => window.clearTimeout(finish);
  }, [revealPending, reducedMotion, seats]);

  const localCapital = setup && !drawing && !preparing && !readOnly && interactive ? capital : null;
  // 快照可以换引用，候选未变时保留给沙盘的同一集合。
  const availableKey = localCapital?.options
    .filter(({ available }) => available)
    .map(({ tileIndex }) => tileIndex)
    .join(",");
  const selectableTiles = useMemo(
    () => (availableKey ? new Set(availableKey.split(",").map(Number)) : undefined),
    [availableKey],
  );
  const closeInspection = useCallback(() => setInspectionTile(null), []);
  const handleCapital = (intent: SeatIntent) => {
    const result = act(intent);
    if (result.status === "unavailable") useGameStore.getState().pushHint(result.reason, "error");
  };
  const onTileClick = (tileIndex: number) => {
    if (readOnly) {
      setInspectionTile(tileIndex);
    } else if (snapshot.phase === "Playing") {
      setDetailTile(tileIndex);
    } else if (localCapital !== null) {
      if (localCapital.options.some((option) => option.tileIndex === tileIndex)) {
        handleCapital({ type: "selectCapital", tileIndex });
      } else {
        const taken = snapshot.takenCapitalIndices.includes(tileIndex);
        useGameStore
          .getState()
          .pushHint(taken ? "该城已被占据，另择他城" : "只能选择当前候选城", "error");
      }
    }
  };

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
    offeredCapitals: setup && !drawing && !preparing ? snapshot.offeredCapitals : null,
    selectableTiles,
    selectedCapitalTile: readOnly ? null : (capital?.selectedOption?.tileIndex ?? null),
    onTileClick,
    tileDetail:
      detailTile !== null && snapshot.phase === "Playing"
        ? { tileIndex: detailTile, onClose: () => setDetailTile(null) }
        : null,
    inspection:
      (readOnly || keepInspection) && inspectionTile !== null
        ? { tileIndex: inspectionTile, onClose: closeInspection }
        : null,
    closeInspection,
  };
}
