import { recordAttack } from "@app/frameDiag";
import { motionPreference, prefersReducedMotion } from "@app/hooks/use-media-query";
import { getAudio } from "./audio";
import type {
  CityStrike,
  StrikeFrame,
  StrikeGroup,
  StrikeLoss,
  StrikePlayback,
  StrikeResult,
} from "./city-strike";
import type { PublicCardTable } from "./public-cards";
import {
  CITY_STRIKE,
  fireTravelMs,
  siegeWeapon,
  waitForPlayback,
  type PlaybackSignal,
} from "./timings";

type Contact = Pick<StrikeFrame, "strike" | "group" | "loss">;
type StopReason = "减动" | "追帧吸附" | "重新同步" | "查阅或应答";

interface HitSound {
  pending: boolean;
  play(): void;
  playedAt?: number;
}

interface PendingReward {
  turn: number;
  coin(): void;
  timer?: ReturnType<typeof setTimeout>;
}

export interface SiegeContact {
  shield: "held" | "broken" | null;
  gate: boolean;
  gateDelay: number;
}

export type AttackBeat =
  | { stage: "flight"; strike: CityStrike; duration: number; until: number }
  | {
      stage: "hit";
      strike: CityStrike;
      tiles: number[];
      duration: number;
      id: number;
      siege: SiegeContact | null;
    };

/** 只读正在展示的这一击。待答和生效都用 target 拍，零实扣的终判也停在这一拍。 */
export function siegeFocus(
  frame: StrikeFrame | null,
  verdict: PublicCardTable["stage"] | undefined,
) {
  if (!frame || !siegeWeapon(frame.strike.cardId)) return null;
  if (frame.stage === "source" || frame.stage === "card") return frame.stage;
  if (frame.loss !== null) return "result";
  if (frame.stage === "voided" || verdict === "voided" || verdict === "failed") return "withdraw";
  if (verdict === "waiting" || verdict === "settling") return "waiting";
  return verdict === "played" || verdict === "restored" ? "approach" : null;
}

function attackName({ strike, loss }: Contact) {
  if (loss?.origin === "fireWall" || strike.cardId === "火烧连营") return "火烧连营";
  return siegeWeapon(strike.cardId) ? strike.cardId : null;
}

function tookDamage({ shieldLoss, defenseLoss }: StrikeLoss) {
  return shieldLoss > 0 || defenseLoss > 0;
}

function damaged({ strike, loss, group }: Contact) {
  const cities = group ? group.cities : loss === null ? [] : [{ strike, loss }];
  return cities.filter(({ loss }) => tookDamage(loss));
}

/** 器物不持有城况写权。正常由落线和首帧实扣驱动，接续输入只交接尚未播完的器物。 */
export class AttackMotion {
  private current: AttackBeat | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** 火路内的重音和命中拍后的余焰不重叠，随当前器物一并撤回。 */
  private fireTimer: ReturnType<typeof setTimeout> | null = null;
  private hitAt = 0;
  private readonly resolved = new WeakSet<CityStrike>();
  private readonly ignited = new WeakSet<CityStrike>();
  private readonly sounds = new WeakMap<StrikeLoss, HitSound>();
  private readonly rewards = new Map<HitSound, PendingReward>();
  private continued: { strike: CityStrike; start: () => void }[] = [];
  private ready: (() => void) | null = null;
  private serial = 0;

  constructor(
    private readonly render: (beat: AttackBeat | null) => void,
    private readonly lightRoof: (strike: CityStrike) => void,
  ) {}

  /** 火头过后仍可能在交接。每城只点一次，余焰退尽后接选也不重燃。 */
  private ignite(strike: CityStrike) {
    if (this.ignited.has(strike) || prefersReducedMotion()) return;
    this.ignited.add(strike);
    this.lightRoof(strike);
  }

