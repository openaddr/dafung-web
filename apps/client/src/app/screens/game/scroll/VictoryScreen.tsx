// 组件收口:全屏终局沿用 DialogFocusScope、BannerButton 与 Base UI 按钮。
import { Button } from "@base-ui/react/button";
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { VictoryReason } from "@dafung/core/engine/authority";
import { skillById } from "@dafung/core/engine/skills";
import type { MatchStatistics } from "@dafung/core/engine/match-statistics";
import type { LogEvent } from "@dafung/core/engine/model";
import type { TrendContest } from "@dafung/core/engine/trend-contest";
import type { ContestPrizeReceipt } from "@dafung/core/engine/contest-prize";
import { formatMoney } from "@dafung/core/engine/money";
import { playerColor, playerSealText, rgba } from "@dafung/core/engine/theme";
import type { SeatBoard } from "@dafung/core/protocol/seat-queries";
import { useFxStore } from "@app/fx/fxStore";
import type { PrizeIncome } from "@app/fx/contest-standings";
import { bankruptcySummary } from "@app/fx/settlement-reading";
import type { PublicAction } from "@app/fx/public-actions";
import { victoryCause } from "@app/fx/victory-turns";
import { finishPresentation } from "@app/fx/orchestrator";
import { useButtonTouch } from "@app/hooks/use-button-touch";
import { usePrefersReducedMotion } from "@app/hooks/use-media-query";
import { DialogFocusScope } from "@app/screens/shared/DialogFocusScope";
import type { SnapshotPlayer } from "@app/store/gameStore";
import { signedMoney } from "../CitySettlementPanel";
import { DuelReceipts } from "../DuelReceipts";
import { TileThumb } from "../TileThumb";
import { TrendStandings } from "../TrendStandings";
import { BannerButton } from "./BannerShell";
import { MatchStatisticsDialog, StatisticsBar, type StatisticsView } from "./MatchStatisticsDialog";
import { SCROLL_TESTIDS as T } from "./testids";

type VictoryResult = {
  gameId: string;
  log: readonly LogEvent[];
  winReason: Exclude<VictoryReason, "None" | "aborted">;
  winner: SnapshotPlayer;
  players: SnapshotPlayer[];
  statistics: MatchStatistics;
  trendContest: TrendContest | null;
  contestPrize: ContestPrizeReceipt | null;
  prizeIncome?: PrizeIncome;
  exitAction?: PublicAction;
  selfSeat: number;
  round: number;
  seatBoard: SeatBoard;
};

type VictoryScreenProps = (VictoryResult | { winReason: "aborted" }) & {
  onRestart: () => void;
  restarting: boolean;
};

// 烟花主体沿用主题色。亮蓝闪点和纯白高光只用于烟花。
const FW_COLORS = [
  "var(--color-gold-bright)", // 金
  "var(--color-danger)", // 朱砂
  "var(--color-money)", // 青绿
  "var(--color-road-side)", // 赭橙
  "#2980b9", // 亮蓝闪点:仅烟花使用,非语义色
  "#fff", // 纯白高光:仅烟花使用,非语义色
];

/** E3 烟花尺度基准宽:以 1280px 视口为 1.0,大屏放大/小屏缩到 0.7~1.8。 */
const FW_BASE_VW = 1280;
const FW_SCALE_MIN = 0.7;
const FW_SCALE_MAX = 1.8;

interface Particle {
  key: string;
  /** 圆心:容器百分比(S4 自适应,不再用 200-600px magic number)。 */
  cxPct: number;
  cyPct: number;
  dx: number;
  dy: number;
  color: string;
  dur: number;
  /** #837:是否本波「大雨滴」主星(12px 金色大粒,挂 .firework-particle-main)。
   *  必填——逐粒构造点显式给值,不留可选字段让「漏传静默回落普通粒」漂过。 */
  main: boolean;
}

/** 一波烟花:围绕随机圆心生成 28~40 个粒子(#837 终局亮化:旧 16~26 粒+4px 在飞
 *  只见微尘,提密度提粒径才撑得起终局「哇」时刻)。3% 概率额外一枚「大雨滴」主星:
 *  12px 金色,自圆心小幅横漂+下坠(重物坠落收势),时长略长于本波碎星压轴。
 *  圆心用容器百分比(水平 15%-85%、垂直 12%-60%),任意窗口尺寸都不贴边/不挤中。
 *  E3:飞散距离(60-140px 基准)与时长按视口宽缩放——大屏不再显小,小屏不再爆开。
 *  返回本波粒子与最长滞留时长(ms,供清理定时器跟随缩放,不提前掐灭)。 */
