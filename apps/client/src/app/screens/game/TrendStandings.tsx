// 组件收口：活动行用 Base UI Button，查阅与返回沿用局内 Dialog、ScrollArea。
import { Button } from "@base-ui/react/button";
import { useLayoutEffect, useRef, useState } from "react";
import { Dialog, DialogContent, DialogTitle } from "@app/components/ui/dialog";
import { ScrollArea } from "@app/components/ui/scroll-area";
import { DialogPeekInspection, hasOpenGameDialog } from "@app/hooks/dialog-stack";
import { useButtonTouch } from "@app/hooks/use-button-touch";
import { RoundClose } from "@app/screens/shared/RoundClose";
import { Sym } from "@app/screens/shared/Sym";
import { formatCashChange, formatMoney } from "@dafung/core/engine/money";
import { playerSealPaint, rgba } from "@dafung/core/engine/theme";
import { rankTrendContest, type TrendContest } from "@dafung/core/engine/trend-contest";
import { WORLD_TRENDS } from "@dafung/core/engine/world-trend";
import type { SeatPlayer } from "@dafung/core/protocol/seat-record";
import { BroadcastSeat } from "./BroadcastLine";
import { StatisticsBar } from "./scroll/MatchStatisticsDialog";
import { TESTIDS } from "./testids";

interface TrendStandingsProps {
  contest: Extract<TrendContest, { phase: "active" }>;
  before?: readonly number[];
  players: readonly Pick<SeatPlayer, "colorIndex" | "guohao" | "isBankrupt">[];
  round: number;
  selfSeat: number;
}

function scoreLabel(name: TrendContest["name"], score: number) {
  if (name !== "富甲天下") {
    const text = `${score} 分`;
    return { text, spoken: text };
  }
  const spoken =
    score === 0 ? "现金持平" : `净${score > 0 ? "增" : "减"} ${formatMoney(Math.abs(score))}`;
  return { text: formatCashChange(score), spoken };
}

function Rank({ rank, prior }: { rank: number; prior?: number }) {
  return (
    <span className="trend-rank">
      {prior === undefined || prior === rank ? (
        "第 "
      ) : (
        <>
          <span className="sr-only">从第</span>
          {prior}
          <Sym name="back" size={13} className="rotate-180" />
          <span className="sr-only">名变为第</span>
        </>
      )}
      {rank} 名
    </span>
  );
}