  private show(beat: AttackBeat | null) {
    if (this.timer !== null) clearTimeout(this.timer);
    if (this.fireTimer !== null) clearTimeout(this.fireTimer);
    this.timer = null;
    this.fireTimer = null;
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

  launch(strike: CityStrike, receipts: StrikePlayback["pending"]) {
    if (!siegeWeapon(strike.cardId) || prefersReducedMotion()) return;
    // 等待应答时也能看到目标。只给本次已有实扣的器物配声，空城计免损仍留白。
    const confirmed = receipts.some(
      (row) =>
        row.kind === "strikeResult" &&
        row.strike === strike &&
        row.loss !== null &&
        tookDamage(row.loss),
    );
    this.deferLaunch(strike, confirmed)();
  }

  /** 接选时在入队前登记声音，静音或切后台会让尚未飞出的声音一同失效。 */
  private deferLaunch(strike: CityStrike, confirmed: boolean) {
    const duration = CITY_STRIKE.line(strike.nearby, strike.cardId);
    const play =
      confirmed && getAudio().defer(strike.cardId === "冲车" ? "ramRoll" : "stoneFlight", duration);
    return () => {
      this.show({ stage: "flight", strike, duration, until: performance.now() + duration });
      if (play) play();
    };
  }

  finishMiss(frame: StrikeFrame) {
    if (this.current?.strike === frame.strike) this.show(null);
    const card = attackName(frame);
    if (frame.stage === "voided" && card) recordAttack(card, "识破作废");
  }

  impact(contact: StrikeFrame | StrikeResult) {
    const { loss } = contact;
    const stagedFire =
      "stage" in contact && contact.group !== undefined && loss?.origin === "fireWall";
    if (stagedFire && tookDamage(loss)) this.ignite(contact.strike);
    const card = attackName(contact);
    // 连营焦点随实扣前进，火头与接选始终绑定整张牌的首城。
    const strike = contact.group ? contact.group.cities[0].strike : contact.strike;
    if (!card || this.resolved.has(strike)) return;
    const cities = damaged(contact);
    if (cities.length === 0) return;
    this.resolved.add(strike);
    if (prefersReducedMotion()) {
      recordAttack(card, "减动");
      return;
    }
    // 接选会先交还城况。受力部位随原击定格，不从已对齐的城匾反推。
    const { shieldLoss, shield, defenseLoss } = cities[0].loss;
    const siege: SiegeContact | null = siegeWeapon(card)
      ? {
          shield: shieldLoss === 0 ? null : shield === 0 ? "broken" : "held",
          gate: defenseLoss > 0,
          gateDelay: shieldLoss > 0 && defenseLoss > 0 ? CITY_STRIKE.barMs : 0,
        }
      : null;
    const duration = siege ? CITY_STRIKE.breachMs : CITY_STRIKE.fireSweepMs;
    const life = siege ? duration + siege.gateDelay : duration;
    // 正常逐城结算只点起一次火头，城楼火焰随各自首次实扣亮起。提前接选则整张牌已揭晓。
    const tiles = stagedFire ? [] : cities.map(({ strike }) => strike.tileIndex);
    this.hitAt = performance.now();
    this.show({ stage: "hit", strike, tiles, duration, id: ++this.serial, siege });
    // 末城留过命中拍就可接下一击。空闲时让余焰或破盾后的尘屑自然收尽。
    const focus = siege ? duration : fireTravelMs(duration) + CITY_STRIKE.breachMs;
    this.timer = setTimeout(() => {
      if (this.ready || this.continued.length || focus >= life) return this.release();
      this.timer = null;
      this.fireTimer = setTimeout(() => this.show(null), life - focus);
    }, focus);
    recordAttack(card, "命中");
  }

  /** 连营在各城分完同一扣防拍时就能归账，火声在这一拍内渐出。 */
  deferSweep() {
    return getAudio().defer("fireSweep", CITY_STRIKE.breachMs);
  }

  afterFire(play: () => void, shield: boolean) {
    if (prefersReducedMotion()) return play();
    const gap = shield ? CITY_STRIKE.barMs : fireTravelMs(CITY_STRIKE.fireSweepMs) / 2;
    const delay = Math.ceil(this.hitAt + gap - performance.now());
    if (delay <= 0) return play();
    if (this.fireTimer !== null) clearTimeout(this.fireTimer);
    this.fireTimer = setTimeout(play, delay);
  }

  /** 首帧实扣只说明器物已命中。退盾、空城之后才揭晓的重音仍可由接选交接。 */
  deferHit(loss: StrikeLoss) {
    if (loss.sound === null) return;
    const prior = this.sounds.get(loss);
    if (prior) return prior.play;
    const play = getAudio().defer(loss.sound);
    const cue: HitSound = {
      pending: true,
      play: () => {
        if (!cue.pending) return;
        cue.pending = false;
        if (play()) cue.playedAt = performance.now();
        this.scheduleReward(cue, loss);
      },
    };
    this.sounds.set(loss, cue);
    return cue.play;
  }

  /** 余额已随操作交还。合计落币只补足与本张连营命中声之间尚缺的时间。 */
  afterHit(group: StrikeGroup, coin: () => void) {
    const city = group.cities.find(({ loss }) => loss.origin === "fireWall" && loss.sound !== null);
    if (!city || prefersReducedMotion()) return coin();
    const cue = this.sounds.get(city.loss);
    if (!cue) throw new Error("连营分银缺少本次实扣的命中声");
    this.rewards.set(cue, { turn: city.strike.turn, coin });
    if (!cue.pending) this.scheduleReward(cue, city.loss);
  }

  private scheduleReward(cue: HitSound, loss: StrikeLoss) {
    const reward = this.rewards.get(cue);
    if (!reward) return;
    const pay = () => {
      this.rewards.delete(cue);
      reward.coin();
    };
    if (cue.playedAt === undefined) return pay();
    const gap =
      loss.sound === "cityConquest" ? CITY_STRIKE.conquestCoinMs : CITY_STRIKE.breachMs / 2;
    const delay = Math.ceil(cue.playedAt + gap - performance.now());
    if (delay <= 0) return pay();
    reward.timer = setTimeout(pay, delay);
  }

  /** 同一张牌已在飞行时不重启；前摇尚未结束时直接发射。旧结算队列已交还城防和金额。 */
  handoff(payments: StrikePlayback["pending"], reason: StopReason | "接续操作") {
    for (const payment of payments) {
      if (payment.kind !== "strikeResult") continue;
      // 火攻没有在途器物，直接随交还的城况揭晓实扣。
      if (payment.loss?.origin === "fireBlast") {
        if (reason === "接续操作") this.deferHit(payment.loss)?.();
        continue;
      }
      const card = attackName(payment);
      if (!card) continue;
      const hits = damaged(payment);
      const result = hits.find(({ loss }) => loss.sound !== null)?.loss;
      const play = reason === "接续操作" && result ? this.deferHit(result) : undefined;
      if (this.resolved.has(payment.strike)) {
        if (reason === "接续操作" && payment.group && payment.loss?.origin === "fireWall")
          for (const hit of hits) this.ignite(hit.strike);
        if (play && (result?.sound === "cityConquest" || result?.sound === "cityBreach")) {
          if (payment.strike.fireSource && this.current?.strike === payment.strike)
            this.afterFire(
              play,
              hits.some(({ loss }) => loss.shieldLoss > 0),
            );
          else play();
        }
        if (reason === "查阅或应答" && this.current?.strike === payment.strike) this.release();
        continue;
      }
      if (payment.loss === null) {
        recordAttack(card, "识破作废");
        continue;
      }
      if (hits.length === 0 || reason !== "接续操作") {
        if (this.current?.strike === payment.strike) this.show(null);
        if (hits.length) recordAttack(card, reason);
        continue;
      }
      recordAttack(card, reason);
      const sweep = payment.strike.fireSource && this.deferSweep();
      const launch = sweep ? null : this.deferLaunch(payment.strike, true);
      const start = () => {
        const land = () => {
          this.impact(payment);
          if (prefersReducedMotion()) return;
          if (sweep) {
            sweep();
            if (play)
              this.afterFire(
                play,
                hits.some(({ loss }) => loss.shieldLoss > 0),
              );
          } else if (play) play();
        };
        if (!launch || prefersReducedMotion()) return land();
        if (this.current?.strike !== payment.strike) launch();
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
    for (const [cue, reward] of this.rewards) {
      if (reward.turn >= turn) continue;
      clearTimeout(reward.timer);
      this.rewards.delete(cue);
    }
    this.continued = this.continued.filter(({ strike }) => strike.turn >= turn);
    if (this.current && this.current.strike.turn < turn) {
      if (this.current.stage === "flight") recordAttack(this.current.strike.cardId!, "跨回合选牌");
      this.release();
    }
  }

  stop(reason: StopReason) {
    // 切减动撤下当前和排队的器物。还在等命中的分银立即响，已响命中的保留原间隔。
    for (const [cue, reward] of this.rewards) {
      if (reason === "减动" && !cue.pending) continue;
      clearTimeout(reward.timer);
      this.rewards.delete(cue);
      if (reason === "减动") reward.coin();
    }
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
