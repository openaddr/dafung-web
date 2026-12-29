import { recordAttack } from "@app/frameDiag";
import { motionPreference, prefersReducedMotion } from "@app/hooks/use-media-query";
import { getAudio } from "./audio";
import type { CityStrike, StrikeFrame, StrikePlayback } from "./city-strike";
import {
  CITY_STRIKE,
  fireTravelMs,
  siegeWeapon,
  waitForPlayback,
  type PlaybackSignal,
} from "./timings";

type Contact = Pick<StrikeFrame, "strike" | "group" | "loss">;
type StopReason = "减动" | "追帧吸附" | "重新同步" | "查阅或应答";

export type AttackBeat =
  | { stage: "flight"; strike: CityStrike; until: number }
  | { stage: "hit"; strike: CityStrike; tiles: number[]; duration: number; id: number };

function attackName({ strike, loss }: Contact) {
  if (loss?.origin === "fireWall" || strike.cardId === "火烧连营") return "火烧连营";
  return siegeWeapon(strike.cardId) ? strike.cardId : null;
}

function damaged({ strike, loss, group }: Contact) {
  const cities = group ? group.cities : loss === null ? [] : [{ strike, loss }];
  return cities.filter(({ loss }) => loss.shieldLoss > 0 || loss.defenseLoss > 0);
}

/** 器物不持有城况写权。正常由落线和首帧实扣驱动，接续输入只交接尚未播完的器物。 */
export class AttackMotion {
  private current: AttackBeat | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private tail: ReturnType<typeof setTimeout> | null = null;
  private readonly resolved = new WeakSet<CityStrike>();
  private continued: { strike: CityStrike; start: () => void }[] = [];
  private ready: (() => void) | null = null;
  private serial = 0;

  constructor(private readonly render: (beat: AttackBeat | null) => void) {}

  private show(beat: AttackBeat | null) {
    if (this.timer !== null) clearTimeout(this.timer);
    if (this.tail !== null) clearTimeout(this.tail);
    this.timer = null;
    this.tail = null;
    this.current = beat;
    this.render(beat);
  }

  /** 只让表现队列等前一次命中。新授权、限时应答、归账和输入不经过这里。 */
  beforeNext(signal: PlaybackSignal) {
    if (this.timer === null || prefersReducedMotion()) return;
    return waitForPlayback(
      (finish) => {
        this.ready = finish;
        return () => {
          this.ready = null;
        };
      },
      signal,
      motionPreference(),
    );
  }

  private release() {
    this.show(null);
    const next = this.continued.shift();
    if (next) return next.start();
    const ready = this.ready;
    this.ready = null;
    if (ready) ready();
  }

  launch(strike: CityStrike) {
    if (!siegeWeapon(strike.cardId) || prefersReducedMotion()) return;
    const until = performance.now() + CITY_STRIKE.line(strike.nearby, strike.cardId);
    this.show({ stage: "flight", strike, until });
  }

  finishMiss(frame: StrikeFrame) {
    if (this.current?.strike === frame.strike) this.show(null);
    const card = attackName(frame);
    if (frame.stage === "voided" && card) recordAttack(card, "识破作废");
  }

  impact(contact: Contact) {
    const card = attackName(contact);
    const { strike } = contact;
    if (!card || this.resolved.has(strike)) return;
    const cities = damaged(contact);
    if (cities.length === 0) return;
    this.resolved.add(strike);
    if (prefersReducedMotion()) {
      recordAttack(card, "减动");
      return;
    }
    const life = strike.fireSource ? CITY_STRIKE.fireSweepMs : CITY_STRIKE.breachMs;
    const tiles = cities.map(({ strike }) => strike.tileIndex);
    this.show({ stage: "hit", strike, tiles, duration: life, id: ++this.serial });
    // 末城已完整留过命中拍后，只有空闲时才让余焰自然收尽。
    const focus = strike.fireSource ? fireTravelMs(life) + CITY_STRIKE.breachMs : life;
    this.timer = setTimeout(() => {
      if (this.ready || this.continued.length || focus >= life) return this.release();
      this.timer = null;
      this.tail = setTimeout(() => this.show(null), life - focus);
    }, focus);
    recordAttack(card, "命中");
  }

  /** 同一张牌已在飞行时不重启；前摇尚未结束时直接发射。旧结算队列已交还城防和金额。 */
  handoff(payments: StrikePlayback["pending"], reason: StopReason | "接续操作") {
    for (const payment of payments) {
      if (payment.kind !== "strikeResult") continue;
      const card = attackName(payment);
      if (!card) continue;
      if (this.resolved.has(payment.strike)) {
        if (reason === "查阅或应答" && this.current?.strike === payment.strike) this.release();
        continue;
      }
      if (payment.loss === null) {
        recordAttack(card, "识破作废");
        continue;
      }
      const hits = damaged(payment);
      if (hits.length === 0 || reason !== "接续操作") {
        if (this.current?.strike === payment.strike) this.show(null);
        if (hits.length) recordAttack(card, reason);
        continue;
      }
      recordAttack(card, reason);
      const sound = hits.find(({ loss }) => loss.sound !== null)?.loss.sound;
      const play = sound && getAudio().defer(sound);
      const start = () => {
        const land = () => {
          this.impact(payment);
          if (play && !prefersReducedMotion()) play();
        };
        if (payment.strike.fireSource || prefersReducedMotion()) return land();
        if (this.current?.strike !== payment.strike) this.launch(payment.strike);
        const flight = this.current;
        if (flight?.stage !== "flight") throw new Error("攻城器物缺少飞行起点");
        this.timer = setTimeout(land, flight.until - performance.now());
      };
      if (this.timer !== null) this.continued.push({ strike: payment.strike, start });
      else start();
    }
  }

  /** 新回合接管沙盘时，同时撤掉上回合已交给器物层的余拍。 */
  finishBefore(turn: number) {
    this.continued = this.continued.filter(({ strike }) => strike.turn >= turn);
    if (this.current && this.current.strike.turn < turn) {
      if (this.current.stage === "flight") recordAttack(this.current.strike.cardId!, "跨回合选牌");
      this.release();
    }
  }

  stop(reason: StopReason) {
    this.continued.length = 0;
    if (this.current === null) return;
    if (this.current.stage === "flight") {
      // 正常飞行时实扣仍在 pending 中，随后静读该笔时不重复记一次中断。
      this.resolved.add(this.current.strike);
      recordAttack(this.current.strike.cardId!, reason);
    }
    this.release();
  }
}
