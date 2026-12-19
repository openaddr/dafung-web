// 组件收口：交易卡和方式用 Base UI Toggle，操作区沿用对局最小化与按钮。
import { useId, useLayoutEffect, useMemo, useState, type CSSProperties } from "react";
import { Button } from "@base-ui/react/button";
import { Toggle } from "@base-ui/react/toggle";
import { ToggleGroup } from "@base-ui/react/toggle-group";
import { TreasureCardFace } from "@app/components/card/TreasureCardFace";
import { groupHeldTreasures, treasureCatalogEntryOf } from "@app/components/card/treasure-catalog";
import { DialogControlIcon } from "@app/components/ui/dialog-controls";
import { ScrollArea } from "@app/components/ui/scroll-area";
import { useFxStore } from "@app/fx/fxStore";
import { sameMarchArrival, type ArrivalContext } from "@app/fx/presentation";
import {
  DialogPeekDecision,
  DialogPeekInspection,
  useDialogPeekSurface,
  useDialogStackSlot,
} from "@app/hooks/dialog-stack";
import { useLongPress } from "@app/hooks/use-long-press";
import { useTapOrLongPress } from "@app/hooks/use-tap-or-long-press";
import { defenseAfterUpgrade } from "@dafung/core/engine/defense";
import { formatMoney } from "@dafung/core/engine/money";
import { playerColor, playerSealText, rgba } from "@dafung/core/engine/theme";
import type { SeatInteractionView } from "@dafung/core/protocol/seat-interaction";
import type { BoardSeat, SeatCity } from "@dafung/core/protocol/seat-queries";
import type { SeatSnapshot } from "@dafung/core/protocol/seat-record";
import type { TreasureTradeIntent } from "@dafung/core/room/treasure-decisions";
import { BroadcastStatus } from "./BroadcastLine";
import { CityLevelsButton } from "./CityLevelsDialog";
import { tradePremiumText } from "./city-levels";
import { MarchProgress, marchArrivalVerb } from "./MarchPanel";
import { PileShell } from "./PileModal";
import { TESTIDS } from "./testids";
import "./treasure-trade-panel.css";

type TradeView = NonNullable<SeatInteractionView<SeatSnapshot>["treasure"]>;
type TradeMode = NonNullable<TradeView["mode"]>;
type TradeVisitor = Pick<BoardSeat, "guohao" | "colorIndex">;

interface TreasureTradePanelProps {
  point: string;
  city: SeatCity;
  visitor: TradeVisitor;
  view: TradeView;
  open: boolean;
  interactive: boolean;
  onIntent: (intent: TreasureTradeIntent | { type: "confirm" | "cancel" }) => void;
  onDecisionVisibilityChange: (visible: boolean) => void;
}

const MODE_LABEL: Record<TradeMode, string> = { fair: "公道买卖", premium: "坐地起价" };

function tradeOwner({ owner, tile }: SeatCity): NonNullable<SeatCity["owner"]> {
  if (owner === null) throw new Error(`珍宝交易缺少「${tile.name}」的城主`);
  return owner;
}

export function TreasureTradePanel(props: TreasureTradePanelProps) {
  return (
    <DialogPeekDecision.Provider value={props.point}>
      <TreasureTradeContent {...props} />
    </DialogPeekDecision.Provider>
  );
}

