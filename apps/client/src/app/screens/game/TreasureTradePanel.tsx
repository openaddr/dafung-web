// 组件收口：交易卡和方式用 Base UI Toggle，待付明细沿用播报的 Collapsible。
import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { TargetActionButton } from "./TargetActionButton";
import { Toggle } from "@base-ui/react/toggle";
import { ToggleGroup } from "@base-ui/react/toggle-group";
import { TreasureCardFace } from "@app/components/card/TreasureCardFace";
import { groupHeldTreasures, treasureCatalogEntryOf } from "@app/components/card/treasure-catalog";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@app/components/ui/collapsible";
import { ScrollArea } from "@app/components/ui/scroll-area";
import { recordTradePress } from "@app/frameDiag";
import { useFxStore } from "@app/fx/fxStore";
import { tradeCityLevel } from "@app/fx/city-settlement";
import { sameMarchArrival, type ActionProgress, type ArrivalContext } from "@app/fx/presentation";
import type { StrikePlayback } from "@app/fx/city-strike";
import { visibleStrikeAction, type BroadcastGroup } from "@app/fx/recent-broadcast";
import {
  DialogPeekDecision,
  DialogPeekInspection,
  useDialogPeekSurface,
  useDialogStackSlot,
} from "@app/hooks/dialog-stack";
import { useButtonTouch } from "@app/hooks/use-button-touch";
import { usePrefersReducedMotion } from "@app/hooks/use-media-query";
import { cityIncomeOf } from "@dafung/core/engine/city-income";
import { defenseAfterUpgrade } from "@dafung/core/engine/defense";
import { formatMoney } from "@dafung/core/engine/money";
import { Motion } from "@dafung/core/engine/theme";
import {
  TREASURE_TRADE_LABELS as MODE_LABEL,
  type TreasureSaleMode,
} from "@dafung/core/engine/treasure-trade";
import type { SeatInteractionView } from "@dafung/core/protocol/seat-interaction";
import type { BoardSeat, SeatCity } from "@dafung/core/protocol/seat-queries";
import type { SeatSnapshot } from "@dafung/core/protocol/seat-record";
import type { TreasureTradeIntent } from "@dafung/core/room/treasure-decisions";
import { BroadcastChevron, BroadcastSeat, BroadcastStatus } from "./BroadcastLine";
import { CityName } from "./CityLevelsDialog";
import { signedMoney } from "./CitySettlementPanel";
import { tradePremiumText } from "./city-levels";
import { MarchProgress, marchArrivalVerb } from "./MarchPanel";
import { MatchSeal } from "./MatchHeading";
import { PileShell } from "./PileModal";
import { TESTIDS } from "./testids";
import { useTreasureShelf } from "./treasure-shelf";

