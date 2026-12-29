import { foldEventBatch } from "./event-fold";
import type { SeatSnapshot } from "./seat-record";
import type { EventBatchMsg, GameLogMsg, ReactionTiming, SeatDecision, SnapshotMsg } from "./wire";

function decisionOf({ decisionPoint, decisionOptions, autopilot }: SeatDecision): SeatDecision {
  return { decisionPoint, decisionOptions, autopilot };
}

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

  constructor(summary: SnapshotMsg) {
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
      ...state
    } = structuredClone(summary);
    this.state = { ...state, events: [] };
    this.authorization = decisionOf(summary);
    this.timing = reactionTiming;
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

  appendLog({ gameId, offset, lines }: GameLogMsg): Pick<GameLogMsg, "offset" | "lines"> | null {
    if (gameId !== this.state.gameId) throw new Error("收到非本局的日志增量");
    const expected = this.state.log.length;
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > expected)
      throw new Error(`对局日志断档，预期偏移 ${expected}，收到 ${offset}`);
    const added = lines.slice(expected - offset);
    if (added.length === 0) return null;
    this.state = {
      ...this.state,
      log: [...this.state.log, ...added],
      logCount: expected + added.length,
    };
    return { offset: expected, lines: added };
  }
}
