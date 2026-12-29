// 组件收口：整行展开使用 shadcn/Base UI Collapsible，加载历史使用 Base UI Button。
import { Button } from "@base-ui/react/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@app/components/ui/collapsible";
import { useGameStore } from "@app/store/gameStore";
import { useFxStore, type ExplorationStep } from "@app/fx/fxStore";
import { duelTitle } from "@app/fx/presentation";
import { hasMarchTurn } from "@app/fx/useMarch";
import { visibleBroadcast, visibleStrikeAction } from "@app/fx/recent-broadcast";
import { inspectedPayments } from "@app/fx/settlement-reading";
import type { StrikePlayback } from "@app/fx/city-strike";
import {
  cityDecisionReading,
  cityLevelReading,
  type CitySettlementRow,
} from "@app/fx/city-settlement";
import type { BroadcastNotice } from "@app/fx/broadcast-notice";
import type { BroadcastAction, BroadcastGroup, BroadcastMarch } from "@app/fx/recent-broadcast";
import { fullDefenseOf } from "@dafung/core/engine/defense";
import { formatMoney } from "@dafung/core/engine/money";
import { pindianValue } from "@dafung/core/engine/pindian";
import type { SeatBoard } from "@dafung/core/protocol/seat-queries";
import { useLayoutEffect, useMemo } from "react";
import { useStore, type StoreApi } from "zustand";
import { BroadcastLineCopy, type BroadcastLineSummary } from "./BroadcastLine";
import type { useBroadcastReading } from "./broadcast-reading";
import { TESTIDS } from "./testids";
import {
  CitySettlementPanel,
  RoundIncome,
  signedMoney,
  upgradeSummary,
} from "./CitySettlementPanel";
import {
  marchReceiptText,
  marchArrivalVerb,
  marchBonusText,
  marchInterceptionText,
} from "./MarchPanel";
import { TreasureExploration, explorationSummary, pindianPoints } from "./TreasureExploration";