function spawnBurst(): { burst: Particle[]; lingerMs: number } {
  const cxPct = 15 + Math.random() * 70;
  const cyPct = 12 + Math.random() * 48;
  const count = 28 + Math.floor(Math.random() * 13);
  const scale = Math.min(FW_SCALE_MAX, Math.max(FW_SCALE_MIN, window.innerWidth / FW_BASE_VW));
  const out: Particle[] = [];
  for (let i = 0; i < count; i++) {
    const angle = (Math.PI * 2 * i) / count + Math.random() * 0.3;
    const dist = (60 + Math.random() * 80) * scale;
    out.push({
      key: String(i),
      cxPct,
      cyPct,
      dx: Math.cos(angle) * dist,
      dy: Math.sin(angle) * dist,
      color: FW_COLORS[Math.floor(Math.random() * FW_COLORS.length)],
      dur: (1.2 + Math.random() * 0.6) * Math.sqrt(scale),
      main: false,
    });
  }
  if (Math.random() < 0.03) {
    out.push({
      key: "main",
      cxPct,
      cyPct,
      dx: (Math.random() * 24 - 12) * scale,
      dy: (30 + Math.random() * 40) * scale,
      color: "var(--color-gold-bright)",
      dur: (1.5 + Math.random() * 0.4) * Math.sqrt(scale),
      main: true,
    });
  }
  // 最长 dur(碎星上限 1.8、主星上限 1.9 × sqrt(scale))取本波实测最大,粒子飞完
  // 再清,留 200ms 余量——清理定时器跟着本波真实组成走,主星在场不被提前掐灭。
  const lingerMs = Math.max(...out.map((p) => p.dur)) * 1000 + 200;
  return { burst: out, lingerMs };
}

/** 只在终榜开场放一轮，停留查阅时不再定时创建粒子。 */
function VictoryFireworks() {
  const [particles, setParticles] = useState<Particle[]>([]);
  useEffect(() => {
    let timer = window.setTimeout(() => {
      const { burst, lingerMs } = spawnBurst();
      setParticles(burst);
      timer = window.setTimeout(() => setParticles([]), lingerMs);
    }, 1000);
    return () => window.clearTimeout(timer);
  }, []);

  if (!particles.length) return null;
  return (
    <div className="victory-fireworks" aria-hidden="true">
      {particles.map((p) => (
        <span
          key={p.key}
          className={p.main ? "firework-particle firework-particle-main" : "firework-particle"}
          style={{
            left: `${p.cxPct}%`,
            top: `${p.cyPct}%`,
            background: p.color,
            color: p.color,
            ["--dx" as string]: `${p.dx}px`,
            ["--dy" as string]: `${p.dy}px`,
            ["--fw-dur" as string]: `${p.dur}s`,
          }}
        />
      ))}
    </div>
  );
}

function VictoryCapital({ winner, seatBoard }: Pick<VictoryResult, "winner" | "seatBoard">) {
  const { capitalIndex } = winner;
  // 极端自定义图可在选都时轮空。-1 是未立都城，不能交给环形地图取模。
  if (capitalIndex === -1) return <p className="victory-capital">未立都城</p>;
  const city = seatBoard.cities[capitalIndex];
  if (city === undefined) {
    throw new Error(`终局都城索引无效 ${capitalIndex}`);
  }
  return (
    <figure className="victory-capital">
      <TileThumb city={city} className="victory-city" />
      <figcaption>
        都城 <span>{city.tile.name}</span>
      </figcaption>
    </figure>
  );
}

function sealColors(colorIndex: number) {
  return {
    ["--victory-seat-color" as string]: rgba(playerColor(colorIndex)),
    color: rgba(playerSealText(colorIndex)),
  };
}

