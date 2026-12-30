// 组件收口:玩家详情共用 ui/dialog 和 ScrollArea，分类用 Base UI Tabs、切席用 Button。
import { memo, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { Button } from "@base-ui/react/button";
import { Tabs } from "@base-ui/react/tabs";
import { groupHeldTreasures, treasureCatalogEntryOf } from "@app/components/card/treasure-catalog";
import { recordFrameWork } from "@app/frameDiag";
import { useGameStore } from "@app/store/gameStore";
import { useFxStore } from "@app/fx/fxStore";
import { visibleTokenTile } from "@app/fx/useMarch";
import type { PublicActionGroup } from "@app/fx/public-actions";
import { Dialog, DialogContent, DialogTitle } from "@app/components/ui/dialog";
import { useDialogButtonTouch } from "@app/components/ui/dialog-controls";
import { ScrollArea } from "@app/components/ui/scroll-area";
import { RoundClose } from "@app/screens/shared/RoundClose";
import { HELD_SKILL_LIMIT } from "@dafung/core/engine/held-skills";
import type { Board } from "@dafung/core/engine/board";
import type { SeatSnapshot } from "@dafung/core/protocol/seat-record";
import { formatMoney } from "@dafung/core/engine/money";
import { guidePriceOf } from "@dafung/core/engine/treasures";
import { playerSealPaint, rgba } from "@dafung/core/engine/theme";
import {
  readOwnedCities,
  type SeatBoard,
  type WarlordDetails,
} from "@dafung/core/protocol/seat-queries";
import { CityQuickLookDialog } from "./CityQuickLook";
import type { CashStanding, CashStandings } from "./cash-standings";
import { CityLedger } from "./CityLedgerModal";
import { SeatCardHistory } from "./SeatCardHistory";
import { SeatCashLedger } from "./SeatCashLedger";
import { useActionHistory } from "./action-history";
import { SeatSkills, SeatTreasures } from "./SeatAttrModals";
import { TESTIDS } from "./testids";

const CATEGORIES = [
  { id: "skill", title: "技能" },
  { id: "city", title: "城池" },
  { id: "treasure", title: "珍宝" },
  { id: "cash", title: "收支" },
  { id: "cards", title: "用牌" },
] as const;

type Category = (typeof CATEGORIES)[number]["id"];
const CATEGORY_KEY = "dafung.warlordCategory";

function readCategory(): Category {
  const saved = localStorage.getItem(CATEGORY_KEY);
  if (saved === null) return CATEGORIES[0].id;
  const category = CATEGORIES.find(({ id }) => id === saved);
  if (!category) throw new Error(`未知的玩家详情分类：${saved}`);
  return category.id;
}

function DetailCategories() {
  const touch = useDialogButtonTouch();
  return (
    <Tabs.List className="zl-categories" aria-label="详情分类">
      {CATEGORIES.map(({ id, title }) => (
        <Tabs.Tab
          key={id}
          {...touch}
          value={id}
          data-testid={TESTIDS.warlordTab(id)}
          className="zl-category"
        >
          <span>{title}</span>
        </Tabs.Tab>
      ))}
    </Tabs.List>
  );
}

function seatSealStyle(colorIndex: number): CSSProperties {
  const seal = playerSealPaint(colorIndex);
  return {
    ["--pc" as string]: rgba(seal.fill),
    ["--pc-seal" as string]: rgba(seal.ink),
  };
}

function SeatNavigation({
  seat,
  warlords,
  navigate,
}: {
  seat: number | null;
  warlords: readonly WarlordDetails[];
  navigate: (seat: number | null) => void;
}) {
  const touch = useDialogButtonTouch(seat === null ? "overview" : String(seat));
  return (
    <footer className="zl-footer">
      {seat !== null && (
        <Button
          {...touch}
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
          {...touch}
          type="button"
          className="zl-seat"
          aria-label={`查看${entry.guohao}的详情`}
          aria-pressed={seat === index}
          onClick={() => navigate(index)}
          style={seatSealStyle(entry.colorIndex)}
        >
          <span className="zl-seal">{entry.guohao}</span>
        </Button>
      ))}
    </footer>
  );
}

function capitalName(player: WarlordDetails, board: SeatBoard) {
  if (player.isBankrupt) return "无";
  return player.capitalIndex < 0 ? "未定" : board.cities[player.capitalIndex].tile.name;
}

function CashGap({ standing }: { standing: CashStanding }) {
  if (!standing) return null;
  return (
    <span className="cash-gap" data-lead={standing.lead}>
      {standing.lead && <span className="sr-only">{standing.lead}，</span>}
      {standing.caption}
    </span>
  );
}

