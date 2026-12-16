// 组件收口：各处查城均用 Base UI Button 打开同一 Dialog，正文复用 ScrollArea。
import { useRef, useState } from "react";
import { Button } from "@base-ui/react/button";
import { Dialog, DialogContent, DialogTitle } from "@app/components/ui/dialog";
import { ScrollArea } from "@app/components/ui/scroll-area";
import { DialogPeekInspection } from "@app/hooks/dialog-stack";
import { RoundClose } from "@app/screens/shared/RoundClose";
import { Theme } from "@dafung/core/engine/theme";
import type { SeatCity } from "@dafung/core/protocol/seat-queries";
import { CityPortrait } from "./TileThumb";
import { cityLevelsOf } from "./city-levels";
import { SCROLL_TESTIDS } from "./scroll/testids";
import "./city-levels.css";

export function CityLevelsButton({
  city,
  candidate = false,
  label = "城池详情",
  onInspect,
}: {
  city: SeatCity | null;
  candidate?: boolean;
  label?: string;
  onInspect?: () => void;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  return (
    <>
      <Button
        ref={trigger}
        type="button"
        className="note-btn city-levels-button"
        disabled={city === null}
        data-testid={city === null ? undefined : SCROLL_TESTIDS.cityLevels(city.tile.index)}
        aria-haspopup="dialog"
        aria-label={city === null ? label : `查看${city.tile.name}${label}`}
        onClick={() => {
          onInspect?.();
          setOpen(true);
        }}
      >
        {label}
      </Button>
      {open && city !== null && (
        <DialogPeekInspection.Provider value={close}>
          <Dialog open onOpenChange={setOpen}>
            <DialogContent
              className="city-levels-dialog"
              data-testid={SCROLL_TESTIDS.cityLevelsDialog}
              initialFocus={false}
              finalFocus={trigger}
            >
              <header className="city-levels-header">
                <DialogTitle className="city-levels-title">城池详情</DialogTitle>
                <span>金额单位 · 两</span>
                <RoundClose />
              </header>
              <ScrollArea className="city-levels-body">
                <CityLevels city={city} candidate={candidate} />
              </ScrollArea>
            </DialogContent>
          </Dialog>
        </DialogPeekInspection.Provider>
      )}
    </>
  );
}

function CityLevels({ city, candidate }: { city: SeatCity; candidate: boolean }) {
  const { tile, property, owner, capital } = city;
  const rows = cityLevelsOf(property);
  const ownership =
    owner === null
      ? candidate
        ? "候选都城"
        : "无主"
      : `${owner.guohao}${capital?.seat === owner.seat ? "都城" : "持有"} · ${owner.level} 级`;
  const values = (field: Exclude<keyof (typeof rows)[number], "level">) =>
    rows.map((row) => (
      <td key={row.level} data-current={owner?.level === row.level || undefined}>
        {row[field]}
      </td>
    ));

  return (
    <>
      <div className="city-levels-comparison">
        <section className="city-levels-city">
          <CityPortrait city={city} className="city-levels-thumb" />
          <h3>{tile.name}</h3>
          <p>
            {Theme.cityTierNames[property.tier]} · {ownership}
          </p>
          <dl>
            <div>
              <dt>建城费</dt>
              <dd>{property.buildCost}</dd>
            </div>
            <div>
              <dt>购入价</dt>
              <dd>{property.purchasePrice}</dd>
            </div>
          </dl>
        </section>
        <table aria-label={`${tile.name}各级城防、交易与收入，金额单位为两`}>
          <thead>
            <tr>
              <th scope="col" colSpan={2}>
                城池等级
              </th>
              {rows.map(({ level }) => (
                <th scope="col" key={level} data-current={owner?.level === level || undefined}>
                  {level} 级
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            <tr>
              <th scope="row" colSpan={2}>
                防御上限
              </th>
              {values("defense")}
            </tr>
            <tr>
              <th scope="row" colSpan={2}>
                交易加成
              </th>
              {values("trade")}
            </tr>
          </tbody>
          <tbody className="city-levels-capital">
            <tr>
              <th scope="rowgroup">都城</th>
              <th scope="row">回都补给</th>
              {values("supply")}
            </tr>
          </tbody>
          <tbody>
            <tr>
              <th scope="rowgroup" rowSpan={2}>
                普通城
              </th>
              <th scope="row">守城收益</th>
              {values("income")}
            </tr>
            <tr>
              <th scope="row">变卖价</th>
              {values("sale")}
            </tr>
          </tbody>
        </table>
      </div>
      <footer className="city-levels-note">
        <p>回到都城时领取补给，都城不可变卖。只有普通城在轮末发放守城收益。</p>
        <p>坐地起价按指导价先乘后加。公道买卖成交后，未满级的城池升一级。</p>
      </footer>
    </>
  );
}
