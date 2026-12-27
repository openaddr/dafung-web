// 组件收口：各处查城均用 Base UI Button 打开同一 Dialog，正文复用 ScrollArea。
import { useRef, useState } from "react";
import { Button } from "@base-ui/react/button";
import { Dialog, DialogContent, DialogTitle } from "@app/components/ui/dialog";
import { ScrollArea } from "@app/components/ui/scroll-area";
import { DialogPeekInspection } from "@app/hooks/dialog-stack";
import { Sym } from "@app/screens/shared/Sym";
import { RoundClose } from "@app/screens/shared/RoundClose";
import { Theme } from "@dafung/core/engine/theme";
import type { SeatCity } from "@dafung/core/protocol/seat-queries";
import { CityPortrait } from "./TileThumb";
import { cityLevelsOf } from "./city-levels";
import { SCROLL_TESTIDS } from "./scroll/testids";

export function CityName({
  city,
  candidate = false,
  onInspect,
}: {
  city: SeatCity;
  candidate?: boolean;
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
        className="city-name-link"
        data-testid={SCROLL_TESTIDS.cityLevels(city.tile.index)}
        aria-haspopup="dialog"
        aria-label={`查看${city.tile.name}城池详情`}
        onClick={() => {
          onInspect?.();
          setOpen(true);
        }}
      >
        {city.tile.name}
        <Sym name="expand" size={14} />
      </Button>
      {open && (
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
      : `${owner.guohao}${capital?.seat === owner.seat ? "都城" : "持有"}`;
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
            <dt>城价</dt>
            <dd>{property.purchasePrice}</dd>
          </dl>
        </section>
        <table aria-label={`${tile.name}各级城防、交易与收入，金额单位为两`}>
          <thead>
            <tr>
              <th scope="col" colSpan={2}>
                城池等级
              </th>
              {rows.map(({ level }) => (
                <th
                  scope="col"
                  key={level}
                  aria-current={owner?.level === level ? "true" : undefined}
                  data-current={owner?.level === level || undefined}
                >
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
              <th scope="row">都城补给</th>
              {values("supply")}
            </tr>
          </tbody>
          <tbody>
            <tr>
              <th scope="rowgroup">普通城</th>
              <th scope="row">轮末收益</th>
              {values("income")}
            </tr>
          </tbody>
        </table>
      </div>
      <footer className="city-levels-note">
        <p>
          坐地起价按指导价先乘后加，不升级。公道买卖获受理后，未满级的城池升一级。访客付清后才交货收款。
        </p>
      </footer>
    </>
  );
}
