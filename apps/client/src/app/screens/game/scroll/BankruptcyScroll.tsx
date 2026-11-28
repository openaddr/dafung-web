// 组件收口:BannerShell 管弹层焦点和最小化，分类用 Base UI Tabs，预选用 Toggle，数量用 Button。
import { useState, type ReactElement } from "react";
import { Button } from "@base-ui/react/button";
import { Tabs } from "@base-ui/react/tabs";
import { Toggle } from "@base-ui/react/toggle";
import type { BankruptcyAsset } from "@dafung/core/engine/bankruptcy";
import { formatMoney } from "@dafung/core/engine/money";
import type {
  BankruptcyInteractionView,
  SeatIntent,
  SeatIntentResult,
} from "@dafung/core/protocol/seat-interaction";
import type { SeatBoard } from "@dafung/core/protocol/seat-queries";
import type { BankruptcySaleOption } from "@dafung/core/room/bankruptcy-decisions";
import { TreasureArt } from "@app/components/card/TreasureArt";
import { treasureArtId } from "@app/components/card/treasure-art";
import { getAudio } from "@app/fx/audio";
import { TileThumb } from "../TileThumb";
import { BannerShell, BannerButton } from "./BannerShell";
import { ConfirmDialog } from "./ConfirmDialog";
import { SCROLL_TESTIDS as T } from "./testids";
import "./bankruptcy-scroll.css";

