import { foldEventBatch } from "./event-fold";
import type { SeatSnapshot } from "./seat-record";
import type { EventBatchMsg, GameLogMsg, ReactionTiming, SeatDecision, SnapshotMsg } from "./wire";

function decisionOf({ decisionPoint, decisionOptions, autopilot }: SeatDecision): SeatDecision {
  return { decisionPoint, decisionOptions, autopilot };
}

function readSummary(summary: SnapshotMsg) {
  const {
    type: _type,
    roomId: _roomId,
    seatCount: _seatCount,
    host: _host,
    started: _started,
    mapId: _mapId,
    customTarget: _customTarget,
    seats: _seats,
    decisionPoint: _point,
    decisionOptions: _options,
    autopilot: _autopilot,
    reactionTiming,
    logOffset,
    ...state
  } = structuredClone(summary);
  return { state: { ...state, events: [] }, reactionTiming, logOffset };
}

export class GameLogGap extends Error {}

/** 本机单调时钟上的截止时刻。换连接会替换副本，同局同窗的时限仍只能收紧。 */
export class SeatReactionClock {
  private current: { gameId: string; seq: number; deadlineAt: number } | null = null;

  get deadlineAt(): number | null {
    return this.current === null ? null : this.current.deadlineAt;
  }

  observe({ snapshot, reactionTiming }: SeatReplica, receivedAt: number): void {
    const { gameId, pendingReaction, turnPhase } = snapshot;
    if (turnPhase !== "AwaitingReaction" || pendingReaction === null) {
      this.current = null;
      return;
    }
    const { seq } = pendingReaction;
    if (this.current?.gameId !== gameId || this.current.seq !== seq) this.current = null;
    // 未受问席没有时限，其他窗的时间不能套在当前窗上。
    if (reactionTiming === undefined || reactionTiming.seq !== seq) return;
    const deadlineAt = receivedAt + reactionTiming.remainingMs;
    if (this.current === null || deadlineAt < this.current.deadlineAt) {
      this.current = { gameId, seq, deadlineAt };
    }
  }
}

export class SeatReplica {
  private state: SeatSnapshot;
  private authorization: SeatDecision;
  private timing: ReactionTiming | undefined;
  private gap: GameLogGap | null = null;

  get logGap() {
    return this.gap;
  }

  constructor(summary: SnapshotMsg) {
    const { state, reactionTiming, logOffset } = readSummary(summary);
    if (logOffset !== 0) throw new GameLogGap(`入座摘要缺少公开日志前缀，收到偏移 ${logOffset}`);
    if (state.logCount !== state.log.length)
      throw new GameLogGap(
        `入座摘要日志不完整，收到 ${state.log.length} 行，共 ${state.logCount} 行`,
      );
    this.state = state;
    this.authorization = decisionOf(summary);
    this.timing = reactionTiming;
  }

  /** 校准不重放历史。日志断档时仍交接最新局面与操作权，只保留已连续接收的前缀。 */
  calibrate(summary: SnapshotMsg) {
    if (summary.gameId !== this.state.gameId) throw new Error("收到非本局的校准摘要");
    const { state, reactionTiming, logOffset } = readSummary(summary);
    this.state = { ...state, log: this.state.log };
    this.authorization = decisionOf(summary);
    this.timing = reactionTiming;
    if (this.gap !== null) return null;
    if (
      !Number.isSafeInteger(state.logCount) ||
      state.logCount < this.state.log.length ||
      logOffset + state.log.length !== state.logCount
    )
      return this.failLog(
        `对局日志范围不符，偏移 ${logOffset}，收到 ${state.log.length} 行，共 ${state.logCount} 行`,
      );
    return this.appendLog({ gameId: state.gameId, offset: logOffset, lines: state.log });
  }

  get snapshot(): Readonly<SeatSnapshot> {
    return this.state;
  }

  get decision(): Readonly<SeatDecision> {
    return this.authorization;
  }

  get reactionTiming(): Readonly<ReactionTiming> | undefined {
    return this.timing;
  }

  apply(frame: EventBatchMsg): void {
    const { events, progress, decisionDetails, reactionTiming } = frame;
    const next = foldEventBatch(this.state, events);
    this.state = {
      ...next,
      ...progress,
      roundSkillDraft: decisionDetails.roundSkillDraft,
      nextSkillDraftRound: decisionDetails.nextSkillDraftRound,
      choices: decisionDetails.choices,
      pendingReaction: progress.turnPhase === "AwaitingReaction" ? next.pendingReaction : null,
    };
    if (decisionDetails.skillSwapUnavailable === undefined) delete this.state.skillSwapUnavailable;
    else this.state.skillSwapUnavailable = decisionDetails.skillSwapUnavailable;
    this.authorization = decisionOf(frame);
    this.timing = reactionTiming;
  }

  /** 保留首个断档原因，后续校准仍更新局面。完整归座摘要才能重新确定前缀。 */
  private failLog(reason: string): GameLogGap {
    this.gap = new GameLogGap(reason);
    return this.gap;
  }

  appendLog({
    gameId,
    offset,
    lines,
  }: Pick<GameLogMsg, "gameId" | "offset" | "lines">):
    | Pick<GameLogMsg, "offset" | "lines">
    | GameLogGap
    | null {
    if (gameId !== this.state.gameId) throw new Error("收到非本局的日志增量");
    if (this.gap !== null) return null;
    const expected = this.state.log.length;
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > expected)
      return this.failLog(`对局日志断档，预期偏移 ${expected}，收到 ${offset}`);
    // 只在重传时逐行核对公开 JSON，先验证全部重叠部分再接受新行。
    const overlap = Math.min(lines.length, expected - offset);
    for (let index = 0; index < overlap; index++) {
      if (JSON.stringify(lines[index]) !== JSON.stringify(this.state.log[offset + index]))
        return this.failLog(`对局日志错位，公开行 ${offset + index} 与已收前缀不符`);
    }
    const added = overlap === 0 ? lines : lines.slice(overlap);
    if (added.length === 0) return null;
    this.state = {
      ...this.state,
      log: [...this.state.log, ...added],
      logCount: expected + added.length,
    };
    return { offset: expected, lines: added };
  }
}
