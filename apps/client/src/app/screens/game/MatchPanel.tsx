// 组件收口：正文和底栏共用 Base UI Tabs，抉择临时接管正文。
import { Tabs } from "@base-ui/react/tabs";
import { useLayoutEffect, useRef, useState, type ReactNode, type Ref } from "react";
import type { SeatView } from "@app/store/gameStore";
import type { trendDraws } from "@app/fx/hand-draw";
import type { contestStandings } from "@app/fx/contest-standings";
import { BroadcastSeat } from "./BroadcastLine";
import { Sym } from "../shared/Sym";
import { restSeatsOf } from "@dafung/core/engine/trend-rest";
import { BONUS_DRAW_NAME } from "@dafung/core/engine/game-events";
import { JINNANG_TURN_DRAW } from "@dafung/core/engine/jinnang";
import { WORLD_TRENDS } from "@dafung/core/engine/world-trend";
import { formatMoney } from "@dafung/core/engine/money";
import type { expansionReceipt } from "./match-seats";
import type { ResourceTab } from "./PileButtons";
import { TESTIDS } from "./testids";
import { TrendStandings } from "./TrendStandings";

type TrendView = Pick<SeatView, "snapshot" | "seat" | "jinnang"> & {
  standings: ReturnType<typeof contestStandings>;
};

interface MatchPanelProps {
  heading: ReactNode;
  trendView: TrendView | null;
  expansion: ReturnType<typeof expansionReceipt>;
  draws: ReturnType<typeof trendDraws>;
  handVisible: boolean;
  children: ReactNode;
  /** 播报、资源和快查在同一正文视口保存各自的滚动位置。 */
  contentRef?: Ref<HTMLDivElement>;
  context?: ReactNode;
  onBroadcastScroll?: () => void;
  resourceTab: ResourceTab;
  onResourceTabChange: (tab: ResourceTab) => void;
  actions: ReactNode;
  restore: ReactNode;
  resources: ReactNode;
}

