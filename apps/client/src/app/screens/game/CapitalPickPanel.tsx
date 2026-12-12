import { useId, useLayoutEffect, type CSSProperties } from "react";
import { Button } from "@base-ui/react/button";
import { DialogControlIcon } from "@app/components/ui/dialog-controls";
import { CAPITAL_DRAW } from "@app/fx/timings";
import { useTapOrLongPress } from "@app/hooks/use-tap-or-long-press";
import {
  DialogPeekDecision,
  useDialogPeekSurface,
  useDialogStackSlot,
} from "@app/hooks/dialog-stack";
import { capitalSupplyAmountOf } from "@dafung/core/engine/city-income";
import { INITIAL_CITY_LEVEL } from "@dafung/core/engine/constants";
import { formatMoney } from "@dafung/core/engine/money";
import { playerColor, playerSealText, rgba } from "@dafung/core/engine/theme";
import type { SeatBoard, SeatCity } from "@dafung/core/protocol/seat-queries";
import type { CapitalOption } from "@dafung/core/protocol/wire";
import { TileThumb } from "./TileThumb";
import { TESTIDS } from "./testids";
import type { CapitalPickPresentation } from "./useCapitalPick";
import "./capital-pick-panel.css";

interface CapitalPickPanelProps {
  opening: CapitalPickPresentation;
  seatBoard: SeatBoard;
  onDecisionVisibilityChange: (visible: boolean) => void;
}

export function CapitalPickPanel(props: CapitalPickPanelProps) {
  return (
    <DialogPeekDecision.Provider value={props.opening.decision?.point ?? null}>
      <CapitalPickContent {...props} />
    </DialogPeekDecision.Provider>
  );
}

function CapitalPickContent({
  opening,
  seatBoard,
  onDecisionVisibilityChange,
}: CapitalPickPanelProps) {
  const { drawing, activeSeat, decision, draftOrder, draftIndex } = opening;
  const actor = seatBoard.seats[activeSeat];
  const option = decision?.view.selectedOption ?? null;
  const confirm = useTapOrLongPress({ onTap: decision?.onConfirm });
  const cancel = useTapOrLongPress({ onTap: decision?.onCancel });
  const choosing = decision !== null;
  const peek = useDialogPeekSurface(choosing);
  const visible = choosing && !peek.hidden;
  const previewVisible = visible && option !== null;
  useDialogStackSlot(visible, false, peek.minimize);
  const headingId = useId();
  useLayoutEffect(() => {
    onDecisionVisibilityChange(previewVisible);
  }, [onDecisionVisibilityChange, previewVisible]);

  return (
    <section
      ref={peek.element}
      className="capital-pick-panel"
      aria-labelledby={headingId}
      hidden={peek.hidden}
    >
      <div className="capital-pick-body" data-peek-scroll="">
        <h2 id={headingId} aria-live="polite">
          {drawing ? "抽签" : decision === null ? `「${actor.guohao}」正在选择都城` : "选择都城"}
        </h2>
        <ol
          className="capital-pick-order"
          aria-label="选都顺序"
          data-drawing={drawing || undefined}
          style={
            {
              "--capital-draw-places": draftOrder.length,
              "--capital-draw-speed": `${CAPITAL_DRAW.flipMs}ms`,
            } as CSSProperties
          }
        >
          {draftOrder.map((seat, index) => {
            const { colorIndex, guohao } = seatBoard.seats[seat];
            const seal = <span className="capital-pick-seal">{guohao}</span>;
            return (
              <li
                key={seat}
                aria-current={!drawing && index === draftIndex ? "step" : undefined}
                data-complete={!drawing && index < draftIndex ? true : undefined}
                style={
                  {
                    "--capital-seat": rgba(playerColor(colorIndex)),
                    "--capital-seat-text": rgba(playerSealText(colorIndex)),
                    "--capital-draw-delay": `${index * CAPITAL_DRAW.stepMs}ms`,
                  } as CSSProperties
                }
              >
                {drawing ? (
                  <span className="capital-pick-slip">
                    <span className="capital-pick-back" aria-hidden="true" />
                    <span className="capital-pick-face">{seal}</span>
                  </span>
                ) : (
                  seal
                )}
              </li>
            );
          })}
        </ol>
        {decision !== null && option !== null && (
          <CapitalPreview
            city={seatBoard.cities[option.tileIndex]}
            option={option}
            candidates={decision.view.options}
            cash={actor.cash}
          />
        )}
        {option === null && decision !== null && (
          <p className="capital-pick-hint" role="status">
            {decision.interactive ? "请选择候选城池" : "正在确认建城…"}
          </p>
        )}
      </div>
      {decision !== null && (
        <div className="capital-pick-controls">
          {peek.minimize !== undefined && (
            <Button
              type="button"
              className="dialog-control capital-pick-minimize"
              aria-label="最小化选择都城"
              data-testid={TESTIDS.modalMinimize}
              onClick={peek.minimize}
            >
              <DialogControlIcon name="minus" />
            </Button>
          )}
          {option !== null && (
            <>
              <Button
                type="button"
                className="note-btn capital-pick-cancel"
                data-testid={TESTIDS.confirmCapitalCancel}
                {...cancel}
              >
                返回
              </Button>
              <Button
                type="button"
                className="ink-btn capital-pick-confirm"
                data-testid={TESTIDS.confirmCapitalOk}
                disabled={!decision.view.canConfirm}
                {...confirm}
              >
                确认建城
              </Button>
            </>
          )}
        </div>
      )}
    </section>
  );
}

function CapitalPreview({
  city,
  option,
  candidates,
  cash,
}: {
  city: SeatCity;
  option: CapitalOption;
  candidates: readonly CapitalOption[];
  cash: number;
}) {
  const balance = cash - option.cost;
  const index = candidates.findIndex(({ tileIndex }) => tileIndex === option.tileIndex);
  if (index < 0) throw new Error(`选都预览缺少候选城 ${option.tileIndex}`);
  return (
    <>
      <div className="capital-pick-city">
        <TileThumb city={city} pickedCandidateOrder={index + 1} className="capital-pick-thumb" />
        <h3>{city.tile.name}</h3>
      </div>
      <dl className="capital-pick-costs">
        <div>
          <dt>建城费</dt>
          <dd>{formatMoney(option.cost)}</dd>
        </div>
        <div>
          <dt>{option.available ? "建城后现金" : "还差"}</dt>
          <dd className={option.available ? "text-attr-cash" : "text-danger"}>
            {formatMoney(option.available ? balance : -balance)}
          </dd>
        </div>
        <div>
          <dt>都城补给</dt>
          <dd>{formatMoney(capitalSupplyAmountOf(city.property, INITIAL_CITY_LEVEL))}</dd>
        </div>
      </dl>
      {!option.available && <p className="capital-pick-error">{option.reason}</p>}
    </>
  );
}
