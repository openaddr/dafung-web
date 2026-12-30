// 组件收口：活动行用 Base UI Button，查阅与返回沿用局内 Dialog、ScrollArea。
import { Button } from "@base-ui/react/button";
import type { PrizeIncome } from "@app/fx/contest-standings";
import { useRef, useState } from "react";
import { Dialog, DialogContent, DialogTitle } from "@app/components/ui/dialog";
import { ScrollArea } from "@app/components/ui/scroll-area";
import { DialogPeekInspection } from "@app/hooks/dialog-stack";
import { useButtonTouch } from "@app/hooks/use-button-touch";
import { RoundClose } from "@app/screens/shared/RoundClose";
import { Sym } from "@app/screens/shared/Sym";
import { formatCashChange, formatMoney } from "@dafung/core/engine/money";
import type { ContestPrizeReceipt } from "@dafung/core/engine/contest-prize";
import { playerSealPaint, rgba } from "@dafung/core/engine/theme";
import { rankTrendContest, type TrendContest } from "@dafung/core/engine/trend-contest";
import { WORLD_TRENDS } from "@dafung/core/engine/world-trend";
import type { SeatPlayer } from "@dafung/core/protocol/seat-record";
import { BroadcastSeat } from "./BroadcastLine";
import { PrizeTreasures } from "./scroll/ContestPrizeScroll";
import { StatisticsBar } from "./scroll/MatchStatisticsDialog";
import { TESTIDS } from "./testids";

interface TrendStandingsProps {
  contest: TrendContest;
  prize: ContestPrizeReceipt | { kind: "pendingPrize" } | null;
  income?: PrizeIncome;
  before?: readonly number[];
  settling?: boolean;
  players: readonly Pick<SeatPlayer, "colorIndex" | "guohao" | "isBankrupt">[];
  round: number;
  selfSeat: number;
  /** 终榜打开查阅时让出画卷焦点，关闭后交还。 */
  review?: { open: boolean; onOpenChange: (open: boolean) => void };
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

function prizeResult(prize: TrendStandingsProps["prize"]) {
  if (prize === null) return "待领奖";
  switch (prize.kind) {
    case "pendingPrize":
      return "待到账";
    case "cash":
      return `已领 ${formatMoney(prize.cash)}`;
    case "jinnang":
      return `已领锦囊 ${prize.count} 张`;
    case "treasure":
      return `已领珍宝 ${prize.treasures.length} 件`;
  }
}

/** 查阅期间仍跟随座位事件更新，关闭后回到原来的操作。 */
export function TrendStandings({
  contest,
  prize,
  income,
  before,
  settling,
  players,
  round,
  selfSeat,
  review,
}: TrendStandingsProps) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [liveOpen, setLiveOpen] = useState(false);
  const { open, onOpenChange } =
    review === undefined ? { open: liveOpen, onOpenChange: setLiveOpen } : review;
  const { name, startRound, endRound } = contest;
  const touch = useButtonTouch(startRound);
  const standings = rankTrendContest(contest, players);
  const prior = before && rankTrendContest({ ...contest, scores: before }, players);
  const priorRank = (index: number) => prior?.find(({ seat }) => seat === index)!.rank;
  const locked = !settling && contest.phase === "finished";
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
  const progress = settling
    ? "结算中"
    : contest.phase === "active"
      ? `剩 ${endRound - round + 1} 轮`
      : contest.winnerSeat !== null
        ? `${players[contest.winnerSeat].guohao} ${prizeResult(prize)}`
        : contest.leadingSeats.length === 0
          ? "无人获奖"
          : "并列拼点";
  const earned =
    income &&
    Array.from(income.totals, ([skill, amount]) => `${skill} ${formatCashChange(amount)}`).join(
      "、",
    );
  const spokenState =
    contest.phase === "active"
      ? `生效中，含本轮${progress}`
      : earned
        ? `${progress}，${earned}`
        : progress;
  const period = `第 ${startRound} 至 ${endRound} 轮`;
  const { description } = WORLD_TRENDS[name];
  return (
    <>
      <Button
        {...touch}
        ref={trigger}
        type="button"
        className={
          review === undefined ? "trend-standings-trigger" : "note-btn rounded-[5px] font-brush"
        }
        data-testid={TESTIDS.worldTrend}
        aria-haspopup="dialog"
        aria-label={`天下大势，${name}，${spokenState}，${period}，${description}。${recent}本席第 ${self.rank} 名，${selfScore.spoken}，查看全桌排名${cards === null ? "" : "和本席计分牌名"}`}
        onClick={() => onOpenChange(true)}
      >
        {review !== undefined ? (
          "竞赛排名"
        ) : (
          <>
            <span>{name}</span>
            <span>{progress}</span>
            <span className="trend-score">
              <Rank rank={self.rank} prior={priorRank(selfSeat)} />
              <span data-delta={cash ? Math.sign(self.score) : undefined}>{selfScore.text}</span>
            </span>
            <span>
              {earned ||
                (changed ? (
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
                ))}
              <Sym name="expand" size={14} />
            </span>
          </>
        )}
      </Button>
      {open && (
        <DialogPeekInspection.Provider value={() => onOpenChange(false)}>
          <Dialog open onOpenChange={onOpenChange}>
            <DialogContent
              data-testid={TESTIDS.trendStandings}
              className="settings-panel trend-standings"
              initialFocus={false}
              finalFocus={trigger}
            >
              <header className="settings-panel-heading" data-dialog-heading>
                <DialogTitle className="settings-panel-title">
                  {name} · {progress}
                </DialogTitle>
                <RoundClose testid={TESTIDS.modalClose} />
              </header>
              <ScrollArea className="min-h-0">
                {prize?.kind === "treasure" && (
                  <PrizeTreasures treasures={prize.treasures} income={income?.byTreasure} />
                )}
                {earned && <p>{earned}</p>}
                <p>
                  {period}，{description}
                  。结算时，在场且成绩为正的玩家中，最高者获奖。并列最高时拼点决出一人。
                  {locked &&
                    contest.leadingSeats.length > 1 &&
                    `${contest.leadingSeats.map((seat) => players[seat].guohao).join("、")} 并列争奖。`}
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
                    const leader = locked && contest.leadingSeats.includes(seat);
                    const { fill, ink } = playerSealPaint(player.colorIndex);
                    return (
                      <li
                        key={seat}
                        data-self={seat === selfSeat || undefined}
                        data-bankrupt={isBankrupt || undefined}
                        data-leading={leader || undefined}
                        data-winner={(locked && contest.winnerSeat === seat) || undefined}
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
                          {!eligible
                            ? "无领奖资格"
                            : !locked
                              ? "有领奖资格"
                              : leader
                                ? "竞赛榜首"
                                : "未居首"}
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
