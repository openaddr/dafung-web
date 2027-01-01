// 组件收口：正文和底栏共用 Base UI Tabs，抉择临时接管正文。
import { Tabs } from "@base-ui/react/tabs";
import { useLayoutEffect, useRef, useState, type ReactNode, type Ref } from "react";
import type { SeatView } from "@app/store/gameStore";
import { CityRewardIcon } from "@app/fx/CityRewardMarks";
import type { trendDraws } from "@app/fx/hand-draw";
import type { contestStandings } from "@app/fx/contest-standings";
import { BroadcastSeat } from "./BroadcastLine";
import { HandIcon } from "./HandIcon";
import { Sym } from "../shared/Sym";
import { WORLD_TRENDS, type PublicTrend } from "@dafung/core/engine/world-trend";
import { formatMoney } from "@dafung/core/engine/money";
import type { expansionReceipt } from "./match-seats";
import type { ResourceTab } from "./PileButtons";
import { TESTIDS } from "./testids";
import { TrendStandings } from "./TrendStandings";

type TrendView = Pick<SeatView, "seat" | "jinnang"> &
  Pick<SeatView["snapshot"], "players" | "round"> & {
    trend: PublicTrend;
    standings: ReturnType<typeof contestStandings>;
    expansion: ReturnType<typeof expansionReceipt>;
    draws: ReturnType<typeof trendDraws>;
  };

