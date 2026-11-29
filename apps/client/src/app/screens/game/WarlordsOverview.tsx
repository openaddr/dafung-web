// 组件收口:诸侯详情共用 ui/dialog 和 ScrollArea，分类用 Base UI Tabs、切席用 Button。
import { memo, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { Button } from "@base-ui/react/button";
import { Tabs } from "@base-ui/react/tabs";
import { Dialog, DialogContent, DialogTitle } from "@app/components/ui/dialog";
import { ScrollArea } from "@app/components/ui/scroll-area";
import { RoundClose } from "@app/screens/shared/RoundClose";
import { STAMINA_MAX } from "@dafung/core/engine/constants";
import { formatMoney } from "@dafung/core/engine/money";
import { guidePriceOf } from "@dafung/core/engine/treasures";
import { playerColor, playerSealText, rgba } from "@dafung/core/engine/theme";
import {
  readOwnedCities,
  type SeatBoard,
  type WarlordDetails,
} from "@dafung/core/protocol/seat-queries";
import { CityQuickLookDialog } from "./CityQuickLook";
import { CityLedger } from "./CityLedgerModal";
import { SeatHeroes, SeatTreasures } from "./SeatAttrModals";
import { TESTIDS } from "./testids";
import "./warlords-overview.css";

const CATEGORIES = [
  { id: "city", title: "城池" },
  { id: "hero", title: "名将" },
  { id: "treasure", title: "珍宝" },
] as const;

type Category = (typeof CATEGORIES)[number]["id"];

function seatSealStyle(colorIndex: number): CSSProperties {
  return {
    ["--pc" as string]: rgba(playerColor(colorIndex)),
    ["--pc-seal" as string]: rgba(playerSealText(colorIndex)),
  };
}

function WarlordsTable({
  warlords,
  seatBoard,
  selfSeat,
  activeSeat,
}: {
  warlords: readonly WarlordDetails[];
  seatBoard: SeatBoard;
  selfSeat: number;
  activeSeat: number | null;
}) {
  return (
    <table className="zl-table" aria-label="全员公开状态">
      <thead>
        <tr>
          {["诸侯", "现金", "体力", "都城", "城池", "名将", "锦囊", "珍宝"].map((label) => (
            <th key={label} scope="col">
              {label}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {warlords.map((player, seat) => (
          <tr
            key={player.id}
            className="zl-row"
            data-testid={TESTIDS.warlordsRow(seat)}
            data-self={seat === selfSeat || undefined}
            data-active={seat === activeSeat || undefined}
            data-bankrupt={player.isBankrupt || undefined}
          >
            <th scope="row" aria-current={seat === activeSeat || undefined}>
              <span className="zl-seal" style={seatSealStyle(player.colorIndex)}>
                {player.guohao}
              </span>
              {player.isBankrupt && <span className="sr-only">已破产</span>}
            </th>
            <td className="zl-cash" data-testid={TESTIDS.warlordsCash(seat)}>
              {player.cash}
            </td>
            <td data-testid={TESTIDS.warlordsStamina(seat)}>{player.stamina}</td>
            <td>
              {player.capitalIndex < 0 ? "未定" : seatBoard.cities[player.capitalIndex].tile.name}
            </td>
            <td className="zl-city" data-testid={TESTIDS.warlordsCities(seat)}>
              {player.properties.length}
            </td>
            <td className="zl-hero" data-testid={TESTIDS.warlordsHeroes(seat)}>
              {player.heroes.length}
            </td>
            <td data-testid={TESTIDS.warlordsHand(seat)}>{player.jinnangHandCount}</td>
            <td className="zl-gem" data-testid={TESTIDS.warlordsGems(seat)}>
              {player.treasures.length}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function SeatSummary({
  player,
  seatBoard,
  seat,
}: {
  player: WarlordDetails;
  seatBoard: SeatBoard;
  seat: number;
}) {
  return (
    <dl className="zl-summary">
      <div>
        <dt>当前位于</dt>
        <dd>【{seatBoard.cities[seatBoard.seats[seat].position].tile.name}】</dd>
      </div>
      <div>
        <dt>都城</dt>
        <dd>
          【{player.capitalIndex < 0 ? "未定" : seatBoard.cities[player.capitalIndex].tile.name}】
        </dd>
      </div>
      <div>
        <dt>现金</dt>
        <dd>【{formatMoney(player.cash)}】</dd>
      </div>
      <div>
        <dt>体力</dt>
        <dd>
          【{player.stamina}/{STAMINA_MAX}】
        </dd>
      </div>
      <div>
        <dt>锦囊</dt>
        <dd>【{player.jinnangHandCount}张】</dd>
      </div>
    </dl>
  );
}

export const WarlordsOverview = memo(function WarlordsOverview({
  warlords,
  seatBoard,
  selfSeat,
  activeSeat,
  round,
  onClose,
}: {
  warlords: readonly WarlordDetails[];
  seatBoard: SeatBoard;
  selfSeat: number;
  activeSeat: number | null;
  round: number;
  onClose: () => void;
}) {
  const [seat, setSeat] = useState<number | null>(null);
  const [category, setCategory] = useState<Category>("city");
  const [cityIndex, setCityIndex] = useState<number | null>(null);
  const [heroChoices, setHeroChoices] = useState<Record<number, string>>({});
  const [treasureChoices, setTreasureChoices] = useState<Record<number, string>>({});
  const scrollRoot = useRef<HTMLDivElement>(null);
  const positions = useRef(new Map<string | null, number>());
  const page = seat === null ? null : `${seat}:${category}`;
  const viewport = () =>
    scrollRoot.current!.querySelector<HTMLElement>('[data-slot="scroll-area-viewport"]')!;

  function navigate(nextSeat: number | null, nextCategory = category) {
    if (nextSeat === seat && nextCategory === category) return;
    positions.current.set(page, viewport().scrollTop);
    setSeat(nextSeat);
    setCategory(nextCategory);
  }

  useLayoutEffect(() => {
    if (scrollRoot.current !== null) viewport().scrollTop = positions.current.get(page) ?? 0;
  }, [page]);

  const player = seat === null ? null : warlords[seat];
  const treasureName = seat === null ? undefined : treasureChoices[seat];
  const treasure = player?.treasures.find((t) => t.name === treasureName) ?? player?.treasures[0];
  const close = () => {
    if (seat !== null) navigate(null);
    else onClose();
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent data-testid={TESTIDS.warlordsOverview} initialFocus={false} className="zl">
        <Tabs.Root
          value={category}
          onValueChange={(value: Category) => navigate(seat, value)}
          className="zl-layout"
        >
          <header className="zl-head">
            <DialogTitle className="zl-title">
              {player === null ? "诸侯详情" : player.guohao}
            </DialogTitle>
            {player !== null && (
              <Tabs.List className="zl-categories" aria-label="详情分类">
                {CATEGORIES.map(({ id, title }) => (
                  <Tabs.Tab key={id} value={id} className="zl-category">
                    <span>{title}</span>
                  </Tabs.Tab>
                ))}
              </Tabs.List>
            )}
            {player !== null && category === "treasure" && treasure !== undefined && (
              <span className="pile-price">指导价 {formatMoney(guidePriceOf(treasure.level))}</span>
            )}
          </header>
          <RoundClose testid={TESTIDS.modalClose} />
          {seat !== null && player !== null && (
            <SeatSummary player={player} seatBoard={seatBoard} seat={seat} />
          )}
          <ScrollArea className="zl-scroll" ref={scrollRoot}>
            {seat === null || player === null ? (
              <WarlordsTable
                warlords={warlords}
                seatBoard={seatBoard}
                selfSeat={selfSeat}
                activeSeat={activeSeat}
              />
            ) : (
              <>
                <Tabs.Panel value="city" keepMounted>
                  {category === "city" && (
                    <CityLedger
                      rows={readOwnedCities(seatBoard, seat)}
                      onInspectCity={setCityIndex}
                    />
                  )}
                </Tabs.Panel>
                <Tabs.Panel value="hero" keepMounted>
                  {category === "hero" && (
                    <SeatHeroes
                      heroes={player.heroes}
                      heroId={heroChoices[seat]}
                      round={round}
                      onSelect={(heroId) =>
                        setHeroChoices((choices) => ({
                          ...choices,
                          [seat]: heroId,
                        }))
                      }
                    />
                  )}
                </Tabs.Panel>
                <Tabs.Panel value="treasure" keepMounted>
                  {category === "treasure" && (
                    <SeatTreasures
                      treasures={player.treasures}
                      selected={treasure}
                      onSelect={(name) =>
                        setTreasureChoices((choices) => ({
                          ...choices,
                          [seat]: name,
                        }))
                      }
                    />
                  )}
                </Tabs.Panel>
              </>
            )}
          </ScrollArea>
          <footer className="zl-footer">
            {seat !== null && (
              <Button
                type="button"
                className="zl-overview-link note-btn"
                onClick={() => navigate(null)}
              >
                总览
              </Button>
            )}
            {warlords.map((entry, index) => (
              <Button
                key={entry.id}
                type="button"
                className="zl-seat"
                aria-label={`查看${entry.guohao}的详情`}
                aria-pressed={seat === index}
                onClick={() => navigate(index, seat === null ? "city" : category)}
                style={seatSealStyle(entry.colorIndex)}
              >
                <span className="zl-seal">{entry.guohao}</span>
              </Button>
            ))}
          </footer>
        </Tabs.Root>
        {cityIndex !== null && (
          <CityQuickLookDialog
            city={seatBoard.cities[cityIndex]}
            seats={seatBoard.seats}
            onClose={() => setCityIndex(null)}
          />
        )}
      </DialogContent>
    </Dialog>
  );
});
