import { foldEventBatch } from "./event-fold";
import type { SeatSnapshot } from "./seat-record";
import type { EventBatchMsg, GameLogMsg, ReactionTiming, SeatDecision, SnapshotMsg } from "./wire";

function decisionOf({ decisionPoint, decisionOptions, autopilot }: SeatDecision): SeatDecision {
  return { decisionPoint, decisionOptions, autopilot };
}

class SeatReplica {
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
    const { events, progress, decisionOptions, decisionDetails, reactionTiming } = frame;
    const next = foldEventBatch(this.state, events);
    const play = decisionOptions?.kind === "playJinnang" ? decisionOptions : null;
    this.state = {
      ...next,
      ...progress,
      roundSkillDraft: decisionDetails === undefined ? null : decisionDetails.roundSkillDraft,
      nextSkillDraftRound:
        decisionDetails === undefined ? null : decisionDetails.nextSkillDraftRound,
      choices: decisionDetails === undefined ? [] : decisionDetails.choices,
      pendingJinnang: play === null ? null : play.pendingJinnang,
      pendingSkill: play === null ? null : play.pendingSkill,
      pendingReaction: progress.turnPhase === "AwaitingReaction" ? next.pendingReaction : null,
    };
    if (decisionDetails?.skillSwapUnavailable === undefined) delete this.state.skillSwapUnavailable;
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

export type { SeatReplica };

/** 首连、重连与校准都从同一座位摘要恢复。 */
export function hydrateSeatReplica(summary: SnapshotMsg): SeatReplica {
  return new SeatReplica(summary);
}

/** 局面和授权在同一事件拍一起推进。 */
export function applySeatEventBatch(replica: SeatReplica, frame: EventBatchMsg): void {
  replica.apply(frame);
}

/** 尾段按已投影的日志行号续接。重复交付的行只保留一次。 */
export function appendSeatReplicaLog(
  replica: SeatReplica,
  frame: GameLogMsg,
): Pick<GameLogMsg, "offset" | "lines"> | null {
  return replica.appendLog(frame);
}