function WarlordsTable({
  warlords,
  standings,
  winner,
  seatBoard,
  selfSeat,
  activeSeat,
}: {
  warlords: readonly WarlordDetails[];
  standings: CashStandings;
  winner: string | null;
  seatBoard: SeatBoard;
  selfSeat: number;
  activeSeat: number | null;
}) {
  return (
    <table className="zl-table" aria-label="全员公开状态">
      <thead>
        <tr>
          {[
            "玩家",
            "现金",
            ...(standings ? ["距目标"] : []),
            "都城",
            "城池",
            "技能",
            "锦囊",
            "珍宝",
          ].map((label) => (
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
              {winner === player.id && "胜者"}
            </th>
            <td className="zl-cash" data-testid={TESTIDS.warlordsCash(seat)}>
              {player.cash}
            </td>
            {standings && (
              <td>
                <CashGap standing={standings[seat]} />
              </td>
            )}
            <td>{capitalName(player, seatBoard)}</td>
            <td className="zl-city" data-testid={TESTIDS.warlordsCities(seat)}>
              {player.properties.length}
            </td>
            <td className="zl-skills" data-testid={TESTIDS.warlordsSkills(seat)}>
              {player.heldSkills.length}/{HELD_SKILL_LIMIT}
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
  standing,
  won,
}: {
  player: WarlordDetails;
  seatBoard: SeatBoard;
  seat: number;
  standing: CashStanding;
  won: boolean;
}) {
  const tile = useFxStore(({ marching }) => visibleTokenTile(seatBoard.seats[seat], marching));
  return (
    <dl className="zl-summary">
      <div>
        <dt>{player.isBankrupt ? "状态" : "当前位于"}</dt>
        <dd>
          【
          {player.isBankrupt
            ? "已破产"
            : player.capitalIndex < 0
              ? "未定"
              : seatBoard.cities[tile].tile.name}
          】
        </dd>
      </div>
      <div>
        <dt>都城</dt>
        <dd>【{capitalName(player, seatBoard)}】</dd>
      </div>
      <div>
        <dt>现金</dt>
        <dd>【{formatMoney(player.cash)}】</dd>
        {(won || standing) && <dd>{won ? "胜者" : <CashGap standing={standing} />}</dd>}
      </div>
      <div>
        <dt>锦囊</dt>
        <dd>【{player.jinnangHandCount}张】</dd>
      </div>
      <div>
        <dt>技能</dt>
        <dd>
          【{player.heldSkills.length}/{HELD_SKILL_LIMIT}】
        </dd>
      </div>
    </dl>
  );
}

export const WarlordsOverview = memo(function WarlordsOverview({
  board,
  snapshot,
  initialSeat,
  onInspect,
  onInspectCity,
  warlords,
  visibleGroups,
  winner,
  standings,
  seatBoard,
  selfSeat,
  activeSeat,
  round,
  targetNetWorth,
  onClose,
}: {
  board: Board;
  snapshot: SeatSnapshot;
  initialSeat: number | null;
  onInspect: (seat: number | null) => void;
  onInspectCity: (tileIndex: number) => void;
  warlords: readonly WarlordDetails[];
  visibleGroups: readonly PublicActionGroup[];
  winner: string | null;
  standings: CashStandings;
  seatBoard: SeatBoard;
  selfSeat: number;
  activeSeat: number | null;
  round: number;
  targetNetWorth: number;
  onClose: () => void;
}) {
  const [seat, setSeat] = useState(initialSeat);
  const visitedOverview = useRef(initialSeat === null);
  const [category, setCategory] = useState(readCategory);
  const readingCash = seat !== null && category === "cash";
  const { history, beginReading } = useActionHistory(readingCash, snapshot, board);
  useLayoutEffect(() => {
    if (readingCash) beginReading();
  }, [readingCash, beginReading]);
  const [cityIndex, setCityIndex] = useState<number | null>(null);
  const [treasureChoices, setTreasureChoices] = useState(() => new Map<number, string>());
  const [treasureLost, setTreasureLost] = useState(false);
  const scrollRoot = useRef<HTMLDivElement>(null);
  const positions = useRef(new Map<string | null, number>());
  const navigationStart = useRef<number | null>(null);
  const page = seat === null ? null : `${seat}:${category}`;
  const viewport = () =>
    scrollRoot.current!.querySelector<HTMLElement>('[data-slot="scroll-area-viewport"]')!;

  function navigate(nextSeat: number | null, nextCategory = category) {
    if (nextSeat === seat && nextCategory === category) return;
    navigationStart.current = performance.now();
    if (nextSeat !== seat && !visitedOverview.current) onInspect(nextSeat);
    if (nextSeat === null) visitedOverview.current = true;
    positions.current.set(page, viewport().scrollTop);
    setTreasureLost(false);
    setSeat(nextSeat);
    if (nextCategory !== category) {
      localStorage.setItem(CATEGORY_KEY, nextCategory);
      setCategory(nextCategory);
    }
  }

  useLayoutEffect(() => {
    if (scrollRoot.current !== null) viewport().scrollTop = positions.current.get(page) ?? 0;
    const gameId = useGameStore.getState().snapshot?.gameId;
    if (gameId !== undefined && navigationStart.current !== null)
      recordFrameWork(gameId, "detailCommitWait", navigationStart.current);
    navigationStart.current = null;
  }, [page]);

  const player = seat === null ? null : warlords[seat];
  // 切签、默认选中和改选共用同一次归组。
  const treasureGroups = useMemo(
    () => (player !== null && category === "treasure" ? groupHeldTreasures(player.treasures) : []),
    [player, category],
  );

  // 首次查看与失宝回退都选定首件，之后持有同款就继续保留。
  let nextChoices = treasureChoices;
  for (const [seatIndex, warlord] of warlords.entries()) {
    const previousId = treasureChoices.get(seatIndex);
    const viewingTreasures = seatIndex === seat && category === "treasure";
    if (previousId === undefined && !viewingTreasures) continue;
    // 其他已查阅席位只核对原选品是否仍在，失去最后一件才重排。
    if (
      !viewingTreasures &&
      warlord.treasures.some(({ id }) => treasureCatalogEntryOf(id).id === previousId)
    )
      continue;
    const groups = viewingTreasures ? treasureGroups : groupHeldTreasures(warlord.treasures);
    const selected = groups.find(({ id }) => id === previousId) ?? groups[0];
    if (selected?.id === previousId) continue;
    if (viewingTreasures && previousId !== undefined) setTreasureLost(true);
    if (nextChoices === treasureChoices) nextChoices = new Map(treasureChoices);
    if (selected === undefined) nextChoices.delete(seatIndex);
    else nextChoices.set(seatIndex, selected.id);
  }
  if (nextChoices !== treasureChoices) setTreasureChoices(nextChoices);

  const treasureId = seat === null ? undefined : nextChoices.get(seat);
  const selectedTreasure = treasureGroups.find(({ id }) => id === treasureId);
  const close = () => {
    if (seat !== null && visitedOverview.current) navigate(null);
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
              {player === null ? "玩家详情" : player.guohao}
            </DialogTitle>
            {player === null && (
              <span className="pile-price">目标身价 {formatMoney(targetNetWorth)}</span>
            )}
            {player !== null && <DetailCategories />}
            {selectedTreasure !== undefined && (
              <span className="pile-price">
                指导价 {formatMoney(guidePriceOf(selectedTreasure.treasure.level))}
              </span>
            )}
          </header>
          <RoundClose testid={TESTIDS.modalClose} />
          {seat !== null && player !== null && (
            <SeatSummary
              player={player}
              seatBoard={seatBoard}
              seat={seat}
              standing={standings && standings[seat]}
              won={winner === player.id}
            />
          )}
          {treasureLost && (
            <p role="status" className="m-0 text-sm text-gold">
              原选珍宝已离手
            </p>
          )}
          <ScrollArea className="zl-scroll" ref={scrollRoot}>
            {seat === null || player === null ? (
              <WarlordsTable
                warlords={warlords}
                winner={winner}
                standings={standings}
                seatBoard={seatBoard}
                selfSeat={selfSeat}
                activeSeat={activeSeat}
              />
            ) : (
              <>
                <Tabs.Panel value="skill" keepMounted>
                  {category === "skill" && (
                    <SeatSkills key={seat} heldSkills={player.heldSkills} round={round} />
                  )}
                </Tabs.Panel>
                <Tabs.Panel value="city" keepMounted>
                  {category === "city" && (
                    <CityLedger
                      rows={readOwnedCities(seatBoard, seat)}
                      onInspectCity={(index) => {
                        onInspectCity(index);
                        setCityIndex(index);
                      }}
                    />
                  )}
                </Tabs.Panel>
                <Tabs.Panel value="cash" keepMounted>
                  {readingCash && (
                    <SeatCashLedger
                      key={seat}
                      seat={seat}
                      board={seatBoard}
                      groups={visibleGroups}
                      history={history}
                      onInspectCity={onInspectCity}
                      round={round}
                    />
                  )}
                </Tabs.Panel>
                <Tabs.Panel value="cards" keepMounted>
                  {category === "cards" && (
                    <SeatCardHistory
                      key={seat}
                      seat={seat}
                      board={seatBoard}
                      groups={visibleGroups}
                    />
                  )}
                </Tabs.Panel>
                <Tabs.Panel value="treasure" keepMounted>
                  {category === "treasure" && (
                    <SeatTreasures
                      groups={treasureGroups}
                      selectedId={selectedTreasure?.id}
                      onSelect={(id) => {
                        setTreasureLost(false);
                        setTreasureChoices((choices) => new Map(choices).set(seat, id));
                      }}
                    />
                  )}
                </Tabs.Panel>
              </>
            )}
          </ScrollArea>
          <SeatNavigation seat={seat} warlords={warlords} navigate={navigate} />
        </Tabs.Root>
        {cityIndex !== null && (
          <CityQuickLookDialog
            returnTo="玩家详情"
            city={seatBoard.cities[cityIndex]}
            seats={seatBoard.seats}
            round={round}
            onClose={() => setCityIndex(null)}
          />
        )}
      </DialogContent>
    </Dialog>
  );
});
