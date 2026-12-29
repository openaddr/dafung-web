// 组件收口：候选和确认共用 Base UI Button，按席选择与沙盘共用意图。
import { useLayoutEffect, type CSSProperties } from "react";
import { Button } from "@base-ui/react/button";
import { capitalSeal } from "@app/components/board/Tile";
import { CAPITAL_DRAW } from "@app/fx/timings";
import { useTapOrLongPress } from "@app/hooks/use-tap-or-long-press";
import { capitalSupplyAmountOf } from "@dafung/core/engine/city-income";
import { INITIAL_CITY_LEVEL } from "@dafung/core/engine/constants";
import { formatMoney } from "@dafung/core/engine/money";
import { playerSealPaint, rgba, Theme } from "@dafung/core/engine/theme";
import type { SeatBoard, SeatCity } from "@dafung/core/protocol/seat-queries";
import type { CapitalOption } from "@dafung/core/protocol/wire";
import { CityPortrait } from "./TileThumb";
import { TargetActionButton } from "./TargetActionButton";
import { CityName } from "./CityLevelsDialog";
import { TESTIDS } from "./testids";
import type { CapitalPickPresentation } from "./useCapitalPick";

interface CapitalPickPanelProps {
  opening: CapitalPickPresentation;
  hidden: boolean;
  seatBoard: SeatBoard;
  candidates: readonly number[];
  onCandidate: (tile: number) => void;
  onDecisionVisibilityChange: (visible: boolean) => void;
}

export function CapitalPickPanel({
  hidden,
  opening,
  seatBoard,
  candidates,
  onCandidate,
  onDecisionVisibilityChange,
}: CapitalPickPanelProps) {
  const { drawing, activeSeat, decision, draftOrder, draftIndex, founding } = opening;
  const actor = seatBoard.seats[activeSeat];
  const option = decision?.view.selectedOption ?? null;
  const comparing = option === null && founding === null;
  const confirm = useTapOrLongPress({ onTap: decision?.onConfirm });
  const previewVisible = !hidden && option !== null;
  useLayoutEffect(() => {
    onDecisionVisibilityChange(previewVisible);
  }, [onDecisionVisibilityChange, previewVisible]);

  return (
    <section className="capital-pick-panel" aria-label="选择都城" hidden={hidden}>
      <div className="capital-pick-opening" data-peek-scroll="">
        <ol
          className="capital-pick-order"
          aria-label="选择都城的顺序"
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
            const { fill, ink } = playerSealPaint(colorIndex);
            return (
              <li
                key={seat}
                aria-current={index === draftIndex ? "step" : undefined}
                data-complete={index < draftIndex || founding?.seat === seat || undefined}
                style={
                  {
                    "--capital-seat": rgba(fill),
                    "--capital-seat-text": rgba(ink),
                    "--capital-draw-delay": `${index * CAPITAL_DRAW.stepMs}ms`,
                  } as CSSProperties
                }
              >
                <span className="capital-pick-seal" data-long={guohao.length > 1 || undefined}>
                  {guohao}
                </span>
                {drawing && <span className="capital-pick-back" aria-hidden="true" />}
              </li>
            );
          })}
        </ol>
        <div className="capital-candidates" role="group" aria-label="候选都城">
          {candidates.map((tile, index) => {
            const city = seatBoard.cities[tile];
            const name = city.tile.name;
            const selected = option?.tileIndex === tile;
            const action = decision === null ? "查看" : selected ? "取消选择" : "选择";
            return (
              <Button
                key={tile}
                type="button"
                data-testid={TESTIDS.capitalCandidate(tile)}
                aria-label={`${action}第${index + 1}座候选城${name}，${Theme.cityTierNames[city.property.tier]}`}
                aria-description={
                  comparing ? `城价 ${formatMoney(city.property.purchasePrice)}` : undefined
                }
                aria-pressed={decision === null ? undefined : selected}
                disabled={decision !== null && !decision.interactive}
                onClick={() => onCandidate(tile)}
              >
                <span className="capital-candidate-name">
                  <span>{capitalSeal(index + 1)}</span>
                  {name}
                </span>
                {comparing && (
                  <span className="capital-candidate-price" aria-hidden="true">
                    <CityPortrait city={city} />
                    <span
                      className={
                        actor.cash < city.property.purchasePrice ? "text-danger" : undefined
                      }
                    >
                      {formatMoney(city.property.purchasePrice)}
                    </span>
                  </span>
                )}
              </Button>
            );
          })}
        </div>
        {option !== null ? (
          <CapitalPreview
            city={seatBoard.cities[option.tileIndex]}
            option={option}
            cash={actor.cash}
          />
        ) : founding !== null ? (
          <p className="capital-pick-hint" role="status">
            <span>
              {seatBoard.seats[founding.seat].guohao} 定都{" "}
              {seatBoard.cities[founding.seal.tileIndex].tile.name}
              <br />
              城价 {formatMoney(founding.cost)} · 余银 {formatMoney(founding.balance)}
            </span>
          </p>
        ) : (
          <span className="sr-only" role="status">
            {decision === null ? `等待${actor.guohao}选择都城` : "请选择候选城池"}
          </span>
        )}
      </div>
      {decision !== null && (
        <footer className="match-card-action-buttons">
          <TargetActionButton
            variant="commit"
            data-testid={TESTIDS.confirmCapitalOk}
            disabled={!decision.view.canConfirm}
            {...confirm}
          >
            {decision.interactive ? "确认建城" : "确认中…"}
          </TargetActionButton>
        </footer>
      )}
    </section>
  );
}

function CapitalPreview({
  city,
  option,
  cash,
}: {
  city: SeatCity;
  option: CapitalOption;
  cash: number;
}) {
  const balance = cash - option.cost;
  return (
    <div className="capital-preview" data-peek-scroll="">
      <div className="city-decision-portrait">
        <CityPortrait city={city} />
        <h2>
          <CityName key={city.tile.index} city={city} candidate />
        </h2>
      </div>
      <dl className="capital-pick-costs" aria-live="polite" aria-atomic="true">
        <div>
          <dt>
            <span className="sr-only">{city.tile.name}</span>城价
          </dt>
          <dd>{formatMoney(option.cost)}</dd>
        </div>
        <div>
          <dt>
            {option.available ? (
              "余银"
            ) : (
              <>
                <span className="sr-only">{option.reason}</span>还差
              </>
            )}
          </dt>
          <dd className={option.available ? "text-attr-cash" : "text-danger"}>
            {formatMoney(option.available ? balance : -balance)}
          </dd>
        </div>
        <div>
          <dt>补给</dt>
          <dd>{formatMoney(capitalSupplyAmountOf(city.property, INITIAL_CITY_LEVEL))}</dd>
        </div>
      </dl>
    </div>
  );
}