/** 与当前轮次相关的公开规则排在候选、资源和播报之前，不占用操作按钮。 */
function TrendNotice({
  view,
  draws,
  expansion,
}: { view: TrendView } & Pick<MatchPanelProps, "draws" | "expansion">) {
  const { trend, round, players } = view.snapshot;
  if (view.standings !== null)
    return (
      <TrendStandings
        key={view.standings.contest.startRound}
        {...view.standings}
        players={players}
        round={round}
        selfSeat={view.seat}
      />
    );
  const seals = (seats: readonly number[]) =>
    seats.map((seat) => <BroadcastSeat key={seat} seat={players[seat]} />);
  const names = (seats: readonly number[]) => seats.map((seat) => players[seat].guohao).join("、");
  if (draws && draws.origin !== "trend-pursuit") {
    const { seats, count, round: earnedRound, opening, origin } = draws;
    const name = origin === "harvest" ? "五谷丰登" : BONUS_DRAW_NAME[origin];
    const skip = "因兵粮寸断跳过摸牌";
    const verb = {
      harvest: "摸牌",
      "trend-trade": "成交补牌",
      "trend-rest": seats.length > 1 ? "各得" : "得",
    }[origin];
    let gain = count === null ? skip : `${verb} ${count} 张`;
    if (origin === "harvest" && count !== null && count > JINNANG_TURN_DRAW)
      gain += `，含加摸 ${count - JINNANG_TURN_DRAW} 张`;
    if (count === 0) gain += origin === "trend-rest" ? "，不足均分" : "，锦囊已空";
    const state = trend === null ? "已结束" : `剩 ${trend.endRound - round + 1} 轮`;
    const when = `第 ${earnedRound} 轮${origin === "trend-rest" ? "末" : ""}`;
    const next = opening
      ? players[opening.seat].guohao + (opening.count === null ? skip : `摸牌 ${opening.count} 张`)
      : "";
    return (
      <div
        className="match-trend"
        data-testid={TESTIDS.worldTrend}
        role="status"
        aria-atomic="true"
        aria-label={`天下大势，${name}，${state}，${when}，${names(seats)}${gain}。${next}`}
      >
        <span aria-hidden>
          {name} · {state}
        </span>
        <span aria-hidden>{opening ? next : when}</span>
        <span aria-hidden>
          {origin === "trend-rest" && "轮末 "}
          {seals(seats)}
          <span className="text-gold-bright">{gain}</span>
        </span>
      </div>
    );
  }
  const paid = `本席已领 ${formatMoney(WORLD_TRENDS.开疆拓土.cash)}`;
  if (expansion && expansion.rewards.length) {
    const { rewards, received } = expansion;
    const state = trend === null ? "已结束" : `剩 ${trend.endRound - round + 1} 轮`;
    const when = `第 ${rewards[0].turn} 回合`;
    const detail = rewards
      .map(
        ({ city, seat, amount }) =>
          `${players[seat].guohao}取得${city}，${seat === view.seat ? "本席已领" : "获奖"} ${formatMoney(amount)}`,
      )
      .join("。");
    return (
      <div
        className="match-trend"
        data-testid={TESTIDS.worldTrend}
        role="status"
        aria-atomic="true"
        aria-label={`天下大势，开疆拓土，${state}，${when}，${detail}。${WORLD_TRENDS.开疆拓土.description}`}
      >
        <span aria-hidden>开疆拓土 · {state}</span>
        <span aria-hidden>{received ? "本席已领" : when}</span>
        <span aria-hidden>
          {rewards.map(({ city, seat, amount }) => (
            <span key={seat} className="whitespace-nowrap">
              <BroadcastSeat seat={players[seat]} />
              {city} <span className="text-money">+{formatMoney(amount)}</span>
            </span>
          ))}
        </span>
      </div>
    );
  }
  if (trend === null) return null;
  const { name, phase, startRound, endRound } = trend;
  const period =
    startRound === endRound ? `第 ${startRound} 轮` : `第 ${startRound} 至 ${endRound} 轮`;
  let aside = period;
  const definition = WORLD_TRENDS[name];
  let effect: ReactNode = definition.effect;
  let description: string = definition.description;
  const eligible = restSeatsOf(trend, players);
  if (eligible !== null) {
    const bankrupt = players[view.seat].isBankrupt;
    aside = bankrupt ? "本席已破产" : eligible.includes(view.seat) ? "本席未进攻" : "本席已进攻";
    const supply = eligible.length === 0 ? "无人可领" : "可领补给";
    description = `${aside}，${supply}${names(eligible)}。${definition.description}`;
    effect = (
      <>
        {supply} {seals(eligible)}
        {eligible.length > 0 && (
          <span className="whitespace-nowrap">轮末最多 {WORLD_TRENDS.休养生息.drawCount} 张</span>
        )}
      </>
    );
  }
  if (expansion?.received) {
    effect = paid;
    description = `${effect}。${definition.description}`;
  }
  if (draws) {
    const { target, transfer } = draws;
    const limit = WORLD_TRENDS.文和乱武.drawCount;
    const status = target === null ? "无人被追击" : `追击目标 ${players[target].guohao}`;
    const reward =
      target === view.seat
        ? "本席再攻不领牌"
        : `${target === null ? "首攻" : "追击成功"}最多摸 ${limit} 张`;
    let detail = reward;
    if (transfer) {
      const { from, count } = transfer;
      aside = count === null ? "只换目标" : `${from === null ? "首攻" : "追击"}得 ${count} 张`;
      if (count === null) detail = "未伤及原目标";
      else if (count < limit) detail = "余牌不足";
      else if (target !== view.seat) detail = "";
    }
    const from = transfer?.from;
    effect = (
      <>
        {typeof from === "number" && (
          <>
            {seals([from])}
            <Sym name="back" size={12} className="inline-block rotate-180" />
          </>
        )}
        {target === null ? (
          status
        ) : (
          <>
            <Sym name="target" className="inline-block text-gold-bright" />
            追击目标 {seals([target])}
          </>
        )}
        {detail && ` · ${detail}`}
      </>
    );
    const result = [
      typeof from === "number" && `原目标 ${players[from].guohao}`,
      transfer && aside,
      status,
      detail,
      detail !== reward && reward,
    ]
      .filter(Boolean)
      .join("，");
    description = `${result}。${definition.description}`;
  }
  if (trend.stratagem !== undefined) {
    const { cardId, usedSeats } = trend.stratagem;
    const play = view.jinnang?.pendingJinnang ?? view.jinnang?.selectedOption;
    const used = usedSeats.includes(view.seat);
    if (play?.asCardId !== undefined) {
      const original = "cardId" in play ? play.cardId : play.id;
      effect = `${original}当作${cardId}`;
    } else {
      effect = `${cardId} · 本轮${used ? "已用" : "剩 1 次"}`;
    }
    description = `${effect}，${definition.description}`;
  }
  const state = phase === "announced" ? "预告" : `剩 ${endRound - round + 1} 轮`;
  const spokenState = phase === "active" ? `生效中，含本轮${state}` : state;
  return (
    <div
      className="match-trend"
      data-testid={TESTIDS.worldTrend}
      role="status"
      aria-atomic="true"
      aria-label={`天下大势，${name}，${spokenState}，${period}，${description}`}
    >
      <span aria-hidden>
        {name} · {state}
      </span>
      <span aria-hidden>{aside}</span>
      <span aria-hidden>{effect}</span>
    </div>
  );
}

