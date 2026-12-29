import type { GameEngine, VictoryReason } from "./authority";
import { finalizeMatchStatistics, type MatchStatistics } from "./match-statistics";
import type { Player } from "./model";
import { formatMoney } from "./money";
import { netWorth } from "./networth";
import { beginGameEventBatch } from "./game-events";
import { cancelTrendContest } from "./trend-contest";

type MatchResult =
  | { reason: Exclude<VictoryReason, "None" | "aborted">; winner: Player }
  | { reason: "aborted"; winner: null; abortReason: string };

/** 胜负已定或对局作废时，统一封盘并写入机读终态面板（ADR-0014）。 */
export function finishMatch(g: GameEngine, result: MatchResult): void {
  const { reason, winner } = result;
  g.isOver = true;
  g.winner = winner;
  g.winReason = reason;
  g.phase = "GameOver";
  g.turnPhase = "GameOver";
  // 拦检中作废时，续行用的完整路线止于暂驻城，和各席已收到的路径一致。
  const view = g.pendingReaction?.view;
  if (view?.kind === "march") g.lastMove = view.path;
  g.pendingReaction = null;

  let summary: string;
  let detail: { statistics: MatchStatistics } | { abortReason: string };
  if (reason === "aborted") {
    summary = `对局作废(异常终局):${result.abortReason}`;
    detail = { abortReason: result.abortReason };
  } else {
    detail = { statistics: finalizeMatchStatistics(g) };
    const worth = netWorth(winner);
    g.logEvent(
      "victory",
      winner.guohao,
      `「天下归一」${winner.guohao} 称帝!身价 ${formatMoney(worth)}`,
      `victory winner=${winner.id} reason=${reason} netWorth=${worth}`,
    );
    g.dispatchMoment("GameOver", { subject: g.players.indexOf(winner) });
    summary = `终局:${winner.guohao} 称帝(${reason === "LastStanding" ? "群雄尽灭" : "身价达标"}),历 ${g.round} 轮 ${g.turnNumber} 回合`;
  }
  g.logEvent(
    "final",
    winner === null ? null : winner.guohao,
    summary,
    JSON.stringify({
      type: "final",
      round: g.round,
      turnNumber: g.turnNumber,
      winner: winner === null ? null : winner.id,
      winReason: reason,
      ...detail,
      players: g.players.map((p) => ({
        id: p.id,
        guohao: p.guohao,
        isBot: p.isBot,
        isBankrupt: p.isBankrupt,
        cash: p.cash,
        netWorth: netWorth(p),
        position: p.position,
      })),
    }),
  );
  // 作废先落首因再派发。此时没有胜者，由当前行动席作为派发主体。
  if (reason === "aborted") g.dispatchMoment("GameOver", { subject: g.activeIndex });
}

/** 驱动失败时单独开批作废。多个出口同时到达时只记录首因。 */
export function abortGame(g: GameEngine, reason: string): void {
  if (g.isOver) return;
  beginGameEventBatch(g);
  cancelTrendContest(g);
  g.contestPrizes = null;
  finishMatch(g, { reason: "aborted", winner: null, abortReason: reason });
}
