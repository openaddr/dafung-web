import { useFxStore } from "./fxStore";
import type {
  CashFlyEvent,
  CashPresentationEvent,
  FxSink,
  MarchReadout,
  PresentationEvent,
} from "./presentation";

type MarchEvent = Extract<
  PresentationEvent,
  { kind: "diceRolled" | "tokenMoved" | "marchReadout" }
>;

function marchOf(event: PresentationEvent) {
  if (event.kind === "marchReadout") return event.readout;
  if (event.kind === "diceRolled" || event.kind === "tokenMoved") return event.march;
  return undefined;
}

/** 回前台与积压吸附沿用同一条交接规则。新行动开始时撤下上次的落点。 */
export function marchAfter(current: MarchReadout | null, event: PresentationEvent) {
  if (event.kind === "marchReadout") return event.readout;
  if (
    event.kind === "diceRolled" ||
    event.kind === "treasureExploration" ||
    (event.kind === "publicCards" && event.enter === "root")
  )
    return null;
  return current;
}

/** 主动查阅或接续操作只交还已确认的离城收入，不补画过格和归账声。 */
export function alignPassedCities(through?: number, mover?: number) {
  const { pendingSeatChanges, showSeatSkill } = useFxStore.getState();
  for (const { passed } of pendingSeatChanges) {
    if (passed?.source?.kind !== "city") continue;
    const { march } = passed.source;
    if (mover !== undefined && march.seat !== mover) continue;
    if (through === undefined || march.turn <= through) showSeatSkill(passed);
  }
}

/** 每批只交接本批确认的路段。查阅过旧批不妨碍同回合放行后接入新路段。
 *  时序由 present 交付，位移与到格由行军会话交付，这里不另起计时器。 */
export class MarchChoreography {
  private readonly aligned = new Map<number, "read" | "trade">();
  private readonly departures = new Map<number, CashFlyEvent>();

  constructor(private readonly sink: FxSink) {}

  alignedEvent(event: PresentationEvent) {
    const march = marchOf(event);
    return march !== undefined && this.aligned.has(march.turn);
  }

  /** 提前交还只到指定的实际回合，同席额外回合仍接着走。 */
  align(events: readonly PresentationEvent[], seat: number, through?: number, tradeTurn?: number) {
    let latest: MarchReadout | null = null;
    for (const event of events) {
      const march = marchOf(event);
      if (march?.seat !== seat || (through !== undefined && march.turn > through)) continue;
      this.aligned.set(march.turn, march.turn === tradeTurn ? "trade" : "read");
      if (event.kind === "marchReadout") latest = event.readout;
    }
    return latest;
  }

  /** 车水马龙的回执早于路径。到离开这一城的第一帧才给席位入账。 */
  holdIncome({ playerId, from, amount, sound }: CashPresentationEvent, skipped: boolean) {
    if (!sound || sound === "pay" || sound.skill?.source?.kind !== "city") return false;
    const { march, tileIndex } = sound.skill.source;
    if (!skipped && !this.aligned.has(march.turn))
      this.departures.set(tileIndex, { playerId, from, amount, arrivalCues: [sound] });
    return true;
  }

  play(
    event: MarchEvent,
    active: () => boolean,
    ahead: (matches: (next: PresentationEvent) => boolean) => boolean,
    holdStop?: () => void | Promise<void>,
  ) {
    if (event.kind === "marchReadout") {
      const { readout } = event;
      // 同批或跨批早到的答复都只续走或止步，不再显示已过期的暂驻。
      if (
        readout.stage === "inspection" &&
        ahead(
          (next) =>
            next.kind === "marchReadout" &&
            next.readout.turn === readout.turn &&
            next.readout.seat === readout.seat,
        )
      )
        return;
      const stopped = readout.stage === "arrived" && readout.interceptedBy;
      const aligned = this.aligned.get(readout.turn);
      // 同批交涉只提前交还棋子，拦停仍随这张牌交枪。查阅后静留结果。
      if (!aligned || (aligned === "trade" && stopped)) {
        this.sink.setMarchReadout(readout);
        if (stopped) this.sink.playSound("ambushClash");
      }
      if (stopped && holdStop) return holdStop();
      return;
    }

    if (this.alignedEvent(event)) return;
    const { march } = event;
    if (march) this.sink.setMarchReadout(march);
    if (event.kind === "diceRolled") {
      this.sink.playSound("diceLand");
      return;
    }

    const { playerId, keyframes } = event;
    const live = () => active() && !this.alignedEvent(event);
    let readout = march;
    return this.sink.marchToken(playerId, keyframes, {
      start: (timeline) => {
        if (!readout || !live()) return;
        readout = { ...readout, timeline };
        this.sink.setMarchReadout(readout);
      },
      leave: (index) => {
        const tile = keyframes[index].from;
        const income = this.departures.get(tile);
        if (!income || !live()) return;
        this.departures.delete(tile);
        this.sink.landPulse(income.from);
        this.sink.cashFly(income);
      },
      arrive: (index) => {
        if (!readout || !live()) return;
        // 不再累加另一份进度。已走前缀加上棋子刚进的格，和步数带共用段序。
        this.sink.setMarchReadout({ ...readout, walked: readout.approach.length + index + 1 });
      },
    });
  }
}
