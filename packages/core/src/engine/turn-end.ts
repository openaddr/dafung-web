import type { GameEngine } from "./authority";
import { resumeCityBurning, type CityBurningContinuation } from "./city-burning";
import { awardCityIncome, planCityIncome } from "./city-income";
import { STAMINA_MAX } from "./constants";
import { expireCityShields, setCityDamageBonus } from "./defense";
import { emitGameEvent } from "./game-events";
import { finalizeMatchStatistics } from "./match-statistics";
import { beginTurnJinnang } from "./jinnang-execution";
import { formatMoney } from "./money";
import { netWorth } from "./networth";
import { openRoundSkillDraft } from "./round-skill-draft";
import { checkVictory } from "./victory";

export interface NextRoundTurn {
  seat: number | null;
  skipped: number[];
}

export type TurnEndContinuation =
  | { kind: "turnEnd" }
  | CityBurningContinuation
  | { kind: "roundEnd" }
  | {
      kind: "cityIncome";
      cities: ReturnType<typeof planCityIncome>;
      next: number;
    };

export function endTurn(g: GameEngine): void {
  if (g.pendingMoment != null) throw new Error("回合结束前尚有待决时机");
  // 决策载荷已被消费，进入时机前离开原抉择相位，派发失败时仍可诊断（#649）。
  g.turnPhase = "EndTurn";
  g.dispatchMoment("TurnEnd", { subject: g.activeIndex }, { kind: "turnEnd" });
  if (g.pendingMoment == null) resumeTurnEnd(g, { kind: "turnEnd" });
}

export function resumeTurnEnd(g: GameEngine, state: TurnEndContinuation): void {
  if (state.kind === "turnEnd" || state.kind === "cityBurning") {
    const burning: CityBurningContinuation =
      state.kind === "turnEnd" ? { kind: "cityBurning", nextTile: 0 } : state;
    if (resumeCityBurning(g, burning)) return;
    g.takeMarchBonus();
    if (g.cityDamageBonus > 0) setCityDamageBonus(g, 0);
    const extraTurn = g.pendingExtraTurn;
    if (extraTurn) {
      g.pendingExtraTurn = undefined;
      if (declareVictory(g)) return;
      if (!g.activePlayer.isBankrupt) {
        if (g.activePlayer.skipTurns === 0) {
          startTurn(g, "extra");
          return;
        }
        skipTurn(g, g.activeIndex, "extra");
      }
    }
    const count = g.players.length;
    const first = (g.activeIndex + 1) % count;
    const remaining = (g.roundAnchor - first + count) % count;
    const next = planNextTurn(g, first, remaining);
    for (const seat of next.skipped) skipTurn(g, seat, "scheduled");
    if (next.seat != null) {
      if (extraTurn || !declareVictory(g)) {
        g.activeIndex = next.seat;
        startTurn(g, "scheduled");
      }
      return;
    }
    if (dispatchRoundEnd(g)) return;
  }

  // 整轮无人行动时也要结清轮末技能与全部守城收益再判胜。
  let cities = state.kind === "cityIncome" ? state.cities : planCityIncome(g);
  let from = state.kind === "cityIncome" ? state.next : 0;
  for (;;) {
    for (let i = from; i < cities.length; i++) {
      awardCityIncome(g, cities[i], {
        kind: "cityIncome",
        cities,
        next: i + 1,
      });
      if (g.pendingMoment != null) return;
    }

    if (g.alivePlayers().length === 0) throw new Error("回合收尾无存活诸侯");
    if (declareVictory(g)) return;
    const next = planNextTurn(g, g.roundAnchor, g.players.length);
    g.round += 1;
    if (openRoundSkillDraft(g, next) || beginRoundTurns(g, next)) return;
    cities = planCityIncome(g);
    from = 0;
  }
}

/** 轮首选技完成后继续。整轮休整时进入下一次收入结算。 */
export function resumeAfterRoundSkillDraft(g: GameEngine, next: NextRoundTurn): void {
  if (!beginRoundTurns(g, next)) resumeTurnEnd(g, { kind: "roundEnd" });
}

