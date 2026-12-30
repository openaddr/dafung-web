// 组件收口：右栏原位抉择，复用 Base UI 按钮、城池详情和对局弹层返回栈。
import { useId, useLayoutEffect } from "react";
import { TargetActionButton } from "./TargetActionButton";
import {
  DialogPeekDecision,
  useDialogPeekSurface,
  useDialogStackSlot,
} from "@app/hooks/dialog-stack";
import { useButtonTouch } from "@app/hooks/use-button-touch";
import type { ActionProgress } from "@app/fx/presentation";
import type { PublicActionGroup } from "@app/fx/public-actions";
import { shieldPointsOf } from "@dafung/core/engine/city-shield";
import { INITIAL_CITY_LEVEL } from "@dafung/core/engine/constants";
import { defenseAfterUpgrade, fullDefenseOf } from "@dafung/core/engine/defense";
import { formatMoney } from "@dafung/core/engine/money";
import { Theme } from "@dafung/core/engine/theme";
import type { SeatBoard, SeatCity } from "@dafung/core/protocol/seat-queries";
import type { DecisionOptions, LandDecisionCommand } from "@dafung/core/protocol/wire";
import { AffordRow } from "./scroll/AffordRow";
import { BroadcastStatus } from "./BroadcastLine";
import { CityName } from "./CityLevelsDialog";
import { upgradeSummary } from "./CitySettlementPanel";
import { cityLevelsOf } from "./city-levels";
import { TESTIDS } from "./testids";
import { CityPortrait } from "./TileThumb";

/** 换席和起步不撤回进驻结果。同城变化或下一次实际落地时交还上沿。 */
export function landReceipt(
  groups: readonly PublicActionGroup[],
  progress: ActionProgress | null,
  board: SeatBoard,
  movingTurn: number | undefined,
) {
  const changed = new Set<number>();
  for (const group of groups) {
    if (group.kind !== "turn") continue;
    for (const action of group.actions) {
      if (progress && action.id > progress.actionId) continue;
      if (action.source.kind === "march") {
        if (group.turn !== movingTurn) return null;
        continue;
      }
      if (action.source.kind === "trade") return null;
      if (action.source.kind !== "settlement") {
        for (const entry of action.receipts)
          if (entry.kind === "city") changed.add(entry.tileIndex);
        continue;
      }
      const { purchase } = action;
      const row = action.receipts.find((entry) => entry.kind === "city");
      if (!row) continue;
      const { holding, tileIndex } = row;
      if (!holding || row.origin || changed.has(tileIndex)) return null;
      const upgrade = upgradeSummary(row, board);
      if (upgrade) return <BroadcastStatus {...upgrade} />;
      if (!purchase) return null;
      const name = board.cities[tileIndex].tile.name;
      const seat = board.seats[holding.seat];
      const reward = row.cash.find((payment) => payment.kind === "expansion");
      const balance =
        reward === undefined ? purchase.cashBefore - purchase.price : reward.cashAfter;
      return (
        <BroadcastStatus
          seat={seat}
          title={`购得${name} · ${holding.level} 级`}
          figure={`−${formatMoney(purchase.price)}`}
          figureColor="text-danger"
          secondary={`${reward === undefined ? `防御 ${holding.defense}` : `开疆拓土 +${formatMoney(reward.amount)}`} · 余银 ${formatMoney(balance)}`}
        />
      );
    }
  }
  return null;
}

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
  decision: { landing, options, expansionCash },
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
  const cash = seatBoard.seats[actor].cash;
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
      <div className="land-decision-body" data-peek-scroll="">
        <header className="city-decision-portrait">
          <CityPortrait city={city} />
          <div>
            <p>{Theme.cityTierNames[city.property.tier]}</p>
            <h2 id={headingId}>
              <CityName city={city} onInspect={onInspect} />
            </h2>
            <p>
              {buying
                ? `${INITIAL_CITY_LEVEL} 级 · 防御 ${fullDefenseOf(INITIAL_CITY_LEVEL)}`
                : "免费"}
            </p>
          </div>
        </header>
        {buying ? (
          <AffordRow
            cash={cash}
            cost={apply.cost}
            expansionCash={expansionCash}
            income={city.income}
          />
        ) : (
          upgradeOwner !== null &&
          apply.available && <UpgradeComparison city={city} owner={upgradeOwner} />
        )}
        {!apply.available && (!buying || cash >= apply.cost) && (
          <p className="land-decision-rejection">{apply.reason}</p>
        )}
      </div>
      <footer className="match-card-action-buttons match-decision-actions">
        <TargetActionButton
          data-testid={TESTIDS.actionButton("skip")}
          disabled={!interactive || !skip.available}
          {...touch}
          onClick={() => onChoose("endDecision")}
        >
          {skip.label}
        </TargetActionButton>
        <TargetActionButton
          variant="commit"
          data-testid={TESTIDS.actionButton(buying ? "buy" : "upgrade")}
          aria-description={apply.available ? undefined : apply.reason}
          disabled={!interactive || !apply.available}
          {...touch}
          onClick={() => onChoose(command)}
        >
          {apply.label}
        </TargetActionButton>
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
  const shield = shieldPointsOf(owner.shield);
  return (
    <table className="land-decision-comparison" aria-label={`${city.tile.name}升级前后`}>
      <thead>
        <tr>
          <th scope="col">等级</th>
          <th scope="col">
            <span className="sr-only">当前</span>
            {current.level} 级
          </th>
          <th scope="col">
            <span className="land-upgrade-arrow" aria-hidden="true">
              →
            </span>
            <span className="sr-only">升至</span>
            {next.level} 级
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
        {shield > 0 && (
          <tr>
            <th scope="row">护盾</th>
            <td colSpan={2}>{shield}</td>
          </tr>
        )}
        <tr>
          <th scope="row">守城收益</th>
          <td>{formatMoney(current.income)}</td>
          <td>{formatMoney(next.income)}</td>
        </tr>
        <tr>
          <th scope="row">交易加成</th>
          {current.trade === next.trade ? (
            <td colSpan={2}>{current.trade}</td>
          ) : (
            <>
              <td>{current.trade}</td>
              <td>{next.trade}</td>
            </>
          )}
        </tr>
      </tbody>
    </table>
  );
}