function groupLabel({ kind, round, turn }: BroadcastGroup) {
  if (kind === "opening") return "开局";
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
  const { arrival, die } = march;
  const seat = board.seats[march.seat];
  if (arrival === null) {
    return {
      seat,
      title: die === null ? "行军" : "掷骰",
      secondary: march.rollIncome,
      figure: die === null ? undefined : `${die} 点`,
    };
  }
  return {
    seat,
    title: `${marchArrivalVerb(arrival)}${arrival.cityName}`,
    secondary: marchReceiptText(
      { ...arrival, totalSteps: march.totalSteps },
      supply === undefined ? undefined : `补给 +${supply}`,
      march,
    ),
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
  const expansion = cities.flatMap((city) => city.cash.filter(({ kind }) => kind === "expansion"));
  for (const city of cities) {
    for (const { seat, amount, kind } of city.cash) {
      if (kind === "damage" || kind === "conquest" || kind === "pool")
        rewards.set(seat, (rewards.get(seat) ?? 0) + amount);
    }
  }
  if (rewards.size === 0 && expansion.length === 0) return null;
  return (
    <span className="flex flex-wrap gap-x-2 text-attr-cash">
      {Array.from(rewards, ([seat, amount]) => (
        <span key={seat}>
          {board.seats[seat].guohao} {signedMoney(amount)}
        </span>
      ))}
      {expansion.map(({ seat, amount }) => (
        <span key={`expansion-${seat}`}>
          开疆拓土 · {board.seats[seat].guohao} {signedMoney(amount)}
        </span>
      ))}
    </span>
  );
}

/** 切页和追读只查当时的城况回执，后续持有期已重新累计伤害。 */
function cityOutcome(row: CitySettlementRow, board: SeatBoard) {
  const { tileIndex, actorSeat, conquest, previous, holding } = row;
  if (previous && holding && previous.level > holding.level)
    return ` 降至${cityLevelReading(holding.level, holding.defense)}`;
  if (!conquest) return "";
  if (holding === undefined)
    throw new Error(`攻陷缺少归属回执：${board.cities[tileIndex].tile.name}`);
  const former = board.seats[conquest.formerOwner].guohao;
  const source = actorSeat === null ? null : board.seats[actorSeat].guohao;
  const hit = source === null ? "" : ` · ${source}最后一击`;
  if (holding === null) return ` ${former}→无主${hit} · 无人符合接管条件`;
  const owner = board.seats[holding.seat].guohao;
  const result = ` ${former}→${owner}${hit} · ${cityLevelReading(holding.level, holding.defense)}`;
  return conquest.decision
    ? `${result}\n${cityDecisionReading(conquest.decision, owner, source)}`
    : result;
}

/** 栏窄时先在技能名后换行，让国号与技能、收下的整张牌名各自连读。 */
function SkillOutcome({ label, text }: { label: string; text: string }) {
  return (
    <>
      <span className="whitespace-nowrap">{label}，</span>
      <span className="inline-block text-balance">{text}</span>
    </>
  );
}

function actionSummary(
  action: BroadcastAction,
  board: SeatBoard,
  supplyPending: boolean,
  explorationStep: ExplorationStep,
): BroadcastLineSummary {
  const { source, receipts, march, exploration, duel } = action;
  const actor = source.seat === null ? undefined : board.seats[source.seat];
  if (action.bankruptcy) {
    const { seat, title, secondary } = action.bankruptcy;
    return { seat: board.seats[seat], title, secondary };
  }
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
  if (exploration !== null) return explorationSummary(exploration, explorationStep);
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
      ? { title: duelTitle(duel.contest), secondary: "平局" }
      : {
          seat: board.seats[winner.seat],
          title: `${duelTitle(duel.contest)}胜出`,
          figure: `${pindianValue(winner.roll, winner.bonus)} 点`,
        };
  }
  const round = receipts.find((entry) => entry.kind === "round");
  if (round !== undefined) {
    return {
      seat: "轮",
      title: `第 ${round.number} 轮结算 · 守城收益`,
      secondary: <RoundIncome round={round} board={board} />,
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
    .filter(
      ({ response }) =>
        response?.kind === "restored" ||
        (response?.kind === "voided" && response.result.kind === "whole"),
    )
    .at(-1);
  const lead = response ?? notices[0];
  const cities = receipts.filter((entry) => entry.kind === "city");
  const firstCity = cities[0];
  if (firstCity !== undefined) {
    const name = board.cities[firstCity.tileIndex].tile.name;
    const count = new Set(cities.map((row) => row.tileIndex)).size;
    const cityActor = firstCity.actorSeat === null ? actor : board.seats[firstCity.actorSeat];
    if (firstCity.origin === undefined && !firstCity.resumedPayment) {
      const upgrade = source.kind === "settlement" && upgradeSummary(firstCity, board);
      if (upgrade) return upgrade;
      const purchase = firstCity.cash.find(({ kind }) => kind === "purchase");
      const reward = firstCity.cash.find(({ kind }) => kind === "expansion");
      const { holding } = firstCity;
      return {
        seat: cityActor,
        title: purchase === undefined ? `${name} · ${firstCity.change}` : `购得${name}`,
        secondary:
          holding == null
            ? undefined
            : `${holding.level} 级 · 防御 ${holding.defense}/${fullDefenseOf(holding.level)}${reward === undefined ? "" : ` · 开疆拓土 ${signedMoney(reward.amount)}`}`,
        ...(purchase !== undefined && moneyFigure(purchase.amount)),
      };
    }
    const protectionAt = (tileIndex: number) =>
      notices.find(
        ({ outcome }) => outcome?.kind === "protection" && outcome.tileIndex === tileIndex,
      );
    if (count === 1 && firstCity.origin === "burning") {
      const protection = protectionAt(firstCity.tileIndex);
      if (protection !== undefined) {
        if (firstCity.actorSeat === null) throw new Error(`燃烧到期缺少施火者：${name}`);
        return {
          ...noticeSummary(protection, board),
          secondary: (
            <>
              {board.seats[firstCity.actorSeat].guohao}施火 · {firstCity.change}
              {cityRewards(cities, board)}
            </>
          ),
        };
      }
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
    const borrowed = notices
      .map(({ outcome }) => outcome)
      .find((outcome) => outcome?.kind === "borrow");
    const collection = borrowed && (
      <span className="block">
        <SkillOutcome {...borrowed} />
      </span>
    );
    if (count === 1 && capitalLoss) {
      return {
        seat: board.seats[capitalLoss.seat],
        title: `${name} · 都城被攻陷`,
        secondary: (
          <>
            {cityActor === undefined ? title : `${cityActor.guohao} · ${title}`}
            {collection}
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
    const cause = count > 1 && firstCity.origin === "burning" ? "燃烧到期" : title;
    const sharedActor = cities.every(({ actorSeat }) => actorSeat === firstCity.actorSeat);
    return {
      seat: sharedActor ? cityActor : undefined,
      title: count > 1 ? `${cause} · ${count} 城受击` : title,
      secondary: (
        <>
          {cities.map((city) => {
            const protection = protectionAt(city.tileIndex)?.outcome;
            return (
              <span key={city.id} className="block whitespace-pre-line">
                {!sharedActor &&
                  city.actorSeat !== null &&
                  `${board.seats[city.actorSeat].guohao}${protection && city.origin === "burning" ? "施火" : ""} · `}
                {protection?.kind === "protection" ? (
                  <SkillOutcome {...protection} />
                ) : (
                  <span className="whitespace-nowrap">
                    {board.cities[city.tileIndex].tile.name}
                  </span>
                )}
                {cityOutcome(city, board)}
                {count > 1 && city.damageLoss && ` · ${city.damageLoss}`}
              </span>
            );
          })}
          {collection}
          {!payment && cityRewards(cities, board)}
        </>
      ),
      ...(payment !== undefined && moneyFigure(payment.amount)),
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
  const dismantled = notices.find(({ outcome }) => outcome?.kind === "dismantle")?.outcome;
  const detail = [
    lead.prevented,
    dismantled ? dismantled.text : action.targets && `目标 · ${action.targets}`,
  ]
    .filter(Boolean)
    .join(" · ");
  return {
    ...noticeSummary(lead, board),
    secondary: detail ? <span className="break-keep">{detail}</span> : undefined,
  };
}

function MarchReceipt({ march }: { march: BroadcastMarch }) {
  const { arrival, die } = march;
  const intercepted = arrival === null ? null : marchInterceptionText(arrival);
  return (
    <ul className="broadcast-facts">
      {die !== null && (
        <li>
          主骰 · {die} 点 · 计划 {march.totalSteps} 格
        </li>
      )}
      {march.bonuses && <li>{marchBonusText(march.bonuses)}</li>}
      {intercepted !== null && <li>{intercepted}</li>}
      {arrival !== null && (
        <li>
          已行 {arrival.walked} 格 · {arrival.cityName}
          {arrival.capitalHalt && " · 都城必停"}
        </li>
      )}
    </ul>
  );
}

/** 轮首和轮末沿用各自的因果序，仅在所属实际回合画一次题头。 */
function turnSections(groups: readonly BroadcastGroup[]) {
  const sections = new Map<number, BroadcastGroup[]>();
  for (const group of groups) {
    const section = sections.get(group.turn);
    if (section === undefined) sections.set(group.turn, [group]);
    // 校准重叠时实时组优先，保留它关联的在途演出。
    else if (!section.some(({ id }) => id === group.id)) section.push(group);
  }
  return Array.from(sections, ([turn, rows]) => ({
    turn,
    rows,
    owner: rows.find((group) => group.kind === "turn"),
  }));
}

function ActionDetail({ action, board }: { action: BroadcastAction; board: SeatBoard }) {
  const { march, exploration, duel, receipts } = action;
  return (
    <>
      {action.targets && <p className="break-keep">目标 · {action.targets}</p>}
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
  currentRound,
  currentTurn,
  history,
  seatBoard,
  expandedAction,
  onExpandedActionChange,
  onLayout,
}: {
  store: StoreApi<readonly BroadcastGroup[]>;
  currentRound: number;
  currentTurn: number | null;
  history: ReturnType<typeof useBroadcastReading>["history"];
  seatBoard: SeatBoard;
  expandedAction: number | null;
  onExpandedActionChange: (
    actionId: number,
    open: boolean,
    pending: {
      march?: { seat: number; turn: number };
      payments: StrikePlayback["pending"];
      exploration: BroadcastAction["exploration"];
    },
  ) => void;
  onLayout: () => void;
}) {
  const groups = useStore(store);
  const progress = useFxStore((s) => s.progress);
  const sections = useMemo(
    () => turnSections(visibleBroadcast(groups.concat(history.groups), progress)),
    [groups, history.groups, progress],
  );
  const gameId = useGameStore((state) => state.snapshot?.gameId);
  const strike = useFxStore((s) => s.strike);
  const pendingCards = useFxStore((s) => s.pendingPublicCards);
  const marching = useFxStore((s) => s.marching);
  const supplies = useFxStore((s) => s.pendingSupplies);
  const pendingDuels = useFxStore((s) => s.pendingDuels);
  const pendingExplorations = useFxStore((s) => s.pendingExplorations);
  const exploration = useFxStore((s) => s.treasureExploration);
  const step = useFxStore((s) => s.explorationStep);
  useLayoutEffect(onLayout, [
    groups,
    progress,
    history.groups,
    expandedAction,
    onLayout,
    strike,
    pendingCards,
    marching,
    supplies,
    pendingDuels,
    pendingExplorations,
    exploration,
    step,
  ]);
  return (
    <section aria-label="最近回合播报" className="recent-broadcast">
      {sections.map(({ turn, rows, owner }) => (
        <section
          className="broadcast-turn"
          key={turn}
          aria-current={
            owner?.round === currentRound && turn === currentTurn && turn > 0 ? "step" : undefined
          }
          data-broadcast-turn={turn}
          data-broadcast-game={gameId}
        >
          <div className="broadcast-turn-heading broadcast-line">
            <BroadcastLineCopy
              seat={owner?.seat === undefined ? undefined : seatBoard.seats[owner.seat]}
              title={turn === 0 ? "开局" : `第 ${rows[0].round} 轮`}
              figure={owner?.extra ? "额外回合" : undefined}
            />
          </div>
          {rows.map((group) => (
            <ol aria-label={groupLabel(group)} key={group.id} className="recent-broadcast-group">
              {group.actions.map((action) => {
                const { march, duel } = action;
                if (
                  action.exploration &&
                  pendingExplorations.some(
                    ({ event }) => event.outcome === action.exploration?.outcome,
                  )
                )
                  return null;
                const pending =
                  duel === null ? -1 : pendingDuels.findIndex((ev) => ev.rolls === duel.sides);
                if (pending > 0) return null;
                // 没有城损和实收的终判只关联原窗，不能让同批下一张牌一起落定。
                const { verdict } = action;
                const card = verdict && pendingCards.find((cue) => cue.verdict === verdict.event);
                const reading = !action.strike && !action.levy ? card?.reading : undefined;
                const visible =
                  card && !reading?.signal.aborted
                    ? {
                        ...action,
                        receipts: verdict.before.filter(
                          (row) =>
                            row.kind !== "notice" ||
                            row.seq === undefined ||
                            !progress ||
                            row.seq <= progress.seq,
                        ),
                      }
                    : visibleStrikeAction(action, strike, progress?.seq);
                // 独立结算或尚未付清的公道买卖可能只有一条待揭晓的城况。
                if (
                  visible !== action &&
                  (action.source.kind === "settlement" || action.source.kind === "trade") &&
                  visible.receipts.length === 0
                )
                  return null;
                // 预锚后有时还在等上一组演出，此时摘要也不能提前给出终点。
                const moving =
                  march !== null && hasMarchTurn(seatBoard.seats[march.seat].id, group.turn);
                const supplyPending =
                  march !== null &&
                  supplies.some(({ seat, turn }) => seat === march.seat && turn === group.turn);
                const detail =
                  pending === 0
                    ? { ...visible, duel: null }
                    : moving
                      ? {
                          ...visible,
                          march: { ...march, arrival: null },
                          receipts: march.beforeMove,
                        }
                      : supplyPending
                        ? {
                            ...visible,
                            receipts: visible.receipts.filter(
                              (row) => row.kind !== "landingCash" || row.reason !== "supply",
                            ),
                          }
                        : visible;
                const summary =
                  pending === 0
                    ? { title: duelTitle(duel!.contest) }
                    : moving
                      ? marchSummary({ ...march, arrival: null }, seatBoard)
                      : actionSummary(
                          visible,
                          seatBoard,
                          supplyPending,
                          exploration && exploration.outcome === action.exploration?.outcome
                            ? step
                            : "result",
                        );
                // 开局简报本身已含国号和实付金额，没有额外明细。
                if (group.kind === "opening")
                  return (
                    <li key={action.id} data-broadcast-action={action.id}>
                      <div className="broadcast-line">
                        <BroadcastLineCopy title={summary.title} />
                      </div>
                    </li>
                  );
                return (
                  <li
                    key={action.id}
                    data-broadcast-action={action.id}
                    data-turn-seat={
                      owner?.seat !== undefined && summary.seat === seatBoard.seats[owner.seat]
                        ? ""
                        : undefined
                    }
                  >
                    <Collapsible
                      open={expandedAction === action.id}
                      onOpenChange={(open) => {
                        if (open) reading?.abort();
                        onExpandedActionChange(action.id, open, {
                          march:
                            moving || supplyPending
                              ? { seat: march.seat, turn: group.turn }
                              : undefined,
                          payments: inspectedPayments(action, strike.pending),
                          exploration: action.exploration,
                        });
                      }}
                    >
                      <CollapsibleTrigger className="broadcast-line" type="button">
                        <BroadcastLineCopy {...summary} expandable />
                      </CollapsibleTrigger>
                      <CollapsibleContent className="broadcast-detail">
                        <ActionDetail action={detail} board={seatBoard} />
                      </CollapsibleContent>
                    </Collapsible>
                  </li>
                );
              })}
            </ol>
          ))}
        </section>
      ))}
      {history.failure !== undefined && (
        <p role="alert" className="text-danger">
          {history.failure}
        </p>
      )}
      {history.waiting ? (
        <p role="status" className="text-center text-paper-dim">
          等待公开播报…
        </p>
      ) : (
        history.hasMore && (
          <Button
            className="broadcast-earlier"
            data-testid={TESTIDS.broadcastEarlier}
            onClick={history.loadEarlier}
          >
            {history.failure === undefined ? "加载更多" : "重试"}
          </Button>
        )
      )}
    </section>
  );
}