type TradeView = NonNullable<SeatInteractionView<SeatSnapshot>["treasure"]>;
type TradeVisitor = Pick<BoardSeat, "guohao" | "colorIndex" | "cash">;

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
  const { fairDrawCount } = decision;
  const summaryId = useId();
  const [readingId, setReadingId] = useState<string | null>(null);
  const reading = decision.candidates.find(({ id }) => id === readingId);
  const closeReading = () => setReadingId(null);
  const peek = useDialogPeekSurface(true);
  const visible = open && !peek.hidden;
  const enabled = visible && interactive;
  const reducedMotion = usePrefersReducedMotion();
  const owner = tradeOwner(city);
  const { tile } = city;
  const nextLevel = owner.level + 1;
  const upgrade = decision.fairUpgradesCity ? defenseAfterUpgrade(owner.defense, nextLevel) : null;
  const previewUpgrade = mode === "fair" && upgrade !== null;
  const { shelf, browsed } = useTreasureShelf({
    visible,
    previewUpgrade,
    hasTreasure: selectedTreasure !== null,
    reducedMotion,
  });
  const press = useButtonTouch(enabled, {
    inspect: (target) => {
      browsed.current = target;
      setReadingId(target.dataset.treasureId!);
    },
    observe: recordTradePress,
  });
  const choose = useButtonTouch(enabled);
  useDialogStackSlot(
    visible,
    false,
    enabled && view.canCancel ? () => onIntent({ type: "cancel" }) : peek.minimize,
  );
  useLayoutEffect(() => {
    onDecisionVisibilityChange(visible);
  }, [onDecisionVisibilityChange, visible]);

  const groups = useMemo(() => groupHeldTreasures(decision.candidates), [decision.candidates]);
  const selectedGroup =
    selectedTreasure === null ? null : treasureCatalogEntryOf(selectedTreasure.id).id;
  const selectedName = useRef<HTMLOutputElement>(null);
  const previousGroup = useRef(selectedGroup);
  useLayoutEffect(() => {
    // 同款多件共用一张牌。只在已有选择换成另一款时提示，暂收恢复和首选不亮。
    const previous = previousGroup.current;
    previousGroup.current = selectedGroup;
    if (previous === null || selectedGroup === null || previous === selectedGroup) return;
    if (!visible || reducedMotion) return;
    const glow = selectedName.current!.animate(
      [{ offset: 0, color: "var(--color-gold-bright)", textShadow: "0 0 6px var(--color-gold)" }],
      { duration: Motion.dur.slow, easing: Motion.ease.sine },
    );
    return () => glow.finish();
  }, [selectedGroup, visible, reducedMotion]);

  const quotes =
    selectedTreasure === null
      ? null
      : {
          fair: selectedTreasure.guidePrice,
          premium: selectedTreasure.premiumPrice,
        };
  const extraIncome =
    upgrade !== null && city.capital?.seat !== owner.seat
      ? cityIncomeOf(city.property, nextLevel) - owner.currentIncome
      : null;
  const effects =
    upgrade === null ? null : { fair: `可升至${tradeCityLevel(nextLevel)}`, premium: "不升级" };
  const current = `${owner.level} 级 · 防御 ${owner.defense}/${owner.fullDefense}`;
  const fairResult =
    upgrade === null
      ? "已满级"
      : `受理后升至 ${nextLevel} 级 · 防御 ${upgrade.defense}/${upgrade.fullDefense}`;

  return (
    <section
      ref={peek.element}
      className="treasure-trade-panel"
      aria-label="珍宝交易"
      data-testid={TESTIDS.treasureTrade}
      hidden={!visible}
    >
      <ScrollArea ref={shelf} className="treasure-trade-shelf">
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
              data-treasure-id={treasure.id}
              {...press}
            >
              <TreasureCardFace treasure={treasure} quantity={quantity} />
            </Toggle>
          ))}
        </ToggleGroup>
        <div className="treasure-trade-context">
          <CityName city={city} />
          <output className="treasure-trade-quote" aria-live="polite" aria-atomic="true">
            <span className="treasure-trade-level">
              {owner.level}
              {previewUpgrade && <strong className="text-gold-bright">→{nextLevel}</strong>} 级
              {upgrade === null && " · 已满级"}
            </span>
            <span className="treasure-trade-defense">
              <span className="text-paper-dim">
                防<span className="sr-only">御</span>
              </span>
              {owner.defense}/{owner.fullDefense}
              {upgrade !== null && (
                <strong aria-hidden={!previewUpgrade}>
                  <span className="text-gold-bright">→</span>
                  <span className={upgrade.defense < owner.defense ? "text-danger" : undefined}>
                    {upgrade.defense}
                  </span>
                  /{upgrade.fullDefense}
                </strong>
              )}
            </span>
            {extraIncome !== null && (
              <span className="treasure-trade-income">
                {previewUpgrade && (
                  <>
                    守城每轮多 <span className="text-gold-bright">{formatMoney(extraIncome)}</span>
                  </>
                )}
              </span>
            )}
          </output>
        </div>
      </ScrollArea>
      <footer className="treasure-trade-footer">
        <div className="treasure-trade-summary" id={summaryId}>
          <output ref={selectedName} className="treasure-trade-selected" aria-live="polite">
            {selectedTreasure === null ? (
              <span className="text-paper-dim">选一件珍宝</span>
            ) : (
              selectedTreasure.name
            )}
          </output>
          <TradeBuyer visitor={visitor} />
        </div>
        <ToggleGroup<TreasureSaleMode>
          className="match-card-action-buttons treasure-trade-modes"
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
                {...choose}
                value={option}
                className="target-action-button"
                aria-describedby={summaryId}
                data-testid={TESTIDS.treasureTradeMode(option)}
              >
                {MODE_LABEL[option]}
                <data value={quotes === null ? "" : quotes[option]}>
                  {quotes === null ? "—" : formatMoney(quotes[option])}
                </data>
                {effects !== null && <span>{effects[option]}</span>}
                {option === "fair" && fairDrawCount !== null && (
                  <span className="treasure-trade-draw">
                    {fairDrawCount === 0 ? (
                      "锦囊已空"
                    ) : (
                      <>
                        成交摸 {fairDrawCount} 张<span className="sr-only">锦囊</span>
                      </>
                    )}
                  </span>
                )}
              </Toggle>
            ),
          )}
        </ToggleGroup>
        <div className="match-card-action-buttons match-decision-actions">
          {decision.modes.includes("skip") && (
            <TargetActionButton
              data-testid={TESTIDS.treasureTradeSkip}
              aria-description="保留珍宝，结束交涉"
              disabled={!enabled}
              {...choose}
              onClick={() => onIntent({ type: "chooseTreasureMode", mode: "skip" })}
            >
              {MODE_LABEL.skip}
            </TargetActionButton>
          )}
          <TargetActionButton
            variant="commit"
            data-testid={TESTIDS.treasureTradeConfirm}
            disabled={!enabled || !view.canConfirm}
            {...choose}
            onClick={() => onIntent({ type: "confirm" })}
          >
            确认
          </TargetActionButton>
        </div>
      </footer>
      {reading !== undefined && (
        <DialogPeekInspection.Provider value={closeReading}>
          <PileShell
            title={reading.name}
            seal="宝"
            sub={`${tile.name} · ${current}`}
            headerAside={<TradeBuyer visitor={visitor} />}
            testid={TESTIDS.treasureTradeReading}
            onClose={closeReading}
          >
            <div className="flex items-center justify-center gap-5 py-3 font-wenkai">
              <TreasureCardFace treasure={reading} size="detail" />
              <div className="grid max-w-xs gap-2 text-sm">
                <div>
                  <p>
                    {MODE_LABEL.fair} · 指导价 {formatMoney(reading.guidePrice)}
                  </p>
                  <p className="text-paper-dim">{fairResult}</p>
                  {fairDrawCount !== null && (
                    <p className="text-gold-bright">
                      百业兴旺 ·{" "}
                      {fairDrawCount === 0 ? "锦囊已空" : `访客付清后多摸 ${fairDrawCount} 张锦囊`}
                    </p>
                  )}
                </div>
                <div>
                  <p>
                    {MODE_LABEL.premium} · {formatMoney(reading.premiumPrice)}
                  </p>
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

/** 下一席在途或仍等城主答复时保留上笔实收，其他落步将它交回播报历史。 */
export function tradeReceipt(
  groups: readonly BroadcastGroup[],
  progress: ActionProgress | null,
  playback: StrikePlayback,
  seats: readonly BoardSeat[],
  turn: number,
  keepReceiptTurn: number | undefined,
) {
  for (const group of groups) {
    if (group.turn < turn - 1) break;
    if (group.kind !== "turn") continue;
    for (const action of group.actions) {
      if (progress && action.id > progress.actionId) continue;
      if (action.march && group.turn !== keepReceiptTurn) return null;
      if (!action.trade) continue;
      const trade = visibleStrikeAction(action, playback).receipts.find(
        (row) => row.kind === "trade",
      );
      if (!trade) continue;
      return (
        <div className="treasure-trade-receipt">
          <span>
            {seats[trade.buyerSeat].guohao}得{trade.treasure.name}
          </span>
          <span className="text-attr-cash whitespace-nowrap">
            {seats[trade.sellerSeat].guohao}收 {signedMoney(trade.price)}
          </span>
        </div>
      );
    }
  }
  return null;
}

export function TreasureTradeWaiting({
  city,
  visitor,
  landing,
  debt,
  settling,
  upgrade,
}: {
  city: SeatCity;
  visitor: BoardSeat;
  landing: ArrivalContext;
  debt: SeatSnapshot["pendingDebt"];
  settling: boolean;
  upgrade?: string;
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
  const progress = readout === null ? null : <MarchProgress readout={readout} />;
  if (debt !== null) {
    if (debt.reservedTreasureId === null) throw new Error("珍宝交易待付款缺少托管珍宝");
    const treasure = treasureCatalogEntryOf(debt.reservedTreasureId);
    return (
      <Collapsible
        key={landing.turn}
        defaultOpen={settling}
        data-testid={TESTIDS.treasureTradeWaiting}
      >
        <CollapsibleTrigger className="broadcast-line broadcast-status" type="button">
          <BroadcastSeat seat={visitor} />
          <span className="flex items-center gap-2">
            待付{owner.guohao}
            <BroadcastChevron />
          </span>{" "}
          <span className="broadcast-edge">{formatMoney(debt.amount)}</span>
          <span className="broadcast-secondary treasure-trade-debt">
            <span>
              {treasure.name}托管中{upgrade && ` · ${upgrade}`}
            </span>
            <span>
              {verb}
              {city.tile.name}
              {progress}
            </span>
          </span>
        </CollapsibleTrigger>
        <CollapsibleContent className="broadcast-detail">
          {visitor.guohao}现银 {formatMoney(visitor.cash)} · 缺口{" "}
          {formatMoney(debt.amount - visitor.cash)}
        </CollapsibleContent>
      </Collapsible>
    );
  }
  return (
    <BroadcastStatus
      seat={visitor}
      title={`${verb}${city.tile.name}`}
      secondary={`等待「${owner.guohao}」决定是否交易`}
      figure={progress}
      testId={TESTIDS.treasureTradeWaiting}
    />
  );
}

function TradeBuyer({ visitor }: { visitor: TradeVisitor }) {
  return (
    <span className="treasure-trade-cash">
      <span className="sr-only">买家</span>
      <MatchSeal player={visitor} />
      <span className="text-paper-dim">现银</span>
      {formatMoney(visitor.cash)}
    </span>
  );
}
