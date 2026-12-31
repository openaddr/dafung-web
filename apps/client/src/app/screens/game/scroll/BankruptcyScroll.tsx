// 组件收口:BannerShell 管弹层焦点和最小化，分类用 Base UI Tabs，预选用 Toggle，数量用 Button。
import { useLayoutEffect, useRef, useState } from "react";
import { Button } from "@base-ui/react/button";
import { Tabs } from "@base-ui/react/tabs";
import { Toggle } from "@base-ui/react/toggle";
import type { BankruptcyAsset, BankruptcySaleOption } from "@dafung/core/engine/bankruptcy";
import { formatMoney } from "@dafung/core/engine/money";
import type {
  BankruptcyInteractionView,
  SeatIntent,
  SeatIntentResult,
} from "@dafung/core/protocol/seat-interaction";
import type { SeatBoard, WarlordDetails } from "@dafung/core/protocol/seat-queries";
import { TreasureCardFace } from "@app/components/card/TreasureCardFace";
import { treasureCatalogEntryOf } from "@app/components/card/treasure-catalog";
import type { PublicAction } from "@app/fx/public-actions";
import { useButtonTouch } from "@app/hooks/use-button-touch";
import { CityName } from "../CityLevelsDialog";
import type { DecisionReceipt } from "../decision-status";
import { CityPortrait } from "../TileThumb";
import { TargetActionButton } from "../TargetActionButton";
import { BannerShell } from "./BannerShell";
import { ConfirmDialog } from "./ConfirmDialog";
import { SCROLL_TESTIDS as T } from "./testids";

interface BankruptcyScrollProps {
  debtor: Pick<WarlordDetails, "guohao" | "properties" | "treasures">;
  reservedTreasureId: string | null;
  tradeUpgrade?: PublicAction["tradeUpgrade"];
  seatBoard: SeatBoard;
  view: BankruptcyInteractionView;
  interactive: boolean;
  receipt: DecisionReceipt;
  onIntent: (intent: SeatIntent) => SeatIntentResult | undefined;
}

const categories = [
  { kind: "property", label: "城池" },
  { kind: "treasure", label: "珍宝" },
] as const;

function groupSales(assets: readonly BankruptcySaleOption[], kind: BankruptcyAsset["kind"]) {
  const groups = new Map<string, BankruptcySaleOption[]>();
  for (const option of assets) {
    if (option.kind !== kind) continue;
    const id = option.kind === "treasure" ? treasureCatalogEntryOf(option.id).id : option.id;
    const group = groups.get(id);
    if (group === undefined) groups.set(id, [option]);
    else group.push(option);
  }
  return groups;
}

