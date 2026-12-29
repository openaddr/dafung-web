// 组件收口：正文和底栏共用 Base UI Tabs，抉择临时接管正文。
import { Tabs } from "@base-ui/react/tabs";
import { useLayoutEffect, useRef, useState, type ReactNode, type Ref } from "react";
import type { SeatView } from "@app/store/gameStore";
import {
  expansionOf,
  pursuitTargetOf,
  restAttackersOf,
  WORLD_TRENDS,
} from "@dafung/core/engine/world-trend";
import type { ResourceTab } from "./PileButtons";
import { TESTIDS } from "./testids";
import { TrendStandings } from "./TrendStandings";

// 竞赛揭榜前只传公开快照，妙计回合另用本席的选牌状态。
type TrendView = Pick<SeatView, "snapshot" | "seat"> & { jinnang?: SeatView["jinnang"] };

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
  const { trend, trendContest, round, players } = view.snapshot;
  if (trendContest !== null)
    return (
      <TrendStandings
        key={trendContest.startRound}
        contest={trendContest}
        prize={view.snapshot.contestPrize}
        players={players}
        round={round}
        selfSeat={view.seat}
      />
    );
  if (trend === null) return null;
  const { name, phase, startRound, endRound } = trend;
  const definition = WORLD_TRENDS[name];
  let effect: string = definition.effect;
  let description: string = definition.description;
  const attackers = restAttackersOf(trend);
  if (attackers !== null) {
    const bankrupt = players[view.seat].isBankrupt;
    const attacked = attackers.includes(view.seat);
    const status = bankrupt ? "本席已破产" : attacked ? "本席已进攻" : "本席未进攻";
    effect = `${status} · ${bankrupt || attacked ? "本轮无补给" : definition.effect}`;
    description = `${effect}。${definition.description}`;
  }
  const expansion = expansionOf(trend);
  if (expansion !== null && expansion[view.seat].rewardedCity !== null) {
    effect = `本席已领 ${WORLD_TRENDS.开疆拓土.cash} 两`;
    description = `${effect}。${definition.description}`;
  }
  const target = pursuitTargetOf(trend);
  if (target !== undefined) {
    const status = target === null ? "无人被追击" : `追击目标 ${players[target].guohao}`;
    const reward =
      target === view.seat
        ? "本席再攻不领牌"
        : `${target === null ? "首攻" : "追击成功"}最多摸 ${WORLD_TRENDS.文和乱武.drawCount} 张`;
    effect = `${status} · ${reward}`;
    description = `${target === view.seat ? effect : status}。${definition.description}`;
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
  const period =
    startRound === endRound ? `第 ${startRound} 轮` : `第 ${startRound} 至 ${endRound} 轮`;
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
      <span aria-hidden>{period}</span>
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
  const [short, setShort] = useState(false);
  useLayoutEffect(() => {
    const root = panel.current!;
    function measure() {
      const height = root.clientHeight;
      setShort(height > 0 && height < 250);
    }
    measure();
    const resize = new ResizeObserver(measure);
    resize.observe(root);
    return () => resize.disconnect();
  }, []);
  // 矮屏上活动、手牌和牌文一起滚动。位置记忆、入手提示和暂收都只读这个视口。
  const together =
    short &&
    handVisible &&
    trendView !== null &&
    (trendView.snapshot.trend !== null || trendView.snapshot.trendContest !== null);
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
          {trendView !== null && <TrendNotice view={trendView} />}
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