interface MatchPanelProps {
  heading: ReactNode;
  trendView: TrendView | null;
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
function TrendNotice({ view }: { view: TrendView }) {
  const { trend, round, players, expansion, draws } = view;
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
  const fromSeat = (seat: number) => (
    <>
      <BroadcastSeat seat={players[seat]} />
      <Sym name="back" size={12} className="rotate-180 text-gold-bright" />
    </>
  );
  const names = (seats: readonly number[]) => seats.map((seat) => players[seat].guohao).join("、");
  const { name, phase, startRound, endRound } = trend;
  const period =
    startRound === endRound ? `第 ${startRound} 轮` : `第 ${startRound} 至 ${endRound} 轮`;
  let aside = period;
  const definition = WORLD_TRENDS[name];
  let effect: ReactNode = definition.effect;
  let description: string = definition.description;
  if (draws?.origin === "trend-rest") {
    const eligible = draws.seats;
    const bankrupt = players[view.seat].isBankrupt;
    aside = bankrupt ? "本席已破产" : eligible.includes(view.seat) ? "本席未进攻" : "本席已进攻";
    const supply = eligible.length === 0 ? "无人可领" : "可领补给";
    description = `${aside}，${supply}${names(eligible)}。${definition.description}`;
    effect = (
      <>
        {supply} {seals(eligible)}
      </>
    );
  } else if (expansion && expansion.transfers.length) {
    const { transfers, received, turn } = expansion;
    const when = `第 ${turn} 回合`;
    aside = received && transfers.every(({ seat }) => seat !== view.seat) ? "本席已领" : when;
    const detail = transfers
      .map(({ city, seat, from, result }) => {
        const origin =
          from === null ? "购地，" : from === undefined ? "" : `${players[from].guohao}失城，`;
        const outcome =
          typeof result === "number"
            ? `${seat === view.seat ? "本席已领" : "获奖"} ${formatMoney(result)}`
            : result;
        return `${origin}${players[seat].guohao}取得${city}，${outcome}`;
      })
      .join("。");
    description = `${when}，${detail}。${definition.description}`;
    effect = transfers.map(({ city, seat, from, result }) => (
      <span key={city} className="match-trend-transfer">
        {from === null ? "购" : from !== undefined && fromSeat(from)}
        <BroadcastSeat seat={players[seat]} />
        {city}{" "}
        {typeof result === "number" ? (
          <span className="text-money">
            <CityRewardIcon kind="expansion" />+{formatMoney(result)}
          </span>
        ) : (
          <span className="text-paper-dim">{result}</span>
        )}
      </span>
    ));
  } else if (expansion?.received) {
    effect = `本席已领 ${formatMoney(WORLD_TRENDS.开疆拓土.cash)}`;
    description = `${effect}。${definition.description}`;
  } else if (draws && draws.origin !== "trend-pursuit") {
    const { seats, count, round: earnedRound, opening, origin } = draws;
    const skip = "因兵粮寸断跳过摸牌";
    const verb = origin === "harvest" ? "摸牌" : "成交补牌";
    let gain = count === null ? skip : `${verb} ${count} 张`;
    const extra = draws.origin === "harvest" ? draws.extra : 0;
    if (extra) gain += `，含加摸 ${extra} 张`;
    if (count === 0) gain += "，锦囊已空";
    const when = `第 ${earnedRound} 轮`;
    const next = opening
      ? players[opening.seat].guohao + (opening.count === null ? skip : `摸牌 ${opening.count} 张`)
      : "";
    aside = opening ? next : when;
    description = `${when}，${names(seats)}${gain}。${next && next + "。"}${definition.description}`;
    effect = (
      <>
        {seals(seats)}
        {count === null ? (
          "兵粮寸断 · 跳过摸牌"
        ) : count === 0 ? (
          "锦囊已空"
        ) : (
          <span className="text-gold-bright">
            {verb} {count - extra}
            {extra > 0 && <span className="text-money"> +{extra}</span>} 张
          </span>
        )}
      </>
    );
  } else if (draws) {
    const { target, transfer } = draws;
    const limit = WORLD_TRENDS.文和乱武.drawCount;
    const status = target === null ? "无人被追击" : `追击目标 ${players[target].guohao}`;
    const reward =
      target === view.seat
        ? "本席再攻不领牌"
        : `${target === null ? "首攻" : "追击成功"}最多摸 ${limit} 张`;
    const mark =
      target === null ? (
        status
      ) : (
        <>
          <Sym name="target" className="text-gold-bright" />
          <BroadcastSeat seat={players[target]} />
        </>
      );
    if (transfer) {
      const { from, count } = transfer;
      aside = count === null ? "只换目标" : from === null ? "首攻" : "追击";
      const reason = count === null ? "未伤及原目标" : count < limit ? "余牌不足" : "";
      effect = (
        <span className="match-trend-transfer">
          {from !== null && fromSeat(from)}
          {mark}
          {count !== null && (
            <span className="inline-flex items-center text-gold-bright">
              <HandIcon crossed={false} />
              {count > 0 && "+"}
              {count}
            </span>
          )}
          {reason}
        </span>
      );
      const result = [
        from !== null && `原目标 ${players[from].guohao}`,
        status,
        count === null ? aside : `${aside}得 ${count} 张`,
        reason,
        reward,
      ]
        .filter(Boolean)
        .join("，");
      description = `${result}。${definition.description}`;
    } else {
      aside = target === view.seat ? "再攻不补牌" : target === null ? "首攻" : "追击";
      effect = (
        <span className="match-trend-transfer">
          {mark}
          {target !== view.seat && (
            <>
              最多
              <HandIcon crossed={false} />
              {limit}
            </>
          )}
        </span>
      );
      description = `${status}，${reward}。${definition.description}`;
    }
  } else if (trend.stratagem !== undefined) {
    const { cardId, usedSeats } = trend.stratagem;
    const play = view.jinnang?.pendingJinnang ?? view.jinnang?.selectedOption;
    const used = usedSeats.includes(view.seat);
    aside = used ? "已用" : "余 1 次";
    if (play?.asCardId !== undefined) {
      const original = "cardId" in play ? play.cardId : play.id;
      effect = `${original}当作${cardId}`;
    } else effect = cardId;
    description = `${effect}，本轮${aside}，${definition.description}`;
  }
  const state = phase === "announced" ? "预告" : `剩 ${endRound - round + 1} 轮`;
  const spokenState = phase === "active" ? `生效中，含本轮${state}` : "预告，尚未生效";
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
  const hasTrend = trendView !== null;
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
  const together = short && handVisible;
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
          {hasTrend && <TrendNotice view={trendView} />}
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
