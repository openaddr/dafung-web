// 组件收口：交易卡和方式用 Base UI Toggle，操作区沿用对局最小化与按钮。
import { useEffect, useId, useLayoutEffect, useMemo, useRef, type CSSProperties } from "react";
import { Button } from "@base-ui/react/button";
import { Toggle } from "@base-ui/react/toggle";
import { ToggleGroup } from "@base-ui/react/toggle-group";
import { TreasureCardFace } from "@app/components/card/TreasureCardFace";
import { treasureArtId } from "@app/components/card/treasure-art";
import { DialogControlIcon } from "@app/components/ui/dialog-controls";
import { ScrollArea } from "@app/components/ui/scroll-area";
import { getAudio } from "@app/fx/audio";
import {
  DialogPeekDecision,
  useDialogPeekSurface,
  useDialogStackSlot,
} from "@app/hooks/dialog-stack";
import { formatMoney } from "@dafung/core/engine/money";
import { playerColor, playerSealText, rgba } from "@dafung/core/engine/theme";
import type { SeatInteractionView } from "@dafung/core/protocol/seat-interaction";
import type { BoardSeat, SeatCity } from "@dafung/core/protocol/seat-queries";
import type { SeatSnapshot } from "@dafung/core/protocol/seat-record";
import type {
  TreasureTradeCandidate,
  TreasureTradeIntent,
} from "@dafung/core/room/treasure-decisions";
import { TileThumb } from "./TileThumb";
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
  onIntent: (intent: TreasureTradeIntent | { type: "confirm" }) => void;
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
  const peek = useDialogPeekSurface(true);
  const visible = open && !peek.hidden;
  const enabled = visible && interactive;
  const headingId = useId();
  const announced = useRef(false);
  useDialogStackSlot(visible, false, peek.minimize);
  useLayoutEffect(() => {
    onDecisionVisibilityChange(visible);
  }, [onDecisionVisibilityChange, visible]);
  useEffect(() => {
    if (!visible || announced.current) return;
    announced.current = true;
    getAudio().play("scrollOpen");
  }, [visible]);

  const groups = useMemo(() => {
    const byId = new Map<string, { treasure: TreasureTradeCandidate; quantity: number }>();
    for (const treasure of decision.candidates) {
      const id = treasureArtId(treasure.id);
      const group = byId.get(id);
      if (group === undefined) byId.set(id, { treasure, quantity: 1 });
      else group.quantity++;
    }
    return byId;
  }, [decision.candidates]);
  const selectedGroup = selectedTreasure === null ? null : treasureArtId(selectedTreasure.id);
  const price =
    selectedTreasure === null || mode === null
      ? null
      : mode === "fair"
        ? selectedTreasure.guidePrice
        : selectedTreasure.premiumPrice;
  const owner = tradeOwner(city);
  const { tile } = city;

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
            const group = groups.get(id);
            if (group === undefined) throw new Error(`珍宝交易缺少所选珍宝 ${id}`);
            onIntent({ type: "selectTreasure", treasureId: group.treasure.id });
            getAudio().play("jinnangSelect");
          }}
        >
          {Array.from(groups, ([id, { treasure, quantity }]) => (
            <Toggle
              key={id}
              value={id}
              className="treasure-trade-card"
              data-testid={TESTIDS.treasureTradeItem(treasure.id)}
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
          <output className="treasure-trade-quote" aria-live="polite">
            {price !== null && (
              <>
                <span>
                  {mode === "fair" && decision.fairUpgradesCity
                    ? `成交后 · [${tile.name}]升至 ${owner.level + 1} 级`
                    : "成交后"}
                </span>
                <strong>
                  {owner.guohao} +{formatMoney(price)}
                </strong>
              </>
            )}
          </output>
        </div>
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
              disabled={!enabled}
              onClick={() => onIntent({ type: "chooseTreasureMode", mode: "skip" })}
            >
              不交易
            </Button>
          )}
          <Button
            type="button"
            className="ink-btn"
            data-testid={TESTIDS.treasureTradeConfirm}
            disabled={!enabled || !view.canConfirm}
            onClick={() => onIntent({ type: "confirm" })}
          >
            成交
          </Button>
        </div>
      </footer>
    </section>
  );
}

export function TreasureTradeWaiting({ city, visitor }: { city: SeatCity; visitor: TradeVisitor }) {
  const headingId = useId();
  const owner = tradeOwner(city);
  return (
    <section
      className="treasure-trade-waiting"
      aria-labelledby={headingId}
      data-testid={TESTIDS.treasureTradeWaiting}
    >
      <TradeHeading id={headingId} cityName={city.tile.name} visitor={visitor} />
      <TileThumb city={city} className="treasure-trade-city" />
      <p role="status">等待「{owner.guohao}」决定是否交易</p>
    </section>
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
        {cityName}
      </span>
    </header>
  );
}