/** 查阅期间仍跟随座位事件更新，关闭后回到原来的操作。 */
export function TrendStandings({ contest, before, players, round, selfSeat }: TrendStandingsProps) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, onOpenChange] = useState(false);
  useLayoutEffect(() => {
    const button = trigger.current!;
    const panel = button.closest(".match-panel")!;
    return () => {
      if (!open && document.activeElement !== button) return;
      // 到期时榜单和入口一起卸载。先让应答、领奖接手，焦点空缺时才回到当前页签。
      queueMicrotask(() => {
        if (
          button.isConnected ||
          !panel.isConnected ||
          document.activeElement !== document.body ||
          hasOpenGameDialog()
        )
          return;
        const selected = panel.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
        if (selected && !selected.closest("[hidden], [inert]"))
          selected.focus({ preventScroll: true });
      });
    };
  }, [open]);
  const { name, startRound, endRound } = contest;
  const touch = useButtonTouch(startRound);
  const standings = rankTrendContest(contest, players);
  const prior = before && rankTrendContest({ ...contest, scores: before }, players);
  const priorRank = (index: number) => prior?.find(({ seat }) => seat === index)!.rank;
  const self = standings.find(({ seat }) => seat === selfSeat)!;
  const selfScore = scoreLabel(name, self.score);
  const cash = name === "富甲天下";
  const changed = before && standings.find(({ seat, score }) => score !== before[seat]);
  const delta = changed && before ? changed.score - before[changed.seat] : 0;
  const change = cash ? formatCashChange(delta) : `+${delta} 分`;
  const recent = changed
    ? `${players[changed.seat].guohao}${cash ? change : `得 ${delta} 分`}，第 ${changed.rank} 名。`
    : "";
  // 座位只持有本人名录，按亮牌进度同步缩短，连续两张牌不提前亮出后一张。
  const cards = contest.name === "奇谋百出" ? contest.scoredCards.slice(0, self.score) : null;
  const maximum = Math.max(...contest.scores.map(Math.abs));
  const progress = `剩 ${endRound - round + 1} 轮`;
  const period = `第 ${startRound} 至 ${endRound} 轮`;
  const { description } = WORLD_TRENDS[name];
  return (
    <>
      <Button
        {...touch}
        ref={trigger}
        type="button"
        className="trend-standings-trigger"
        data-testid={TESTIDS.worldTrend}
        aria-haspopup="dialog"
        aria-label={`天下大势，${name}，生效中，含本轮${progress}，${period}，${description}。${recent}本席第 ${self.rank} 名，${selfScore.spoken}，查看全桌排名${cards === null ? "" : "和本席计分牌名"}`}
        onClick={() => onOpenChange(true)}
      >
        <span>{name}</span>
        <span>{progress}</span>
        <span className="trend-score">
          <Rank rank={self.rank} prior={priorRank(selfSeat)} />
          <span data-delta={cash ? Math.sign(self.score) : undefined}>{selfScore.text}</span>
        </span>
        <span>
          {changed ? (
            <>
              <BroadcastSeat seat={players[changed.seat]} />
              <span data-delta={Math.sign(delta)}>{change}</span>
              {changed.seat !== selfSeat && (
                <Rank rank={changed.rank} prior={priorRank(changed.seat)} />
              )}
            </>
          ) : cards === null ? (
            "全桌排名"
          ) : (
            "排名与牌名"
          )}
          <Sym name="expand" size={14} />
        </span>
      </Button>
      {open && (
        <DialogPeekInspection.Provider value={() => onOpenChange(false)}>
          <Dialog open onOpenChange={onOpenChange}>
            <DialogContent
              data-testid={TESTIDS.trendStandings}
              className="settings-panel trend-standings"
              initialFocus={false}
              finalFocus={() => trigger.current ?? false}
            >
              <header className="settings-panel-heading" data-dialog-heading>
                <DialogTitle className="settings-panel-title">
                  {name} · {progress}
                </DialogTitle>
                <RoundClose testid={TESTIDS.modalClose} />
              </header>
              <ScrollArea className="min-h-0">
                <p>
                  {period}，{description}
                  。结算时，在场且成绩为正的玩家中，最高者获奖。并列最高时拼点决出一人。
                </p>
                {cards !== null && (
                  <p className="trend-scored-cards" aria-live="polite">
                    本席计分牌名{"　"}
                    {cards.length === 0 ? (
                      <span>暂无</span>
                    ) : (
                      cards.map(({ cardId }, index) => (
                        <span key={cardId}>
                          {cardId}
                          {index < cards.length - 1 && "、"}
                        </span>
                      ))
                    )}
                  </p>
                )}
                <ol aria-label="全桌排名" aria-live="polite" data-cash={cash || undefined}>
                  {standings.map(({ seat, score, rank, isBankrupt, eligible }) => {
                    const player = players[seat];
                    const label = scoreLabel(name, score);
                    const { fill, ink } = playerSealPaint(player.colorIndex);
                    return (
                      <li
                        key={seat}
                        data-self={seat === selfSeat || undefined}
                        data-bankrupt={isBankrupt || undefined}
                      >
                        <Rank rank={rank} prior={priorRank(seat)} />
                        <span
                          className="match-statistics-seal"
                          style={{ backgroundColor: rgba(fill), color: rgba(ink) }}
                        >
                          {player.guohao}
                        </span>
                        {seat === selfSeat && <span className="sr-only">本席</span>}
                        <span className="sr-only">
                          {label.spoken}，{isBankrupt && "已破产，"}
                          {eligible ? "有领奖资格" : "无领奖资格"}
                        </span>
                        <StatisticsBar value={score} maximum={maximum} color={rgba(fill)} />
                        <span>
                          <span aria-hidden data-delta={cash ? Math.sign(score) : undefined}>
                            {label.text}
                          </span>
                          {cash && <small>开赛 {formatMoney(contest.openingCash[seat])}</small>}
                        </span>
                      </li>
                    );
                  })}
                </ol>
              </ScrollArea>
            </DialogContent>
          </Dialog>
        </DialogPeekInspection.Provider>
      )}
    </>
  );
}
