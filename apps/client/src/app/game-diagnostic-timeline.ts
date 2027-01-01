import type { GameControllerDiagnosticEvent } from "./controllers/controller";
import { GameDiagnosticHistory, type DiagnosticHistory } from "./game-diagnostic-history";
import type { AudioPlaybackEnd, AudioPlaybackEvent, AudioPlaybackFailure } from "./fx/audio";
import type { GameDiagnosticCapture, GameDiagnosticDecisions } from "./game-diagnostic-record";
import type { GameSnapshot } from "./store/gameStore";

export type GameDiagnosticControl = "hidden" | "locked" | "available";

export interface GameDiagnosticControls {
  capital: GameDiagnosticControl;
  jinnang: GameDiagnosticControl;
  reaction: GameDiagnosticControl;
  decisionScroll: GameDiagnosticControl;
  target: "seat" | "city" | null;
  peeking: boolean;
  preparing: boolean;
}

export interface GameDiagnosticTimelineState {
  turn: Pick<
    GameDiagnosticCapture["client"],
    "phase" | "setupPhase" | "turnPhase" | "round" | "turnNumber" | "activeIndex" | "decisionOwner"
  >;
  decision: Pick<GameDiagnosticCapture["client"], "pendingLand" | "choices"> &
    GameDiagnosticDecisions &
    Pick<GameSnapshot, "pendingDebt" | "treasureVisitor" | "pendingJinnang" | "pendingSkill"> & {
      reactionSeq: number | null;
      /** 反应条到点锁定，使用本段的单调毫秒。 */
      reactionDeadlineAt: number | null;
    };
  interaction: Pick<
    GameDiagnosticCapture["client"],
    "seat" | "interactive" | "selfPresenting" | "pending" | "fxBusy" | "autopilotOn"
  >;
  connection: GameDiagnosticCapture["connection"];
  controls: GameDiagnosticControls;
}

type WithoutGameId<Event> = Event extends { gameId: string } ? Omit<Event, "gameId"> : never;
type ControllerObservation = WithoutGameId<GameControllerDiagnosticEvent>;
type AuthorityObservation = Extract<ControllerObservation, { kind: "authorityLog" }>;
type AudioObservation = {
  kind: "audio";
  at: number;
  instanceId: AudioPlaybackEvent["instanceId"];
  sound: AudioPlaybackEvent["sound"];
} & (
  | { stage: "start"; clip?: string }
  | { stage: "end"; reason: AudioPlaybackEnd["reason"]; failure?: AudioPlaybackFailure }
);

const MEDIA_ERROR = ["媒体错误", "载入中止", "载入失败", "解码失败", "不支持音源"];
export const MAX_ERROR_LENGTH = 256;

/** 近期错误和时间线共用同一行，摘要按此去重。 */
export function audioFailureText(
  { instanceId, sound }: Pick<AudioObservation, "instanceId" | "sound">,
  failure: AudioPlaybackFailure,
): string {
  const cause =
    failure.source === "play"
      ? `play() 被拒 ${failure.name}`
      : failure.code === null
        ? "媒体错误"
        : `${MEDIA_ERROR[failure.code]} MediaError ${failure.code}`;
  return `音效 #${instanceId} ${sound} 结束（播放失败） ${failure.clip} ${cause} ${failure.message}`
    .trimEnd()
    .slice(0, MAX_ERROR_LENGTH);
}

type Observation =
  | ControllerObservation
  | AudioObservation
  | { kind: "error"; at: number; message: string };

export type GameDiagnosticTimelineEvent =
  | Observation
  | { kind: "state"; at: number; changes: Partial<GameDiagnosticTimelineState> };