function RankingPage({ selfRank, children }: { selfRank: number; children: ReactNode }) {
  const space = useRef<HTMLDivElement>(null);
  const ranks = useRef<HTMLOListElement>(null);
  useLayoutEffect(() => {
    const frame = space.current!;
    const list = ranks.current!;
    const viewport = list.parentElement!;
    const measure = () => {
      const available = frame.getBoundingClientRect().height;
      if (available === 0) return;
      // 内容按最高的一席等分，含多笔收支和放大的字号。只裁滚动视口，榜单可按原高测量。
      const step = list.getBoundingClientRect().height / list.childElementCount;
      const rows = Math.max(1, Math.floor(available / step));
      viewport.style.blockSize = `${rows * step}px`;
      viewport.scrollTop = Math.max(0, selfRank - rows) * step;
      if (rows < list.childElementCount)
        list.setAttribute("aria-description", `每屏 ${rows} 席，可上下滑动`);
      else list.removeAttribute("aria-description");
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(frame);
    observer.observe(list);
    return () => observer.disconnect();
  }, [selfRank]);
  return (
    <div ref={space} className="victory-rank-space">
      <div className="victory-rank-viewport">
        <ol ref={ranks} className="victory-ranks" role="list">
          {children}
        </ol>
      </div>
    </div>
  );
}

function VictoryStandings({
  players,
  winner,
  statistics,
  selfSeat,
  touch,
  onSeat,
}: Pick<VictoryResult, "players" | "winner" | "statistics" | "selfSeat"> & {
  touch: ReturnType<typeof useButtonTouch>;
  onSeat: (seat: number) => void;
}) {
  const standings = players
    .map((player, seat) => ({ player, seat }))
    .sort(
      (a, b) =>
        b.player.cash - a.player.cash ||
        Number(b.player.id === winner.id) - Number(a.player.id === winner.id),
    );
  return (
    <section className="victory-standings" aria-label="终榜" data-testid={T.victoryStandings}>
      <h2>
        终榜
        <span>目标身价 {formatMoney(statistics.targetCash)}</span>
      </h2>
      <RankingPage selfRank={standings.findIndex(({ seat }) => seat === selfSeat) + 1}>
        {standings.map(({ player, seat }, rank) => {
          const won = player.id === winner.id;
          const { supply, burnGain, burnLoss, income } = statistics.seats[seat].lastTurn;
          return (
            <li key={player.id}>
              <Button
                {...touch}
                className="victory-rank"
                data-winner={won}
                data-self={seat === selfSeat || undefined}
                data-bankrupt={player.isBankrupt}
                data-testid={T.victoryRankSeat(seat)}
                onClick={() => onSeat(seat)}
              >
                <span className="victory-rank-order">
                  <span className="sr-only">{seat === selfSeat && "本席，"}第</span>
                  {rank + 1}
                  <span className="sr-only">名</span>
                </span>
                <span className="victory-seal" style={sealColors(player.colorIndex)}>
                  {player.guohao}
                </span>
                <span className="victory-rank-status">
                  {won && "胜者"}
                  {player.isBankrupt && "破产"}
                  <StatisticsBar
                    value={player.cash}
                    maximum={standings[0].player.cash}
                    color={rgba(playerSealText(player.colorIndex))}
                  />
                </span>
                <span className="victory-rank-money">
                  {formatMoney(player.cash)}
                  {supply > 0 && (
                    <small className="text-attr-cash">补给 {signedMoney(supply)}</small>
                  )}
                  {burnLoss < 0 && (
                    <small className="text-danger">燃烧 {signedMoney(burnLoss)}</small>
                  )}
                  {burnGain > 0 && (
                    <small className="text-attr-cash">燃烧 {signedMoney(burnGain)}</small>
                  )}
                  {income > 0 && (
                    <small className="text-attr-cash">守城 {signedMoney(income)}</small>
                  )}
                </span>
              </Button>
            </li>
          );
        })}
      </RankingPage>
    </section>
  );
}

function VictoryScroll({
  result,
  fireworks,
  onSealLanded,
}: {
  result: VictoryResult;
  fireworks: boolean;
  onSealLanded: () => void;
}) {
  const { winner, seatBoard, round, exitAction } = result;
  const bankruptcy = exitAction?.bankruptcy;
  const exit =
    bankruptcy && bankruptcySummary(bankruptcy, seatBoard.seats, exitAction.tradeUpgrade);
  return (
    <section className="victory-scroll" aria-label="胜者画卷">
      <h1 data-testid={T.victoryTitle} className="victory-heading font-brush">
        <span
          className="victory-seal victory-stamp-seal"
          data-testid={T.victorySeal}
          style={sealColors(winner.colorIndex)}
          onAnimationEnd={(event) => {
            if (
              event.target === event.currentTarget &&
              event.animationName === "victory-stamp-in"
            ) {
              onSealLanded();
            }
          }}
        >
          {winner.guohao}
        </span>
        <span data-testid={T.victorySub}>获胜</span>
      </h1>
      <div className="victory-art">
        {fireworks && <VictoryFireworks />}
        <VictoryCapital winner={winner} seatBoard={seatBoard} />
        {winner.heldSkills.length > 0 && (
          <ul className="victory-skills" aria-label="胜者技能">
            {winner.heldSkills.map(({ skillId }) => (
              <li key={skillId}>{skillById(skillId).name}</li>
            ))}
          </ul>
        )}
      </div>
      <div data-testid={T.victoryInfo} className="victory-facts">
        <p className="victory-balance">
          终局现金 <span>{formatMoney(winner.cash)}</span>
        </p>
        <p className="victory-cause">
          <span>{victoryCause(result.winReason, result.statistics)}</span>
          <span>第 {round} 轮</span>
        </p>
        {bankruptcy && exit && (
          <span>
            {seatBoard.seats[bankruptcy.seat].guohao}
            {exit.title}
            {bankruptcy.returned && "，回到牌堆"}
            {exit.secondary && ` · ${exit.secondary}`}
          </span>
        )}
        <DuelReceipts board={seatBoard} duels={result.statistics.duels} />
      </div>
    </section>
  );
}

/** players 由路由层值等稳定，终局封场后无关交互拍不会重建画卷。 */
export const VictoryScreen = memo(function VictoryScreen(props: VictoryScreenProps) {
  const aborted = props.winReason === "aborted";
  const contest = aborted ? null : props.trendContest;
  const showContest = !aborted && contest !== null && contest.phase === "finished";
  const reducedMotion = usePrefersReducedMotion();
  const [statisticsView, setStatisticsView] = useState<StatisticsView>(null);
  const [contestOpen, setContestOpen] = useState(false);
  const [fireworks, setFireworks] = useState(true);
  const openStatistics = (seat: number | null) => {
    setFireworks(false);
    setStatisticsView({ seat });
  };
  const inspecting = statisticsView !== null || contestOpen;
  const available = !inspecting && !props.restarting;
  const touch = useButtonTouch(available);
  const gameId = aborted ? null : props.gameId;
  const celebrating = useFxStore(
    ({ victoryPresentation }) =>
      victoryPresentation?.phase === "celebrating" && victoryPresentation.gameId === gameId,
  );
  useLayoutEffect(() => {
    finishPresentation();
    const fx = useFxStore.getState();
    const presentation = fx.victoryPresentation;
    if (presentation?.phase !== "scroll" || presentation.gameId !== gameId) return;
    // 只有刚交棒的胜局落印。恢复摘要没有在播的画卷，直接显示终态。
    fx.setVictoryPresentation({
      phase: "celebrating",
      gameId,
      playTheme: presentation.playTheme,
    });
    presentation.playDrum();
  }, [gameId]);
  const landSeal = useCallback(() => {
    const fx = useFxStore.getState();
    const presentation = fx.victoryPresentation;
    if (presentation?.phase !== "celebrating" || presentation.gameId !== gameId) return;
    fx.setVictoryPresentation(reducedMotion ? null : { ...presentation, playTheme: null });
    presentation.playTheme?.();
  }, [gameId, reducedMotion]);
  useLayoutEffect(() => {
    if (celebrating && reducedMotion) landSeal();
  }, [celebrating, reducedMotion, landSeal]);

  return (
    <>
      <DialogFocusScope active={available}>
        <div
          data-testid={T.victoryScreen}
          role="dialog"
          aria-modal="true"
          aria-busy={props.restarting}
          aria-label="终局"
          inert={inspecting}
          className="victory-anim-overlay fixed inset-0 z-40"
        >
          <div className="victory-layout" inert={props.restarting}>
            {props.winReason === "aborted" ? (
              <section className="victory-aborted">
                <h1 data-testid={T.victoryAbortedTitle} className="font-brush">
                  对局作废
                </h1>
                <p data-testid={T.victoryAbortedNote}>本局胜负未分。详情见对局日志。</p>
              </section>
            ) : (
              <div className="victory-body" data-celebrating={celebrating || undefined}>
                <VictoryScroll
                  result={props}
                  fireworks={celebrating && fireworks && !reducedMotion}
                  onSealLanded={landSeal}
                />
                <VictoryStandings
                  players={props.players}
                  selfSeat={props.selfSeat}
                  winner={props.winner}
                  statistics={props.statistics}
                  touch={touch}
                  onSeat={openStatistics}
                />
              </div>
            )}
            <footer className="victory-restart" data-contest={showContest || undefined}>
              {showContest && (
                <TrendStandings
                  contest={contest}
                  prize={props.contestPrize}
                  income={props.prizeIncome}
                  players={props.players}
                  selfSeat={props.selfSeat}
                  round={props.round}
                  review={{
                    open: contestOpen,
                    onOpenChange(open) {
                      if (open) setFireworks(false);
                      setContestOpen(open);
                    },
                  }}
                />
              )}
              {!aborted && (
                <BannerButton
                  touch={touch}
                  testid={T.victoryStatistics}
                  onClick={() => openStatistics(null)}
                >
                  对局统计
                </BannerButton>
              )}
              <BannerButton
                primary
                touch={touch}
                disabled={props.restarting}
                testid={T.victoryRestart}
                onClick={props.onRestart}
              >
                再战一局
              </BannerButton>
            </footer>
          </div>
        </div>
      </DialogFocusScope>
      {props.winReason !== "aborted" && (
        <MatchStatisticsDialog
          gameId={props.gameId}
          log={props.log}
          cities={props.seatBoard.cities}
          statistics={props.statistics}
          players={props.players}
          selfSeat={props.selfSeat}
          view={statisticsView}
          onViewChange={setStatisticsView}
        />
      )}
    </>
  );
});