/** 右栏的正文可滚动，操作和资源入口固定在同一处。 */
export function MatchPanel({
  heading,
  trendView,
  expansion,
  draws,
  handVisible,
  children,
  contentRef,
  context,
  onBroadcastScroll,
  resourceTab,
  onResourceTabChange,
  actions,
  restore,
  resources,
}: MatchPanelProps) {
  const panel = useRef<HTMLDivElement>(null);
  const hasTrend =
    trendView !== null &&
    (trendView.snapshot.trend !== null ||
      expansion !== null ||
      trendView.snapshot.trendContest !== null ||
      draws !== null);
  const [short, setShort] = useState(false);
  useLayoutEffect(() => {
    const root = panel.current!;
    function measure() {
      const height = root.clientHeight;
      // 把两行行军读数计入矮屏阈值，牌架在换格、抵达时沿用同一滚动视口。
      setShort(height > 0 && height < (hasTrend ? 290 : 250));
    }
    measure();
    const resize = new ResizeObserver(measure);
    resize.observe(root);
    return () => resize.disconnect();
  }, [hasTrend]);
  // 矮屏上活动、手牌和牌文一起滚动。位置记忆、入手提示和暂收都只读这个视口。
  const together = short && handVisible && trendView !== null;
  const viewport = { ref: contentRef, "data-peek-scroll": "" };
  return (
    <aside className="match-wing" aria-label="对局操作">
      {heading}
      <Tabs.Root
        ref={panel}
        className="match-panel"
        value={resourceTab}
        onValueChange={onResourceTabChange}
      >
        <div className="match-panel-body" {...(together && viewport)}>
          {trendView !== null && (
            <TrendNotice view={trendView} draws={draws} expansion={expansion} />
          )}
          {context}
          <div
            className="match-panel-content"
            {...(!together && viewport)}
            data-broadcast-scroll={onBroadcastScroll === undefined ? undefined : ""}
            tabIndex={onBroadcastScroll === undefined ? undefined : -1}
            onScroll={onBroadcastScroll}
          >
            {children}
          </div>
          {(actions != null || restore != null) && (
            <div className="match-panel-footer">
              {restore}
              {actions}
            </div>
          )}
        </div>
        {resources}
      </Tabs.Root>
    </aside>
  );
}
