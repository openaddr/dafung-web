// 组件收口：整行展开使用 shadcn/Base UI Collapsible。
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@app/components/ui/collapsible";
import { useFxStore } from "@app/fx/fxStore";
import { marchTurn } from "@app/fx/useMarch";
import { visibleStrikeAction } from "@app/fx/recent-broadcast";
import type { CitySettlementRow } from "@app/fx/city-settlement";
import type { BroadcastNotice } from "@app/fx/broadcast-notice";
import type { BroadcastAction, BroadcastGroup, BroadcastMarch } from "@app/fx/recent-broadcast";
import { fullDefenseOf } from "@dafung/core/engine/defense";
import { formatMoney } from "@dafung/core/engine/money";
import { pindianValue } from "@dafung/core/engine/pindian";
import type { SeatBoard } from "@dafung/core/protocol/seat-queries";
import { useLayoutEffect } from "react";
import { useStore, type StoreApi } from "zustand";
import { BroadcastLineCopy, type BroadcastLineSummary } from "./BroadcastLine";
import { CitySettlementPanel, signedMoney } from "./CitySettlementPanel";
import { arrivalGain, marchArrivalVerb, marchInterceptionText } from "./MarchPanel";
import { TreasureExploration, explorationSummary, pindianPoints } from "./TreasureExploration";

function groupLabel({ kind, round, turn }: BroadcastGroup) {
  if (kind === "roundStart") return `第 ${round} 轮开始`;
  if (kind === "roundEnd") return `第 ${round} 轮结算`;
  return `第 ${turn} 回合`;
}

function moneyFigure(amount: number): Pick<BroadcastLineSummary, "figure" | "figureColor"> {
  return {
    figure: signedMoney(amount),
    figureColor: amount < 0 ? "text-danger" : "text-attr-cash",
  };
}

function marchSummary(
  march: BroadcastMarch,
  board: SeatBoard,
  supply?: number,
): BroadcastLineSummary {
  const { arrival, die, passedDraws, arrivedDraws } = march;
  const seat = board.seats[march.seat];
  if (arrival === null) {
    return {
      seat,
      title: die === null ? "途经己城" : "掷骰",
      figure: die === null ? undefined : `${die} 点`,
    };
  }
  const drawCount = arrivedDraws.reduce((count, draw) => count + draw.count, 0);
  const passed = passedDraws.at(-1);
  return {
    seat,
    title: `${marchArrivalVerb(arrival)}${arrival.cityName}`,
    secondary:
      marchInterceptionText(arrival) ??
      arrivalGain(drawCount, supply) ??
      (passed === undefined ? undefined : `${passed.cityName} · 锦囊 +${passed.count}`),
    figure:
      march.totalSteps === null
        ? `${arrival.walked} 格`
        : `骰 ${die} · ${arrival.walked}/${march.totalSteps}`,
  };
}

function noticeSummary(
  { seat, title, figure }: BroadcastNotice,
  board: SeatBoard,
): BroadcastLineSummary {
  const summary = { title, seat: seat === null ? undefined : board.seats[seat] };
  if (figure === undefined) return summary;
  if (figure.kind === "money") return { ...summary, ...moneyFigure(figure.amount) };
  return { ...summary, figure: `${figure.count} 张` };
}

/** 只汇总本次行动已揭晓的城池奖励。失银、交割与轮末收入各有独立回执。 */
function cityRewards(cities: CitySettlementRow[], board: SeatBoard) {
  const rewards = new Map<number, number>();
  for (const city of cities) {
    for (const { seat, amount, kind } of city.cash) {
      if (kind === "damage" || kind === "conquest" || kind === "pool")
        rewards.set(seat, (rewards.get(seat) ?? 0) + amount);
    }
  }
  if (rewards.size === 0) return null;
  return (
    <span className="flex flex-wrap gap-x-2 text-attr-cash">
      {Array.from(rewards, ([seat, amount]) => (
        <span key={seat}>
          {board.seats[seat].guohao} {signedMoney(amount)}
        </span>
      ))}
    </span>
  );
}

