import type { CityStrike, StrikePlayback } from "./city-strike";
import type {
  ActionProgress,
  SeatChange,
  PassiveSkillCue,
  PresentationEvent,
} from "./presentation";
import { settlementSignal } from "./settlement-reading";
import { playbackSignal } from "./timings";

/** 同批可能跨回合。选牌时收回仍在播放的旧段，从本回合第一项继续。 */
export interface BoardPlayback {
  start: number;
  stop: AbortController;
}

/** 首个行动入队即定位，真正开播才有当前事件。保留出手身份，防止把前一击的
 *  归账阶段算给已经并行起步的行军，或把快查另一城的结果当成本次命中。 */
interface PlaybackPosition extends ActionProgress {
  readonly event?: PresentationEvent["kind"];
  readonly strike?: CityStrike;
}

export interface PlaybackState {
  readonly progress: PlaybackPosition | null;
  readonly pendingSeatChanges: readonly SeatChange[];
}

/** 界面与战斗编排读同一帧。进度不另存一份会随打断失效的攻城阶段。 */
export function playbackStage({ progress, strike }: PlaybackState & { strike: StrikePlayback }) {
  if (!progress) return null;
  if (!progress.event) return "queued";
  const { frame } = strike;
  if (
    progress.strike &&
    frame &&
    (frame.strike === progress.strike ||
      frame.group?.cities.some((city) => city.strike === progress.strike))
  )
    return frame.stage;
  return progress.event;
}

/** 同一次播放可以跨批，归座、吸附或换局后，旧批和它交出的回调一并失效。 */
export class PlaybackProgress {
  private lifetime = new AbortController();

  constructor(
    private readonly read: () => PlaybackState,
    private readonly publish: (changes: Partial<PlaybackState>) => void,
    private readonly cityChanged: (tile: number) => void,
  ) {}

  /** 事件可能合批或只改变席位。队列已有前序时，把本批变更留给对应公开序号。 */
  queue(events: readonly PresentationEvent[], changes: readonly SeatChange[], playing: boolean) {
    const first = events.find((event) => event.progress)?.progress;
    if (!playing && !first) return;
    const { progress, pendingSeatChanges } = this.read();
    const start = progress === null && first;
    if (start || changes.length)
      this.publish({
        ...(start && { progress: start }),
        ...(changes.length > 0 && { pendingSeatChanges: pendingSeatChanges.concat(changes) }),
      });
  }

  /** 归座和吸附作废整批；接选或应答交还结算；查城只交还同一次出手。
   *  旧回合停止后仍要交接建都、补给、交易、轮末收入和按席交付的密探结果。 */
  begin(isCurrent: () => boolean, settlement: AbortSignal, board?: BoardPlayback) {
    const { signal: lifetime } = this.lifetime;
    const current = () => !lifetime.aborted && isCurrent();
    const queueSignal = playbackSignal(lifetime, settlement);
    const step = (event: PresentationEvent, index: number) => {
      const visual =
        event.kind !== "capitalFounded" &&
        event.kind !== "supplyRain" &&
        event.kind !== "cashDelta" &&
        event.kind !== "cityIncome" &&
        event.kind !== "peekRevealed";
      if (visual && board && index < board.start) return;
      const stop = visual ? board?.stop.signal : undefined;
      const local = settlementSignal(event);
      if (local?.aborted) return;
      const action = local ? playbackSignal(queueSignal, local) : queueSignal;
      const signal = stop ? playbackSignal(action, stop) : action;
      const active = () =>
        current() && !stop?.aborted && !local?.aborted && !(event.strike && settlement.aborted);
      const reveal = () => {
        // 等读牌或补给时可能恰好查阅了本次结算。不能用已交还的事件推进公开进度。
        if (!active()) return false;
        // 购地、变卖与破产交割可直接换主，不经过下一击。
        if (event.kind === "propertyChanged") this.cityChanged(event.tileIndex);
        this.advance(event);
        return true;
      };
      return { signal, active, reveal };
    };
    return { current, queueSignal, step };
  }

  /** 等读牌、补给等前序真正让位后，才同步揭晓行动和席位读数。 */
  private advance({ progress, kind, strike }: PresentationEvent) {
    if (!progress) return;
    const { progress: current, pendingSeatChanges } = this.read();
    if (current && progress.seq < current.seq) return;
    const reveal = pendingSeatChanges.some((row) => !row.passed && row.seq <= progress.seq);
    if (
      progress.seq === current?.seq &&
      current.actionId === progress.actionId &&
      current.event === kind &&
      current.strike === strike &&
      !reveal
    )
      return;
    this.publish({
      progress: { ...progress, event: kind, strike },
      ...(reveal && {
        pendingSeatChanges: pendingSeatChanges.filter(
          (row) => row.passed || row.seq > progress.seq,
        ),
      }),
    });
  }

  /** 沿途收入等真正离城，拦停扣牌等实际接手该回合。两者可以早于或晚于主行动。 */
  private revealSeats(reveal: (change: SeatChange) => boolean) {
    const { pendingSeatChanges } = this.read();
    const pending = pendingSeatChanges.filter((row) => !reveal(row));
    if (pending.length !== pendingSeatChanges.length) this.publish({ pendingSeatChanges: pending });
  }

  passCity(cue: PassiveSkillCue) {
    this.revealSeats((row) => row.passed === cue);
  }

  alignInterception(seat?: number, through?: number) {
    this.revealSeats(
      ({ interception }) =>
        interception !== undefined &&
        (seat === undefined || seat === interception.mover) &&
        (through === undefined || through >= interception.turn),
    );
  }

  drain() {
    const { progress, pendingSeatChanges } = this.read();
    if (progress !== null || pendingSeatChanges.length)
      this.publish({ progress: null, pendingSeatChanges: [] });
  }

  reset() {
    this.lifetime.abort();
    this.lifetime = new AbortController();
    this.drain();
  }
}