function TreasureTradeContent({
  city,
  visitor,
  view,
  open,
  interactive,
  onIntent,
  onDecisionVisibilityChange,
}: TreasureTradePanelProps) {
  const { decision, mode, selectedTreasure } = view;
  const press = useLongPress();
  const [readingId, setReadingId] = useState<string | null>(null);
  const reading = decision.candidates.find(({ id }) => id === readingId);
  const closeReading = () => setReadingId(null);
  const confirm = useTapOrLongPress({ onTap: () => onIntent({ type: "confirm" }) });
  const skip = useTapOrLongPress({
    onTap: () => onIntent({ type: "chooseTreasureMode", mode: "skip" }),
  });
  const peek = useDialogPeekSurface(true);
  const visible = open && !peek.hidden;
  const enabled = visible && interactive;
  const headingId = useId();
  useDialogStackSlot(
    visible,
    false,
    enabled && (mode !== null || selectedTreasure !== null)
      ? () => onIntent({ type: "cancel" })
      : peek.minimize,
  );
  useLayoutEffect(() => {
    onDecisionVisibilityChange(visible);
  }, [onDecisionVisibilityChange, visible]);

  const groups = useMemo(() => groupHeldTreasures(decision.candidates), [decision.candidates]);
  const selectedGroup =
    selectedTreasure === null ? null : treasureCatalogEntryOf(selectedTreasure.id).id;
  const price =
    selectedTreasure === null || mode === null
      ? null
      : mode === "fair"
        ? selectedTreasure.guidePrice
        : selectedTreasure.premiumPrice;
  const owner = tradeOwner(city);
  const { tile } = city;
  const nextLevel = owner.level + 1;
  const upgrade = decision.fairUpgradesCity ? defenseAfterUpgrade(owner.defense, nextLevel) : null;
  const current = `${owner.level} 级 · 防御 ${owner.defense}/${owner.fullDefense}`;
  const fairResult =
    upgrade === null
      ? "已满级"
      : `升至 ${nextLevel} 级 · 防御 ${upgrade.defense}/${upgrade.fullDefense}`;

  return (
    <section
      ref={peek.element}
      className="treasure-trade-panel"
      aria-labelledby={headingId}
      data-testid={TESTIDS.treasureTrade}
      hidden={!visible}
    >
      <TradeHeading id={headingId} cityName={tile.name} visitor={visitor} />
      <ScrollArea className="treasure-trade-shelf">
        <ToggleGroup
          className="treasure-trade-cards"
          aria-label="选择交易珍宝"
          value={selectedGroup === null ? [] : [selectedGroup]}
          disabled={!enabled}
          onValueChange={([id]) => {
            if (id === undefined) return;
            const group = groups.find((entry) => entry.id === id);
            if (group === undefined) throw new Error(`珍宝交易缺少所选珍宝 ${id}`);
            onIntent({ type: "selectTreasure", treasureId: group.treasure.id });
          }}
        >
          {groups.map(({ id, treasure, quantity }) => (
            <Toggle
              key={id}
              value={id}
              className="treasure-trade-card"
              aria-label={`${treasure.name}，${treasure.level} 级，${quantity} 件`}
              aria-description="点选一件，长按比较两种报价"
              data-testid={TESTIDS.treasureTradeItem(treasure.id)}
              data-tap-target=""
              onPointerDown={(event) => press.start(event, () => setReadingId(treasure.id))}
              onPointerMove={press.move}
              onPointerUp={press.end}
              onPointerCancel={press.end}
              onPointerLeave={press.end}
              onContextMenu={(event) => event.preventDefault()}
              onClick={(event) => {
                if (press.consumeClick(event)) event.preventBaseUIHandler();
              }}
            >
              <TreasureCardFace treasure={treasure} quantity={quantity} />
            </Toggle>
          ))}
        </ToggleGroup>
      </ScrollArea>
      <footer className="treasure-trade-footer">
        <div className="treasure-trade-pricing">
          <ToggleGroup<TradeMode>
            className="treasure-trade-modes"
            aria-label="交易方式"
            value={mode === null ? [] : [mode]}
            disabled={!enabled}
            onValueChange={([next]) => {
              if (next !== undefined) onIntent({ type: "chooseTreasureMode", mode: next });
            }}
          >
            {decision.modes.map((option) =>
              option === "skip" ? null : (
                <Toggle
                  key={option}
                  value={option}
                  className="note-btn"
                  data-testid={TESTIDS.treasureTradeMode(option)}
                >
                  {MODE_LABEL[option]}
                </Toggle>
              ),
            )}
          </ToggleGroup>
          <CityLevelsButton city={city} label="各级" />
        </div>
        <output className="treasure-trade-quote" aria-live="polite">
          <span>
            {current}
            <span>
              {mode === "fair" ? fairResult : mode === "premium" ? "不升级" : "长按珍宝比较报价"}
            </span>
          </span>
          {price !== null && (
            <span className="treasure-trade-income">
              预计收入
              <strong>+{formatMoney(price)}</strong>
            </span>
          )}
        </output>
        <div className="treasure-trade-actions">
          {peek.minimize !== undefined && (
            <Button
              type="button"
              className="dialog-control treasure-trade-minimize"
              aria-label="最小化珍宝交易"
              data-testid={TESTIDS.modalMinimize}
              onClick={peek.minimize}
            >
              <DialogControlIcon name="minus" />
            </Button>
          )}
          {decision.modes.includes("skip") && (
            <Button
              type="button"
              className="note-btn"
              data-testid={TESTIDS.treasureTradeSkip}
              aria-description="保留珍宝，结束交涉"
              disabled={!enabled}
              {...skip}
            >
              不交易
            </Button>
          )}
          <Button
            type="button"
            className="ink-btn"
            data-testid={TESTIDS.treasureTradeConfirm}
            disabled={!enabled || !view.canConfirm}
            {...confirm}
          >
            成交
          </Button>
        </div>
      </footer>
      {reading !== undefined && (
        <DialogPeekInspection.Provider value={closeReading}>
          <PileShell
            title={reading.name}
            seal="宝"
            sub={`${tile.name} · ${current}`}
            testid={TESTIDS.treasureTradeReading}
            onClose={closeReading}
          >
            <div className="flex items-center justify-center gap-5 py-3 font-wenkai">
              <TreasureCardFace treasure={reading} size="detail" />
              <div className="grid max-w-xs gap-2 text-sm">
                <div>
                  <p>公道买卖 · 指导价 {formatMoney(reading.guidePrice)}</p>
                  <p className="text-paper-dim">{fairResult}</p>
                </div>
                <div>
                  <p>坐地起价 · {formatMoney(reading.premiumPrice)}</p>
                  <p className="text-paper-dim">
                    本级加成 {tradePremiumText(owner.trade)} · 不升级
                  </p>
                </div>
                <p>访客付清后交货收款</p>
                {reading.desc && <p className="text-paper-dim">{reading.desc}</p>}
              </div>
            </div>
          </PileShell>
        </DialogPeekInspection.Provider>
      )}
    </section>
  );
}

