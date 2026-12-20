// 组件收口：候选和确认共用 Base UI Button，按席选择与沙盘共用意图。
import { useLayoutEffect, type CSSProperties } from "react";
import { Button } from "@base-ui/react/button";
import { capitalSeal } from "@app/components/board/Tile";
import { CAPITAL_DRAW } from "@app/fx/timings";
import { useTapOrLongPress } from "@app/hooks/use-tap-or-long-press";
import { INITIAL_CITY_LEVEL } from "@dafung/core/engine/constants";
import { formatMoney } from "@dafung/core/engine/money";
import { playerSealPaint, rgba, Theme } from "@dafung/core/engine/theme";
import type { SeatBoard, SeatCity } from "@dafung/core/protocol/seat-queries";
import type { CapitalOption } from "@dafung/core/protocol/wire";
import { CityLevelsButton } from "./CityLevelsDialog";
import { cityLevelsOf } from "./city-levels";
import { TESTIDS } from "./testids";
import type { CapitalPickPresentation } from "./useCapitalPick";
import "./capital-pick-panel.css";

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
                aria-pressed={decision === null ? undefined : selected}
                disabled={decision !== null && !decision.interactive}
                onClick={() => onCandidate(tile)}
              >
                <span>{capitalSeal(index + 1)}</span>
                {name}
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
            {seatBoard.seats[founding.seat].guohao} 定都{" "}
            {seatBoard.cities[founding.seal.tileIndex].tile.name}
            <br />
            建城费 {formatMoney(founding.cost)} · 余银 {formatMoney(founding.balance)}
          </p>
        ) : (
          <p className="capital-pick-hint" role="status">
            {decision === null
              ? `等待${actor.guohao}选择都城`
              : decision.interactive
                ? "请选择候选城池"
                : "正在确认建城…"}
          </p>
        )}
      </div>
      {decision !== null && (
        <div className="capital-pick-controls">
          <CityLevelsButton
            key={option?.tileIndex}
            city={option === null ? null : seatBoard.cities[option.tileIndex]}
            candidate
          />
          <Button
            type="button"
            className="ink-btn capital-pick-confirm"
            data-testid={TESTIDS.confirmCapitalOk}
            disabled={!decision.view.canConfirm}
            {...confirm}
          >
            确认建城
          </Button>
        </div>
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
  const rows = cityLevelsOf(city.property);
  return (
    <div className="capital-pick-preview">
      <dl className="capital-pick-costs" aria-live="polite" aria-atomic="true">
        <div>
          <dt>
            <span className="sr-only">{city.tile.name}</span>建城费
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
          <dt>{INITIAL_CITY_LEVEL} 级补给</dt>
          <dd>{formatMoney(rows[0].supply)}</dd>
        </div>
      </dl>
      <div className="capital-pick-body" data-peek-scroll="">
        <table aria-label={`${city.tile.name}建为都城后的各级数据，金额单位为两`}>
          <thead>
            <tr>
              <th scope="col">等级</th>
              <th scope="col">防御上限</th>
              <th scope="col">交易加成</th>
              <th scope="col">回都补给</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ level, defense, trade, supply }) => (
              <tr key={level}>
                <th scope="row">{level}</th>
                <td>{defense}</td>
                <td>{trade}</td>
                <td>{supply}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
