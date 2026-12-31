import type { SoundEvent, AudioPlaybackEnd } from "./fx/audio";
import type {
  GameDiagnosticTimelineEvent,
  GameDiagnosticTimelineState,
} from "./game-diagnostic-timeline";

type Audio = Extract<GameDiagnosticTimelineEvent, { kind: "audio" }>;
type Incident = Extract<
  GameDiagnosticTimelineEvent,
  { kind: "command"; reason: string } | { kind: "audio"; stage: "end" } | { kind: "error" }
>;
type Turn = GameDiagnosticTimelineState["turn"];

interface SoundCounts {
  instances: number;
  started: number;
  shortestGapMs: number | null;
  repeated: number;
  clips: Record<string, number>;
  ends: Partial<Record<AudioPlaybackEnd["reason"], number>>;
}

interface EarlierIncident {
  event: Incident;
  round: number;
  turn: number;
  count: number;
  last?: { at: number; round: number; turn: number; id?: number };
}

export interface DiagnosticHistory {
  sounds: Partial<Record<SoundEvent, SoundCounts>>;
  peak: number;
  earlier: EarlierIncident[];
  omitted: number;
}

const MAX_GROUPS = 64;

export function isDiagnosticIncident(event: GameDiagnosticTimelineEvent): event is Incident {
  switch (event.kind) {
    case "error":
      return true;
    case "audio":
      return event.stage === "end" && event.reason === "failed";
    case "command":
      return (
        event.stage === "blocked" || (event.stage === "result" && event.outcome !== "accepted")
      );
    default:
      return false;
  }
}

/** 只按故障内容归组。时间、实例号和命令号逐次变化，首末两次另留定位信息。 */
function groupKey(event: Incident): string {
  if (event.kind === "error") return JSON.stringify(["error", event.message]);
  if (event.kind === "audio") return JSON.stringify(["audio", event.sound, event.failure]);
  return JSON.stringify(["command", event.command, event.stage, event.reason]);
}

export class DiagnosticIncidents {
  private readonly groups = new Map<string, EarlierIncident>();
  private readonly recorded = new Set<string>();
  omitted = 0;

  constructor(
    private readonly limit: number,
    earlier: EarlierIncident[] = [],
  ) {
    for (const group of earlier) this.groups.set(groupKey(group.event), { ...group });
  }

  add(event: GameDiagnosticTimelineEvent, { round, turnNumber: turn }: Turn) {
    if (!isDiagnosticIncident(event)) return;
    const key = groupKey(event);
    const group = this.groups.get(key);
    if (group !== undefined) {
      group.count++;
      group.last = {
        round,
        turn,
        at: event.at,
        id:
          event.kind === "audio"
            ? event.instanceId
            : event.kind === "command"
              ? event.id
              : undefined,
      };
    } else {
      // 一类异常刷屏时，其它音效和命令仍各留首例。类别来自有限的内置事件表。
      const category =
        event.kind === "error"
          ? "error"
          : event.kind === "audio"
            ? `audio.${event.sound}`
            : `command.${event.command}.${event.stage}`;
      if (this.groups.size >= this.limit && this.recorded.has(category)) {
        this.omitted++;
        return;
      }
      this.recorded.add(category);
      this.groups.set(key, { event, round, turn, count: 1 });
    }
  }

  list() {
    return [...this.groups.values()];
  }
}

/** 只在播放通知和时间线淘汰时记账。上限由内置音效、同时开播实例和异常分组数决定。 */
export class GameDiagnosticHistory {
  private readonly sounds: DiagnosticHistory["sounds"] = {};
  private readonly previous = new Map<SoundEvent, { at: number; clip: string }>();
  private readonly active = new Set<number>();
  private peak = 0;
  readonly earlier = new DiagnosticIncidents(MAX_GROUPS);

  audio(event: Audio) {
    const { sound, instanceId, at } = event;
    const counts: SoundCounts = (this.sounds[sound] ??= {
      instances: 0,
      started: 0,
      shortestGapMs: null,
      repeated: 0,
      clips: {},
      ends: {},
    });
    if (event.stage === "end") {
      // 静音、切后台、开播前失败都可能只有结束通知。
      if (!this.active.delete(instanceId)) counts.instances++;
      counts.ends[event.reason] = (counts.ends[event.reason] ?? 0) + 1;
      return;
    }
    this.active.add(instanceId);
    this.peak = Math.max(this.peak, this.active.size);
    counts.instances++;
    counts.started++;
    const last = this.previous.get(sound);
    if (last !== undefined) {
      const gap = at - last.at;
      if (counts.shortestGapMs === null || gap < counts.shortestGapMs) counts.shortestGapMs = gap;
      if (event.clip !== undefined && last.clip === event.clip) counts.repeated++;
    }
    if (event.clip !== undefined) {
      counts.clips[event.clip] = (counts.clips[event.clip] ?? 0) + 1;
      this.previous.set(sound, { at, clip: event.clip });
    }
  }

  collect(): DiagnosticHistory {
    return structuredClone({
      sounds: this.sounds,
      peak: this.peak,
      earlier: this.earlier.list(),
      omitted: this.earlier.omitted,
    });
  }
}