function beginRoundTurns(g: GameEngine, next: NextRoundTurn): boolean {
  if (next.seat !== null) g.activeIndex = next.seat;
  g.dispatchMoment("RoundStart", { subject: g.roundAnchor }, { kind: "roundStart" });
  return g.pendingMoment !== null || startFirstRoundTurn(g);
}

/** 轮首效果可改变跳过次数，按结算后的座位状态选出首个实际行动者。 */
function startFirstRoundTurn(g: GameEngine): boolean {
  const next = planNextTurn(g, g.roundAnchor, g.players.length);
  for (const seat of next.skipped) skipTurn(g, seat, "scheduled");
  if (next.seat === null) return dispatchRoundEnd(g);
  g.activeIndex = next.seat;
  startTurn(g, "scheduled");
  return true;
}

export function resumeAfterRoundStart(g: GameEngine): void {
  if (!startFirstRoundTurn(g)) resumeTurnEnd(g, { kind: "roundEnd" });
}

function dispatchRoundEnd(g: GameEngine): boolean {
  g.dispatchMoment("RoundEnd", { subject: g.roundAnchor }, { kind: "roundEnd" });
  return g.pendingMoment != null;
}

/** 座位按固定首动锚点分轮，跳过或破产的玩家仍占原座位。 */
function planNextTurn(g: GameEngine, first: number, count: number): NextRoundTurn {
  const skipped: number[] = [];
  for (let offset = 0; offset < count; offset++) {
    const seat = (first + offset) % g.players.length;
    const player = g.players[seat];
    if (player.isBankrupt) continue;
    if (player.skipTurns === 0) return { seat, skipped };
    skipped.push(seat);
  }
  return { seat: null, skipped };
}

function skipTurn(g: GameEngine, seat: number, kind: "scheduled" | "extra"): void {
  const player = g.players[seat];
  g.turnNumber += 1;
  if (kind === "scheduled") expireCityShields(g, seat);
  player.skipTurns -= 1;
  emitGameEvent(g, seat, { kind: "turnSkipped" });
  g.logEvent(
    "system",
    player.guohao,
    `${player.guohao} 按兵不动`,
    `skipTurn player=${player.id} remaining=${player.skipTurns}`,
  );
  if (player.skipTurns === 0 && player.resting) {
    player.resting = false;
    const before = player.stamina;
    const after = g.addStamina(seat, STAMINA_MAX - before);
    if (after !== before)
      emitGameEvent(g, seat, { kind: "staminaChanged", delta: after - before, reason: "rest" });
  }
}

function declareVictory(g: GameEngine): boolean {
  const { winner, reason } = checkVictory(g);
  if (winner == null) return false;
  g.isOver = true;
  g.winner = winner;
  g.winReason = reason;
  g.phase = "GameOver";
  g.turnPhase = "GameOver";
  const statistics = finalizeMatchStatistics(g);
  g.logEvent(
    "victory",
    winner.guohao,
    `「天下归一」${winner.guohao} 称帝!身价 ${formatMoney(netWorth(winner))}`,
    `victory winner=${winner.id} reason=${reason} netWorth=${netWorth(winner)}`,
  );
  g.dispatchMoment("GameOver", { subject: g.players.indexOf(winner) });
  // 终局时机之后记录机读终态面板（ADR-0014）。
  g.logEvent(
    "final",
    winner.guohao,
    `终局:${winner.guohao} 称帝(${reason === "LastStanding" ? "群雄尽灭" : "富甲天下"}),历 ${g.round} 轮 ${g.turnNumber} 回合`,
    JSON.stringify({
      type: "final",
      round: g.round,
      turnNumber: g.turnNumber,
      winner: winner.id,
      winReason: reason,
      statistics,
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
  return true;
}

function startTurn(g: GameEngine, kind: "scheduled" | "extra"): void {
  g.turnNumber += 1;
  if (kind === "scheduled") expireCityShields(g, g.activeIndex);
  g.dispatchMoment("TurnStart", { subject: g.activeIndex });
  g.turnPhase = "Roll";
  // 行军骰面与路径仍供当前命令的演出消费，下一次行军会覆盖它们。
  g.lastLandOutcome = null;
  g.pendingLand = null;
  g.pendingJinnang = null;
  g.pendingReaction = null;
  g.lastTransaction = null;
  beginTurnJinnang(g);
}
