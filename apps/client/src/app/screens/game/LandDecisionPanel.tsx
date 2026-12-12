// 组件收口：右栏原位抉择，复用 Base UI 按钮、折叠和对局弹层返回栈。
import { useId, useLayoutEffect } from "react";
import { Button } from "@base-ui/react/button";
import { Collapsible } from "@base-ui/react/collapsible";
import { cityBuildingBox } from "@app/components/board/city-art";
import { Building } from "@app/components/board/tile-building";
import { DialogControlIcon } from "@app/components/ui/dialog-controls";
import {
  DialogPeekDecision,
  useDialogPeekSurface,
  useDialogStackSlot,
} from "@app/hooks/dialog-stack";
import { useTapOrLongPress } from "@app/hooks/use-tap-or-long-press";
import { INITIAL_CITY_LEVEL } from "@dafung/core/engine/constants";
import { defenseAfterUpgrade } from "@dafung/core/engine/defense";
import { cityTradeTermsOf, sellValueOf } from "@dafung/core/engine/economy";
import { formatMoney } from "@dafung/core/engine/money";
import type { SeatBoard, SeatCity } from "@dafung/core/protocol/seat-queries";
import type { DecisionOptions, LandDecisionCommand } from "@dafung/core/protocol/wire";
import { AffordRow } from "./scroll/AffordRow";
import { ValueTable } from "./scroll/ValueTable";
import { TESTIDS } from "./testids";
import { TileThumb } from "./TileThumb";
import "./land-decision-panel.css";

const purchaseBuildingBox = cityBuildingBox(null);
const purchaseBuildingViewBox = [
  purchaseBuildingBox.x,
  purchaseBuildingBox.y,
  purchaseBuildingBox.width,
  purchaseBuildingBox.height,
].join(" ");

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
  const confirmPress = useTapOrLongPress({ onTap: () => onChoose(command) });
  const skipPress = useTapOrLongPress({ onTap: () => onChoose("endDecision") });
  const apply = options.find((option) => option.command === command);
  const skip = options.find((option) => option.command === "endDecision");
  if (apply === undefined || skip === undefined) throw new Error("城池抉择：缺少权威选项");
  if (buying && city.owner !== null) throw new Error("购地抉择：落点已有城主");
  const upgradeOwner = buying ? null : city.owner;
  if (!buying && upgradeOwner?.seat !== actor) throw new Error("城防升级：城主与抉择席不一致");
  const nextLevel = buying
    ? INITIAL_CITY_LEVEL
    : apply.available && upgradeOwner !== null
      ? upgradeOwner.level + 1
      : undefined;
  const label = buying ? "购地" : "城防升级";

  return (
    <section
      ref={peek.element}
      className="land-decision-panel"
      data-testid={TESTIDS.landDecision}
      aria-labelledby={headingId}
      hidden={peek.hidden}
    >
      <header className="land-decision-heading">
        {buying && (
          <svg
            className="land-decision-city-icon"
            aria-hidden="true"
            viewBox={purchaseBuildingViewBox}
          >
            <Building tier={city.property.tier} ownerColorIndex={null} />
          </svg>
        )}
        <div>
          <p>
            {label}
            {!buying && " · 保留当前防御，不超过新上限"}
          </p>
          <h2 id={headingId}>{city.tile.name}</h2>
        </div>
      </header>
      <div className="land-decision-body" data-peek-scroll="">
        {buying ? (
          <div className="land-decision-purchase">
            <AffordRow cash={seatBoard.seats[actor].cash} cost={apply.cost} income={city.income} />
          </div>
        ) : (
          upgradeOwner !== null &&
          nextLevel !== undefined && (
            <UpgradeComparison city={city} owner={upgradeOwner} nextLevel={nextLevel} />
          )
        )}
        {!apply.available && <p className="land-decision-rejection">{apply.reason}</p>}
        <Collapsible.Root
          className="land-decision-values"
          onOpenChange={(open) => {
            if (open) onInspect();
          }}
        >
          <Collapsible.Trigger className="note-btn">各级数据</Collapsible.Trigger>
          <Collapsible.Panel>
            <ValueTable
              property={city.property}
              second={city.capital !== null ? "supply" : "sell"}
              highlight={
                nextLevel === undefined
                  ? undefined
                  : { level: nextLevel, label: buying ? "购入档" : "升级后" }
              }
            />
          </Collapsible.Panel>
        </Collapsible.Root>
      </div>
      <footer className="land-decision-controls">
        {peek.minimize !== undefined && (
          <Button
            type="button"
            className="dialog-control land-decision-minimize"
            aria-label={`最小化${label}`}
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
          {...skipPress}
        >
          {skip.label}
        </Button>
        <Button
          type="button"
          className="ink-btn"
          data-testid={TESTIDS.actionButton(buying ? "buy" : "upgrade")}
          disabled={!interactive || !apply.available}
          {...confirmPress}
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
  nextLevel,
}: {
  city: SeatCity;
  owner: NonNullable<SeatCity["owner"]>;
  nextLevel: number;
}) {
  const next = defenseAfterUpgrade(owner.defense, nextLevel);
  const nextTrade = cityTradeTermsOf(city.property, nextLevel);
  return (
    <>
      <div className="land-decision-comparison">
        <figure>
          <TileThumb city={city} className="land-decision-thumb" />
          <figcaption>
            {owner.level} 级 · 防御 {owner.defense}/{owner.fullDefense}
          </figcaption>
        </figure>
        <span className="land-decision-arrow" aria-label="升级为">
          →
        </span>
        <figure>
          <TileThumb
            city={{
              ...city,
              owner: { ...owner, level: nextLevel, ...next, burning: null },
            }}
            className="land-decision-thumb"
          />
          <figcaption>
            {nextLevel} 级 · 防御 {next.defense}/{next.fullDefense}
          </figcaption>
        </figure>
      </div>
      <dl className="land-decision-numbers">
        <div>
          <dt>交易加成</dt>
          <dd>
            ×{owner.trade.multiplier} +{owner.trade.addition} → ×{nextTrade.multiplier} +
            {formatMoney(nextTrade.addition)}
          </dd>
        </div>
        {city.capital === null && (
          <div>
            <dt>变卖价</dt>
            <dd>
              {owner.sellValue} → {formatMoney(sellValueOf(city.property, nextLevel))}
            </dd>
          </div>
        )}
      </dl>
    </>
  );
}
