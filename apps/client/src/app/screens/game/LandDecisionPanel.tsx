// 组件收口：右栏原位抉择，复用 Base UI 按钮、城池详情和对局弹层返回栈。
import { useId, useLayoutEffect } from "react";
import { Button } from "@base-ui/react/button";
import { DialogControlIcon } from "@app/components/ui/dialog-controls";
import {
  DialogPeekDecision,
  useDialogPeekSurface,
  useDialogStackSlot,
} from "@app/hooks/dialog-stack";
import { useButtonTouch } from "@app/hooks/use-button-touch";
import { INITIAL_CITY_LEVEL } from "@dafung/core/engine/constants";
import { defenseAfterUpgrade } from "@dafung/core/engine/defense";
import { formatMoney } from "@dafung/core/engine/money";
import { Theme } from "@dafung/core/engine/theme";
import type { SeatBoard, SeatCity } from "@dafung/core/protocol/seat-queries";
import type { DecisionOptions, LandDecisionCommand } from "@dafung/core/protocol/wire";
import { AffordRow } from "./scroll/AffordRow";
import { CityLevelsButton } from "./CityLevelsDialog";
import { cityLevelsOf } from "./city-levels";
import { TESTIDS } from "./testids";
import { CityPortrait, TileThumb } from "./TileThumb";
import "./land-decision-panel.css";

interface LandDecisionPanelProps {
  point: string;
  decision: Extract<DecisionOptions, { kind: "landDecision" }>;
  seatBoard: SeatBoard;
  actor: number;
  interactive: boolean;
  onInspect: () => void;
  onChoose: (command: LandDecisionCommand["type"]) => void;
  onDecisionVisibilityChange: (visible: boolean) => void;
}

export function LandDecisionPanel(props: LandDecisionPanelProps) {
  return (
    <DialogPeekDecision.Provider value={props.point}>
      <LandDecisionContent {...props} />
    </DialogPeekDecision.Provider>
  );
}

function LandDecisionContent({
  point,
  decision: { landing, options },
  seatBoard,
  actor,
  interactive,
  onInspect,
  onChoose,
  onDecisionVisibilityChange,
}: LandDecisionPanelProps) {
  const peek = useDialogPeekSurface(true);
  const headingId = useId();
  useDialogStackSlot(!peek.hidden, false, peek.minimize);
  useLayoutEffect(() => {
    onDecisionVisibilityChange(!peek.hidden && interactive);
  }, [onDecisionVisibilityChange, peek.hidden, interactive]);

  const city = seatBoard.cities[landing.tileIndex];
  if (city?.property.id !== landing.propertyId) {
    throw new Error(`城池抉择：落点与权威城池 ${landing.propertyId} 不一致`);
  }
  const buying = landing.kind === "PropertyAvailable";
  const command = buying ? "buyProperty" : "upgradeProperty";
  const touch = useButtonTouch(interactive && !peek.hidden ? point : null);
  const apply = options.find((option) => option.command === command);
  const skip = options.find((option) => option.command === "endDecision");
  if (apply === undefined || skip === undefined) throw new Error("城池抉择：缺少权威选项");
  if (buying && city.owner !== null) throw new Error("购地抉择：落点已有城主");
  const upgradeOwner = buying ? null : city.owner;
  if (!buying && upgradeOwner?.seat !== actor) throw new Error("城防升级：城主与抉择席不一致");

  return (
    <section
      ref={peek.element}
      className="land-decision-panel"
      data-testid={TESTIDS.landDecision}
      aria-labelledby={headingId}
      hidden={peek.hidden}
    >
      <header className="land-decision-heading">
        {buying && <CityPortrait city={city} className="land-decision-city-icon" />}
        <div>
          <p>
            {buying ? `${Theme.cityTierNames[city.property.tier]} · 无主` : "免费升级 · 不恢复防御"}
          </p>
          <h2 id={headingId}>{city.tile.name}</h2>
        </div>
        <CityLevelsButton city={city} onInspect={onInspect} label="各级数据" />
      </header>
      <div className="land-decision-body" data-peek-scroll="">
        {buying ? (
          <AffordRow cash={seatBoard.seats[actor].cash} cost={apply.cost} income={city.income} />
        ) : (
          upgradeOwner !== null &&
          apply.available && <UpgradeComparison city={city} owner={upgradeOwner} />
        )}
        {!apply.available && <p className="land-decision-rejection">{apply.reason}</p>}
      </div>
      <footer className="land-decision-controls">
        {peek.minimize !== undefined && (
          <Button
            type="button"
            className="dialog-control land-decision-minimize"
            aria-label={`最小化${apply.label}`}
            data-testid={TESTIDS.modalMinimize}
            onClick={peek.minimize}
          >
            <DialogControlIcon name="minus" />
          </Button>
        )}
        <Button
          type="button"
          className="note-btn"
          data-testid={TESTIDS.actionButton("skip")}
          disabled={!interactive || !skip.available}
          {...touch}
          onClick={() => onChoose("endDecision")}
        >
          {skip.label}
        </Button>
        <Button
          type="button"
          className="ink-btn"
          data-testid={TESTIDS.actionButton(buying ? "buy" : "upgrade")}
          disabled={!interactive || !apply.available}
          {...touch}
          onClick={() => onChoose(command)}
        >
          {apply.label}
        </Button>
      </footer>
    </section>
  );
}

function UpgradeComparison({
  city,
  owner,
}: {
  city: SeatCity;
  owner: NonNullable<SeatCity["owner"]>;
}) {
  const rows = cityLevelsOf(city.property);
  const index = owner.level - INITIAL_CITY_LEVEL;
  const current = rows[index];
  const next = rows[index + 1];
  const { defense } = defenseAfterUpgrade(owner.defense, next.level);
  return (
    <table className="land-decision-comparison" aria-label={`${city.tile.name}升级前后`}>
      <thead>
        <tr>
          <th scope="col">等级</th>
          <th scope="col">
            <TileThumb city={city} className="land-decision-thumb" />
            当前 {current.level} 级
          </th>
          <th scope="col">
            <TileThumb
              city={{ ...city, owner: { ...owner, level: next.level, defense, burning: null } }}
              className="land-decision-thumb"
            />
            升至 {next.level} 级
          </th>
        </tr>
      </thead>
      <tbody>
        <tr>
          <th scope="row">防御</th>
          <td>
            {owner.defense}/{current.defense}
          </td>
          <td>
            {defense}/{next.defense}
          </td>
        </tr>
        {owner.shield !== undefined && (
          <tr>
            <th scope="row">护盾</th>
            <td>{owner.shield.points}</td>
            <td>{owner.shield.points}</td>
          </tr>
        )}
        <tr>
          <th scope="row">交易加成</th>
          <td>{current.trade}</td>
          <td>{next.trade}</td>
        </tr>
        <tr>
          <th scope="row">守城收益</th>
          <td>{formatMoney(current.income)}</td>
          <td>{formatMoney(next.income)}</td>
        </tr>
        <tr>
          <th scope="row">变卖价</th>
          <td>{formatMoney(current.sale)}</td>
          <td>{formatMoney(next.sale)}</td>
        </tr>
      </tbody>
    </table>
  );
}