interface BankruptcyScrollProps {
  guohao: string;
  seatBoard: SeatBoard;
  view: BankruptcyInteractionView;
  interactive: boolean;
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
    const id = option.kind === "treasure" ? treasureArtId(option.id) : option.id;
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
  seatBoard,
  onIntent,
}: {
  id: string;
  options: readonly BankruptcySaleOption[];
  selected: readonly BankruptcyAsset[];
  enough: boolean;
  interactive: boolean;
  seatBoard: SeatBoard;
  onIntent: BankruptcyScrollProps["onIntent"];
}) {
  const [option] = options;
  // 同款珍宝只合并显示，草选与提交仍逐件引用权威选项的 id。
  const picked = selected.filter(
    (asset) => asset.kind === option.kind && options.some(({ id }) => id === asset.id),
  );
  const quantity = picked.length;
  const stock = options.reduce((total, { maxQuantity }) => total + maxQuantity, 0);
  const add = () => {
    const next = options.find(
      ({ id, maxQuantity }) => picked.filter((asset) => asset.id === id).length < maxQuantity,
    );
    if (next === undefined) throw new Error(`已选完可变卖资产 ${id}`);
    const result = onIntent({
      type: "addBankruptcyAsset",
      asset: { kind: next.kind, id: next.id },
    });
    if (result?.status === "draft") getAudio().play("jinnangSelect");
  };
  const decrease = () => {
    const asset = picked.at(-1);
    if (asset === undefined) throw new Error(`清算草选缺少资产 ${id}`);
    onIntent({ type: "removeBankruptcyAsset", asset });
  };
  let face: ReactElement;
  if (option.kind === "property") {
    const city = seatBoard.cities.find(({ property }) => property.id === option.id);
    if (city === undefined || city.owner === null) throw new Error(`清算城池 ${id} 缺少持有信息`);
    face = <TileThumb city={city} className="bankruptcy-city-art" />;
  } else {
    face = (
      <>
        <TreasureArt treasure={{ id: option.id, ...option.treasure }} />
        <span className="bankruptcy-treasure-name">{option.name}</span>
      </>
    );
  }
  const price = formatMoney(option.price);
  const contents = (
    <>
      {face}
      <span className="bankruptcy-price">
        {price}
        {stock > 1 && "/件"}
      </span>
    </>
  );
  const testid = T.bankruptcyAsset(option.kind, id);
  if (stock === 1) {
    return (
      <Toggle
        type="button"
        data-testid={testid}
        className="bankruptcy-card"
        aria-label={
          option.kind === "property"
            ? `${option.name}，${option.level}级，${price}`
            : `${option.name}，${price}`
        }
        pressed={quantity > 0}
        disabled={!interactive || (enough && quantity === 0)}
        onPressedChange={(pressed) => (pressed ? add() : decrease())}
      >
        {contents}
      </Toggle>
    );
  }
  return (
    <div data-testid={testid} className="bankruptcy-stack">
      <div className="bankruptcy-card" data-selected={quantity > 0 || undefined}>
        {contents}
        <span className="bankruptcy-stock" aria-hidden="true">
          ×{stock}
        </span>
      </div>
      <div
        role="group"
        aria-label={`${option.name}变卖数量，共 ${stock} 件`}
        className="bankruptcy-stepper"
      >
        <Button
          type="button"
          aria-label={`少卖一件${option.name}`}
          data-testid={T.bankruptcyDecrease(id)}
          disabled={!interactive || quantity === 0}
          onClick={decrease}
        >
          −
        </Button>
        <output data-testid={T.bankruptcyQuantity(id)}>{quantity}</output>
        <Button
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
  guohao,
  seatBoard,
  view: {
    decision: { cash, debt, assets },
    selected,
    selectedValue,
    canConfirm,
  },
  interactive,
  onIntent,
}: BankruptcyScrollProps) {
  const [category, setCategory] = useState<BankruptcyAsset["kind"]>("property");
  const [confirmingBankruptcy, setConfirmingBankruptcy] = useState(false);
  const groups = groupSales(assets, category);
  const gap = debt.amount - cash - selectedValue;
  const maximum = assets.reduce((sum, { price, maxQuantity }) => sum + price * maxQuantity, 0);
  const shortfall = debt.amount - cash - maximum;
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
          title="破产清算"
          testid={T.bankruptcyScroll}
          fullHeight
          bodyKey={category}
          className="bankruptcy-shell"
          headingAside={
            <div className="bankruptcy-summary">
              <div data-testid={T.bankruptcyDebt} className="bankruptcy-account">
                <span>需付 {formatMoney(debt.amount)}</span>
                <span>现金 {formatMoney(cash)}</span>
              </div>
              <Tabs.List aria-label="可变卖资产" className="bankruptcy-tabs">
                {categories.map(({ kind, label }) => (
                  <Tabs.Tab key={kind} value={kind}>
                    {label}
                  </Tabs.Tab>
                ))}
              </Tabs.List>
            </div>
          }
          footer={
            <div className="bankruptcy-footer">
              <div data-testid={T.bankruptcyProgress} role="status" className="bankruptcy-totals">
                <div className="bankruptcy-funds">
                  <span>已选 {formatMoney(selectedValue)}</span>
                  <span className="bankruptcy-gap" data-shortfall={gap > 0 || undefined}>
                    {gap === 0
                      ? "已凑足"
                      : `${gap > 0 ? "还差" : "超出"} ${formatMoney(Math.abs(gap))}`}
                  </span>
                </div>
                {shortfall > 0 && <small>全部变卖仍差 {formatMoney(shortfall)}</small>}
              </div>
              <div className="bankruptcy-actions">
                <Button
                  type="button"
                  className="bankruptcy-declare"
                  data-testid={T.bankruptcyDeclare}
                  disabled={!interactive}
                  onClick={() => setConfirmingBankruptcy(true)}
                >
                  宣告破产
                </Button>
                <BannerButton
                  primary
                  disabled={!interactive || !canConfirm}
                  testid={T.bankruptcyConfirm}
                  onClick={() => onIntent({ type: "confirm" })}
                >
                  出售并清偿
                </BannerButton>
              </div>
            </div>
          }
        >
          {categories.map(({ kind, label }) => (
            <Tabs.Panel key={kind} value={kind} keepMounted>
              {kind === category &&
                (groups.size === 0 ? (
                  <p className="bankruptcy-empty">暂无可变卖{label}。</p>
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
          danger
          title="宣告破产"
          confirmLabel="确认破产"
          cancelLabel="返回清算"
          onCancel={() => setConfirmingBankruptcy(false)}
          onConfirm={() => {
            setConfirmingBankruptcy(false);
            onIntent({ type: "declareBankruptcy" });
          }}
        >
          {guohao}将退出本局。
          {debt.creditorSeat === null
            ? "城池回到无主，珍宝销毁。"
            : `现金、城池与珍宝归${seatBoard.seats[debt.creditorSeat].guohao}。`}
          名将回招募池。
        </ConfirmDialog>
      )}
    </>
  );
}