export interface GameDiagnosticTimelineDump {
  timeOrigin: number;
  /** 与帧诊同用 performance.now() 相对毫秒。 */
  startedAt: number;
  capturedAt: number;
  /** 已包含被淘汰的状态变化，各项 changes 在此基础上按组覆盖。 */
  baseline: { at: number; state: GameDiagnosticTimelineState };
  /** 较早的收包证据没有对应的对局屏观测。 */
  authorityAnchorBeforeStart: AuthorityObservation | null;
  events: GameDiagnosticTimelineEvent[];
  /** 整个采集段的音效统计与已离开近期窗口的异常。旧归档没有这项。 */
  history?: DiagnosticHistory;
  omitted: number;
}

const MAX_EVENTS = 512;

/** 正常追加只改一个槽，迟到的收包序位按实际时间入列。 */
export class GameDiagnosticTimeline {
  readonly startedAt = performance.now();
  private readonly timeOrigin = performance.timeOrigin;
  private readonly events: GameDiagnosticTimelineEvent[] = [];
  private readonly history = new GameDiagnosticHistory();
  private head = 0;
  private omitted = 0;
  private baseline: GameDiagnosticTimelineDump["baseline"];
  private authorityAnchorBeforeStart: AuthorityObservation | null = null;

  constructor(
    private state: GameDiagnosticTimelineState,
    private readonly observeFrame?: (event: GameDiagnosticTimelineEvent) => void,
  ) {
    this.baseline = { at: this.startedAt, state };
  }

  observe(changes: Partial<GameDiagnosticTimelineState>): void {
    const at = performance.now();
    const delta: Partial<GameDiagnosticTimelineState> = {};
    for (const key of Object.keys(changes) as (keyof GameDiagnosticTimelineState)[]) {
      if (JSON.stringify(changes[key]) !== JSON.stringify(this.state[key])) {
        Object.assign(delta, { [key]: changes[key] });
      }
    }
    if (Object.keys(delta).length === 0) return;
    this.state = { ...this.state, ...delta };
    this.push({ kind: "state", at, changes: delta });
  }

  observeControls(controls: Partial<GameDiagnosticControls>): void {
    this.observe({ controls: { ...this.state.controls, ...controls } });
  }

  record(event: Observation, initialAuthorityAnchor = false): void {
    if (event.kind === "audio") this.history.audio(event);
    if (event.kind === "authorityLog" && (initialAuthorityAnchor || event.at < this.startedAt)) {
      if (event.source === "snapshot") this.authorityAnchorBeforeStart = event;
      else this.omitted++;
      return;
    }
    this.push(event);
  }

  private push(event: GameDiagnosticTimelineEvent): void {
    if (event.kind === "command" || event.kind === "state") this.observeFrame?.(event);
    if (event.at < this.baseline.at) {
      this.omitted++;
      return;
    }
    let end = this.events.length;
    if (end === MAX_EVENTS) {
      this.omitted++;
      const oldest = this.events[this.head];
      if (event.at < oldest.at) {
        this.baseline = { ...this.baseline, at: event.at };
        return;
      }
      this.history.earlier.add(oldest, this.baseline.state.turn);
      this.baseline = {
        at: oldest.at,
        state:
          oldest.kind === "state"
            ? { ...this.baseline.state, ...oldest.changes }
            : this.baseline.state,
      };
      this.head = (this.head + 1) % MAX_EVENTS;
      end--;
    }
    while (end > 0) {
      const prior = this.events[(this.head + end - 1) % MAX_EVENTS];
      if (prior.at <= event.at) break;
      this.events[(this.head + end) % MAX_EVENTS] = prior;
      end--;
    }
    this.events[(this.head + end) % MAX_EVENTS] = event;
  }

  collect(): GameDiagnosticTimelineDump {
    return {
      timeOrigin: this.timeOrigin,
      startedAt: this.startedAt,
      capturedAt: performance.now(),
      baseline: this.baseline,
      authorityAnchorBeforeStart: this.authorityAnchorBeforeStart,
      events: [...this.events.slice(this.head), ...this.events.slice(0, this.head)],
      history: this.history.collect(),
      omitted: this.omitted,
    };
  }
}