function SaleCard({
  id,
  options,
  selected,
  enough,
  interactive,
  touch,
  seatBoard,
  onIntent,
}: {
  id: string;
  options: readonly BankruptcySaleOption[];
  selected: readonly BankruptcyAsset[];
  enough: boolean;
  interactive: boolean;
  touch: ReturnType<typeof useButtonTouch>;
  seatBoard: SeatBoard;
  onIntent: BankruptcyScrollProps["onIntent"];
}) {
  const [option] = options;
  // 同款珍宝只合并显示，草选与提交仍逐件引用权威选项的 id。
  const picked = selected.filter(
    (asset) => asset.kind === option.kind && options.some(({ id }) => id === asset.id),
  );
  const quantity = picked.length;
  const stock = options.length;
  const add = () => {
    const next = options.find(({ id }) => !picked.some((asset) => asset.id === id));
    if (next === undefined) throw new Error(`已选完可变卖资产 ${id}`);
    onIntent({
      type: "addBankruptcyAsset",
      asset: { kind: next.kind, id: next.id },
    });
  };
  const decrease = () => {
    const asset = picked.at(-1);
    if (asset === undefined) throw new Error(`清算草选缺少资产 ${id}`);
    onIntent({ type: "removeBankruptcyAsset", asset });
  };
  const testid = T.bankruptcyAsset(option.kind, id);
  const toggle = {
    ...touch,
    "data-testid": testid,
    pressed: quantity > 0,
    disabled: !interactive || (enough && quantity === 0),
    onPressedChange: (pressed: boolean) => (pressed ? add() : decrease()),
  };
  if (option.kind === "property") {
    const city = seatBoard.cities.find(({ property }) => property.id === option.id);
    if (city === undefined || city.owner === null) throw new Error(`清算城池 ${id} 缺少持有信息`);
    return (
      <div className="bankruptcy-city">
        <Toggle
          type="button"
          className="bankruptcy-card"
          aria-label={`变卖${option.name} ${option.level} 级`}
          {...toggle}
        >
          <CityPortrait city={city} className="bankruptcy-city-art" />
          <span>{option.level} 级</span>
        </Toggle>
        <CityName city={city} />
      </div>
    );
  }
  const price = formatMoney(option.price);
  const face = <TreasureCardFace treasure={option} />;
  if (stock === 1) {
    return (
      <Toggle
        type="button"
        className="bankruptcy-card"
        {...toggle}
        aria-label={`${option.name}，${option.level} 级，变卖 ${price}`}
      >
        {face}
        <span className="bankruptcy-price">{price}</span>
      </Toggle>
    );
  }
  return (
    <div data-testid={testid} className="bankruptcy-card" data-selected={quantity > 0 || undefined}>
      {face}
      <span className="bankruptcy-price">{price} / 件</span>
      <div
        role="group"
        aria-label={`${option.name}变卖数量，共 ${stock} 件`}
        className="bankruptcy-stepper"
      >
        <Button
          {...touch}
          type="button"
          aria-label={`少卖一件${option.name}`}
          data-testid={T.bankruptcyDecrease(id)}
          disabled={!interactive || quantity === 0}
          onClick={decrease}
        >
          −
        </Button>
        <span>
          <output data-testid={T.bankruptcyQuantity(id)}>{quantity}</output> / {stock}
        </span>
        <Button
          {...touch}
          type="button"
          aria-label={`多卖一件${option.name}`}
          data-testid={T.bankruptcyIncrease(id)}
          disabled={!interactive || enough || quantity === stock}
          onClick={add}
        >
          ＋
        </Button>
      </div>
    </div>
  );
}