function actionSummary(
  action: BroadcastAction,
  board: SeatBoard,
  supplyPending: boolean,
): BroadcastLineSummary {
  const { source, receipts, march, exploration, duel } = action;
  const actor = source.seat === null ? undefined : board.seats[source.seat];
  const trade = receipts.find((entry) => entry.kind === "trade");
  if (trade !== undefined) {
    const city = trade.arrival === null ? null : board.cities[trade.arrival.tileIndex].tile.name;
    return {
      seat: board.seats[trade.buyerSeat],
      title: `珍宝成交 · 付给${board.seats[trade.sellerSeat].guohao}`,
      secondary: city === null ? trade.treasure.name : `${city} · ${trade.treasure.name}`,
      ...moneyFigure(-trade.price),
    };
  }
  if (exploration !== null) return explorationSummary(exploration);
  if (march !== null) {
    const supply = receipts.find((r) => r.kind === "landingCash" && r.reason === "supply");
    return marchSummary(
      march,
      board,
      !supplyPending && supply?.kind === "landingCash" ? supply.amount : undefined,
    );
  }
  if (duel !== null) {
    const winner = duel.sides.find(({ seat }) => seat === duel.winnerSeat);
    if (duel.winnerSeat !== null && winner === undefined) throw new Error("拼点结果缺少胜出席");
    return winner === undefined
      ? { title: "决胜拼点", secondary: "平局" }
      : {
          seat: board.seats[winner.seat],
          title: "决胜拼点胜出",
          figure: `${pindianValue(winner.roll, winner.bonus)} 点`,
        };
  }
  const round = receipts.find((entry) => entry.kind === "round");
  if (round !== undefined) {
    const recipients = new Set(round.cash.map(({ seat }) => seat)).size;
    return {
      seat: "轮",
      title: `第 ${round.number} 轮结算`,
      secondary: recipients > 0 ? `${recipients} 席守城收益` : undefined,
    };
  }
  const clearance = receipts.find((entry) => entry.kind === "bankruptcy");
  if (clearance !== undefined) {
    return {
      seat: board.seats[clearance.seat],
      title: "清偿完成",
      secondary:
        clearance.saleProceeds > 0 ? `变卖所得 ${formatMoney(clearance.saleProceeds)}` : undefined,
      figure: `余 ${formatMoney(clearance.cashAfter)}`,
    };
  }

  const notices = receipts.filter((entry) => entry.kind === "notice");
  const response = notices
    .filter(({ response }) => response?.kind === "restored" || response?.kind === "voided")
    .at(-1);
  const lead = response ?? notices[0];
  const cities = receipts.filter((entry) => entry.kind === "city");
  const firstCity = cities[0];
  if (firstCity !== undefined) {
    // 这里只读已揭晓的城况回执。当前持有记录可能已是下一次易主后的结果。
    const names = Array.from(
      new Set(
        cities.map(({ tileIndex, conquest, holding }) => {
          const name = board.cities[tileIndex].tile.name;
          if (!conquest) return name;
          const owner = holding === null ? "无主" : board.seats[holding!.seat].guohao;
          return `${name} ${board.seats[conquest.formerOwner].guohao}→${owner}`;
        }),
      ),
    );
    const [name] = names;
    const cityActor = firstCity.actorSeat === null ? actor : board.seats[firstCity.actorSeat];
    if (firstCity.origin === undefined && !firstCity.resumedPayment) {
      const purchase = firstCity.cash.find(({ kind }) => kind === "purchase");
      const { holding } = firstCity;
      return {
        seat: cityActor,
        title: purchase === undefined ? `${name} · ${firstCity.change}` : `购得${name}`,
        secondary:
          holding == null
            ? undefined
            : `${holding.level} 级 · 防御 ${holding.defense}/${fullDefenseOf(holding.level)}`,
        ...(purchase !== undefined && moneyFigure(purchase.amount)),
      };
    }
    const title =
      response?.response?.kind === "restored"
        ? `「${response.response.cardId}」恢复生效`
        : source.kind === "jinnang"
          ? `「${source.cardId}」生效`
          : lead === undefined
            ? firstCity.change
            : noticeSummary(lead, board).title;
    const capitalLoss = firstCity.cash.find((payment) => payment.kind === "capitalLoss");
    if (names.length === 1 && capitalLoss) {
      return {
        seat: board.seats[capitalLoss.seat],
        title: `${name} · 都城被攻陷`,
        secondary: (
          <>
            {cityActor === undefined ? title : `${cityActor.guohao} · ${title}`}
            {cityRewards(cities, board)}
          </>
        ),
        ...moneyFigure(capitalLoss.amount),
      };
    }
    const payment =
      cities.length === 1 &&
      firstCity.cash.length === 1 &&
      firstCity.cash[0].seat === firstCity.actorSeat
        ? firstCity.cash[0]
        : undefined;
    return {
      seat: cityActor,
      title,
      secondary: (
        <>
          <span className="whitespace-normal">{names.join("、")}</span>
          {!payment && cityRewards(cities, board)}
        </>
      ),
      ...(names.length > 1
        ? { figure: `${names.length} 城受击` }
        : payment !== undefined && moneyFigure(payment.amount)),
    };
  }
  const cash = receipts.find((entry) => entry.kind === "landingCash");
  if (cash !== undefined) {
    return {
      seat: board.seats[cash.seat],
      title: cash.reason === "stock" ? "商市行情" : "都城补给",
      secondary: cash.arrival === null ? undefined : board.cities[cash.arrival.tileIndex].tile.name,
      ...moneyFigure(cash.amount),
    };
  }
  if (!lead && source.kind === "jinnang") return { seat: actor, title: `打出「${source.cardId}」` };
  if (lead === undefined) throw new Error(`播报行动 ${action.id} 缺少公开回执`);
  return noticeSummary(lead, board);
}