export function TreasureTradeWaiting({
  city,
  visitor,
  landing,
  debt,
}: {
  city: SeatCity;
  visitor: BoardSeat;
  landing: ArrivalContext;
  debt: SeatSnapshot["pendingDebt"];
}) {
  const owner = tradeOwner(city);
  const moving = useFxStore(({ marching }) => marching.has(visitor.id));
  const readout = useFxStore(({ marchReadout, marchArrival }) => {
    // 等待答复可能长于落点提示。只保留这次来访的读数，不借用上一席的行军。
    if (marchArrival?.stage === "arrived" && sameMarchArrival(marchArrival, landing))
      return marchArrival;
    if (
      marchArrival?.stage === "restored" &&
      marchArrival.progress &&
      sameMarchArrival(marchArrival.progress, landing)
    )
      return marchArrival.progress;
    if (
      marchReadout?.stage === "moving" &&
      marchReadout.seat === landing.seat &&
      marchReadout.turn === landing.turn
    )
      return marchReadout;
    return null;
  });
  const verb = readout?.stage === "arrived" ? marchArrivalVerb(readout) : moving ? "前往" : "到达";
  return (
    <BroadcastStatus
      seat={visitor}
      title={`${verb}${city.tile.name}`}
      secondary={
        debt === null ? (
          `交易待「${owner.guohao}」答复`
        ) : (
          <span className="treasure-trade-debt">
            <span>
              待付款 · 向{owner.guohao}支付 {formatMoney(debt.amount)}
            </span>
            <span>{treasureCatalogEntryOf(debt.reservedTreasureId!).name}托管中</span>
            <span>
              现银 {formatMoney(visitor.cash)} · 缺口 {formatMoney(debt.amount - visitor.cash)}
            </span>
          </span>
        )
      }
      figure={readout === null ? null : <MarchProgress readout={readout} />}
      testId={TESTIDS.treasureTradeWaiting}
    />
  );
}

function TradeHeading({
  id,
  cityName,
  visitor,
}: {
  id: string;
  cityName: string;
  visitor: TradeVisitor;
}) {
  const sealColors = {
    "--trade-seat": rgba(playerColor(visitor.colorIndex)),
    "--trade-seat-text": rgba(playerSealText(visitor.colorIndex)),
  } as CSSProperties;
  return (
    <header className="treasure-trade-heading">
      <h2 id={id}>珍宝交易</h2>
      <span className="treasure-trade-location">
        <span
          className="treasure-trade-seal"
          style={sealColors}
          aria-label={`访客 ${visitor.guohao}`}
        >
          {visitor.guohao}
        </span>
        至{cityName}
      </span>
    </header>
  );
}