export function BankruptcyScroll({
  debtor,
  reservedTreasureId,
  tradeUpgrade,
  seatBoard,
  view,
  interactive,
  receipt,
  onIntent,
}: BankruptcyScrollProps) {
  const { decision, selected, selectedValue, canConfirm } = view;
  const { cash, debt, assets } = decision;
  const creditor = debt.creditorSeat === null ? "银行" : seatBoard.seats[debt.creditorSeat].guohao;
  const reserved = reservedTreasureId === null ? null : treasureCatalogEntryOf(reservedTreasureId);
  const [category, setCategory] = useState<BankruptcyAsset["kind"]>("property");
  const [confirmingBankruptcy, setConfirmingBankruptcy] = useState(false);
  const touch = useButtonTouch(interactive && !confirmingBankruptcy ? category : null);
  const [invalidated, setInvalidated] = useState(0);
  const previous = useRef(view);
  useLayoutEffect(() => {
    // 同一决策点内手动增减沿用原选项集。新摘要由座位协议先校验，只提示被撤下的预选。
    const before = previous.current;
    previous.current = view;
    const removed = before.selected.length - view.selected.length;
    if (before.decision !== view.decision && removed > 0) {
      setInvalidated(removed);
      setConfirmingBankruptcy(false);
    } else if (removed !== 0) setInvalidated(0);
  }, [view]);
  const groups = groupSales(assets, category);
  const deficit = debt.amount - cash;
  const gap = deficit - selectedValue;
  const maximum = assets.reduce((sum, { price }) => sum + price, 0);
  const shortfall = deficit - maximum;
  return (
    <>
      <Tabs.Root
        value={category}
        onValueChange={(kind) => {
          if (kind !== "property" && kind !== "treasure") throw new Error("清算资产分类无效");
          setCategory(kind);
        }}
      >
        <BannerShell
          receipt={receipt}
          title="破产清算"
          testid={T.bankruptcyScroll}
          bodyKey={category}
          className="bankruptcy-shell"
          headingAside={
            <div className="bankruptcy-summary">
              <Tabs.List aria-label="可变卖资产" className="bankruptcy-tabs">
                {categories.map(({ kind, label }) => (
                  <Tabs.Tab key={kind} value={kind} {...touch}>
                    {label}
                  </Tabs.Tab>
                ))}
              </Tabs.List>
              <span>可卖总额 {formatMoney(maximum)}</span>
            </div>
          }
          summary={
            <div data-testid={T.bankruptcyDebt} className="bankruptcy-account">
              <span>
                {debtor.guohao}应付{creditor} <strong>{formatMoney(debt.amount)}</strong>
              </span>
              {reserved && <span>{reserved.name}托管中</span>}
              {tradeUpgrade && <span>{tradeUpgrade.completed}</span>}
              <span>
                现银 <strong>{formatMoney(cash)}</strong>
              </span>
              <span>
                缺口 <strong>{formatMoney(deficit)}</strong>
              </span>
            </div>
          }
          footer={
            <div className="bankruptcy-footer">
              <div data-testid={T.bankruptcyProgress} role="status" className="bankruptcy-totals">
                <div className="bankruptcy-funds">
                  <span>
                    预选 {selected.length} 项 · {formatMoney(selectedValue)}
                  </span>
                  <span className="bankruptcy-gap" data-shortfall={gap > 0 || undefined}>
                    {gap === 0
                      ? "已凑足"
                      : `${gap > 0 ? "还差" : "清偿后余"} ${formatMoney(Math.abs(gap))}`}
                  </span>
                </div>
                <progress
                  aria-label="已选变卖额占现金缺口"
                  value={Math.min(deficit, selectedValue)}
                  max={deficit}
                />
                {(shortfall > 0 || invalidated > 0) && (
                  <div className="bankruptcy-shortfall">
                    {shortfall > 0 && (
                      <span>
                        {assets.length === 0
                          ? "无可变卖资产"
                          : `全卖仍差 ${formatMoney(shortfall)}`}
                      </span>
                    )}
                    {invalidated > 0 && <span>已撤下 {invalidated} 项失效预选</span>}
                  </div>
                )}
              </div>
              <div className="bankruptcy-actions match-card-action-buttons">
                <TargetActionButton
                  {...touch}
                  className="bankruptcy-declare"
                  data-testid={T.bankruptcyDeclare}
                  disabled={!interactive}
                  onClick={() => setConfirmingBankruptcy(true)}
                >
                  宣告破产
                </TargetActionButton>
                <TargetActionButton
                  {...touch}
                  variant="commit"
                  disabled={!interactive || !canConfirm}
                  data-testid={T.bankruptcyConfirm}
                  onClick={() => onIntent({ type: "confirm" })}
                >
                  出售并清偿
                </TargetActionButton>
              </div>
            </div>
          }
        >
          {categories.map(({ kind, label }) => (
            <Tabs.Panel key={kind} value={kind} keepMounted>
              {kind === category &&
                (groups.size === 0 ? (
                  <p className="bankruptcy-empty">
                    {kind === "property" && debtor.properties.length > 0
                      ? "仅余都城，不可变卖。"
                      : `暂无可变卖${label}。`}
                    {assets.length > 0 &&
                      `可卖${kind === "property" ? "珍宝" : "城池"}合计 ${formatMoney(maximum)}。`}
                  </p>
                ) : (
                  <div className={`bankruptcy-grid bankruptcy-${kind}-grid`}>
                    {[...groups].map(([id, options]) => (
                      <SaleCard
                        key={id}
                        id={id}
                        options={options}
                        selected={selected}
                        enough={gap <= 0}
                        interactive={interactive}
                        touch={touch}
                        seatBoard={seatBoard}
                        onIntent={onIntent}
                      />
                    ))}
                  </div>
                ))}
            </Tabs.Panel>
          ))}
        </BannerShell>
      </Tabs.Root>
      {confirmingBankruptcy && (
        <ConfirmDialog
          title="宣告破产"
          confirmLabel="确认破产"
          cancelLabel="返回清算"
          onCancel={() => setConfirmingBankruptcy(false)}
          onConfirm={() => {
            setConfirmingBankruptcy(false);
            onIntent({ type: "declareBankruptcy" });
          }}
        >
          {debtor.guohao}将退出本局，已有技能停止生效。名下 {debtor.properties.length}{" "}
          座城池（含都城）全部回到无主。
          {debt.creditorSeat === null
            ? `余银 ${formatMoney(cash)}归银行，持有的 ${debtor.treasures.length} 件珍宝销毁。`
            : `余银 ${formatMoney(cash)}与持有的 ${debtor.treasures.length} 件珍宝归${seatBoard.seats[debt.creditorSeat].guohao}。`}
          {reserved && `「${reserved.name}」交易未成交，托管珍宝回到牌堆。`}
          {tradeUpgrade && `${tradeUpgrade.retained}。`}
        </ConfirmDialog>
      )}
    </>
  );
}