function MarchReceipt({ march }: { march: BroadcastMarch }) {
  const { arrival, die, passedDraws, arrivedDraws } = march;
  const intercepted = arrival === null ? null : marchInterceptionText(arrival);
  return (
    <ul className="broadcast-facts">
      {die !== null && (
        <li>
          主骰 · {die} 点 · 计划 {march.totalSteps} 格
        </li>
      )}
      {arrival !== null && (
        <li>
          已行 {arrival.walked} 格{arrival.capitalHalt && " · 都城必停"}
        </li>
      )}
      {intercepted !== null && <li>{intercepted}</li>}
      {passedDraws.map(({ tileIndex, cityName, count }) => (
        <li key={`passed-${tileIndex}`}>
          {cityName} · 途经己城 · 锦囊 +{count}
        </li>
      ))}
      {arrivedDraws.map(({ tileIndex, cityName, count }) => (
        <li key={`arrived-${tileIndex}`}>
          {cityName} · 摸 {count} 张锦囊
        </li>
      ))}
    </ul>
  );
}

function hasActionDetail({ march, exploration, duel, receipts }: BroadcastAction): boolean {
  return (
    march !== null ||
    exploration !== null ||
    duel !== null ||
    receipts.length > 1 ||
    receipts.some(
      ({ kind }) =>
        kind === "city" || kind === "trade" || kind === "round" || kind === "bankruptcy",
    )
  );
}

function ActionDetail({ action, board }: { action: BroadcastAction; board: SeatBoard }) {
  const { march, exploration, duel, receipts } = action;
  return (
    <>
      {march !== null && <MarchReceipt march={march} />}
      {receipts.length > 0 && <CitySettlementPanel readout={receipts} seatBoard={board} />}
      {exploration !== null && <TreasureExploration event={exploration} />}
      {duel !== null && (
        <ul className="broadcast-facts" aria-label="各席拼点">
          {duel.sides.map(({ seat, roll, bonus }) => (
            <li key={seat}>
              {board.seats[seat].guohao} · {pindianPoints(roll, bonus)}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

export function RecentBroadcastPanel({
  store,
  seatBoard,
  expandedAction,
  onExpandedActionChange,
  onLayout,
}: {
  store: StoreApi<readonly BroadcastGroup[]>;
  seatBoard: SeatBoard;
  expandedAction: number | null;
  onExpandedActionChange: (
    actionId: number,
    open: boolean,
    pending: {
      march?: { seat: number; turn: number };
      strike: boolean;
      duel: boolean;
    },
  ) => void;
  onLayout: () => void;
}) {
  const groups = useStore(store);
  const strike = useFxStore((s) => s.strike);
  const marching = useFxStore((s) => s.marching);
  const supplies = useFxStore((s) => s.pendingSupplies);
  const pendingDuels = useFxStore((s) => s.pendingDuels);
  useLayoutEffect(onLayout, [
    groups,
    expandedAction,
    onLayout,
    strike,
    marching,
    supplies,
    pendingDuels,
  ]);
  return (
    <section aria-label="最近回合播报" className="recent-broadcast">
      {groups.map((group) => (
        <ol aria-label={groupLabel(group)} key={group.id} className="recent-broadcast-group">
          {group.actions.map((action) => {
            const { march, duel } = action;
            const pending =
              duel === null
                ? -1
                : pendingDuels.findIndex((ev) => ev.forVictory?.rolls === duel.sides);
            if (pending > 0) return null;
            const visible = visibleStrikeAction(action, strike);
            // 独立结算或尚未付清的公道买卖可能只有一条待揭晓的城况。
            if (
              visible !== action &&
              (action.source.kind === "settlement" || action.source.kind === "trade") &&
              visible.receipts.length === 0
            )
              return null;
            // 预锚后有时还在等上一组演出，此时摘要也不能提前给出终点。
            const moving =
              march !== null && marchTurn(seatBoard.seats[march.seat].id) === group.turn;
            const supplyPending =
              march !== null &&
              supplies.some(({ seat, turn }) => seat === march.seat && turn === group.turn);
            const summary =
              pending === 0
                ? { title: "决胜拼点" }
                : moving
                  ? marchSummary({ ...march, arrival: null }, seatBoard)
                  : actionSummary(visible, seatBoard, supplyPending);
            return (
              <li key={action.id} data-broadcast-action={action.id}>
                {hasActionDetail(action) ? (
                  <Collapsible
                    open={expandedAction === action.id}
                    onOpenChange={(open) =>
                      onExpandedActionChange(action.id, open, {
                        march:
                          moving || supplyPending
                            ? { seat: march.seat, turn: group.turn }
                            : undefined,
                        strike: visible !== action,
                        duel: pending === 0,
                      })
                    }
                  >
                    <CollapsibleTrigger className="broadcast-line" type="button">
                      <BroadcastLineCopy {...summary} expandable />
                    </CollapsibleTrigger>
                    <CollapsibleContent className="broadcast-detail">
                      <ActionDetail action={action} board={seatBoard} />
                    </CollapsibleContent>
                  </Collapsible>
                ) : (
                  <div className="broadcast-line">
                    <BroadcastLineCopy {...summary} />
                  </div>
                )}
              </li>
            );
          })}
        </ol>
      ))}
    </section>
  );
}
