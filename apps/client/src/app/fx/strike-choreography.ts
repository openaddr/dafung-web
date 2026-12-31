import { prefersReducedMotion } from "@app/hooks/use-media-query";
import {
  cityAidSound,
  finalStrikeFrame,
  type CityStrike,
  type StrikeFrame,
  type StrikeResult,
} from "./city-strike";
import { useFxStore } from "./fxStore";
import type { FxSink, PresentationEvent } from "./presentation";
import type { PublicCardsCue } from "./public-cards";
import { CITY_STRIKE, FX, type PlaybackSignal, siegeWeapon } from "./timings";

/** 只在原有的等待点交还控制。同步揭晓的城况和相邻收款仍在同一拍，
 *  每次等待结束都由 present 确认这一击仍有效，才继续下一步。 */
export type StrikeBeats = Generator<void | Promise<unknown>, void>;

export function strikeTarget(
  strike: CityStrike,
  sink: FxSink,
  signal: PlaybackSignal,
  duration = CITY_STRIKE.line(strike.nearby, strike.cardId),
) {
  return sink.showStrike({ strike, loss: null, stage: "target" }, duration, signal);
}

/** 技能亮牌后直指目标。锦囊的原牌指向随出牌事件，响应与恢复随牌叠。 */
export function* strikeCardBeats(
  ev: PublicCardsCue,
  strike: CityStrike,
  sink: FxSink,
  signal: PlaybackSignal,
  holdVerdict: () => void,
): StrikeBeats {
  if (
    ev.enter !== "response" &&
    (ev.table.stage === "played" || ev.table.stage === "restored") &&
    (siegeWeapon(strike.cardId) || strike.cardId === "火烧连营")
  ) {
    const waiting = useFxStore.getState().attacks.beforeNext(signal);
    if (waiting) yield waiting;
  }
  if (ev.enter === "root") {
    useFxStore.getState().dismissPublicCards();
    yield sink.showStrike(
      { strike, loss: null, stage: "source" },
      CITY_STRIKE.source(strike.nearby, strike.cardId),
      signal,
    );
    useFxStore.getState().showPublicCards(ev);
    yield sink.showStrike(
      { strike, loss: null, stage: "card" },
      CITY_STRIKE.card(strike.nearby, strike.cardId),
      signal,
    );
    if (ev.table.kind === "skill")
      yield strikeTarget(strike, sink, signal, CITY_STRIKE.line(strike.nearby));
    return;
  }
  useFxStore.getState().showPublicCards(ev);
  if (
    !prefersReducedMotion() &&
    ev.retire &&
    ev.table.kind === "jinnang" &&
    ev.table.responses.length > 0
  )
    holdVerdict();
  if (ev.enter === "response") {
    yield strikeTarget(strike, sink, signal, CITY_STRIKE.responseMs);
  } else if (
    ev.table.stage === "restored" ||
    (ev.table.stage === "played" && siegeWeapon(strike.cardId))
  ) {
    if (
      strike.cardId === "火烧连营" &&
      ev.verdict?.kind === "jinnangRestored" &&
      !ev.reading?.signal.aborted
    )
      sink.playSound(ev.verdict.kind);
    // 恢复或放行后才有落石、冲车。实线走完，受击声与实扣同拍。
    yield strikeTarget(strike, sink, signal);
  }
}

/** 同一段退盾或扣防由实际受击城共用。取整余量留给末城，追帧也不增加整组时长。 */
function splitBeat<T>(cities: T[], ms: number) {
  const step = cities.length ? Math.round(ms / cities.length) : 0;
  return new Map(cities.map((city, i) => [city, i === cities.length - 1 ? ms - step * i : step]));
}

/** 连营逐城退盾、扣防并交接。轮末燃烧仍同时见底。最后只按席归账一次。 */
export function* strikeResultBeats(
  ev: StrikeResult,
  {
    sink,
    strikeSignal,
    strikeCurrent,
    ahead,
  }: {
    sink: FxSink;
    strikeSignal: PlaybackSignal;
    strikeCurrent: () => boolean;
    ahead: (matches: (event: PresentationEvent) => boolean) => boolean;
  },
): StrikeBeats {
  const { strike, loss } = ev;
  const final = finalStrikeFrame(ev);
  if (loss === null || final.stage === "target") {
    yield sink.showStrike(final, 0, strikeSignal);
    return;
  }
  // 升级、修复、布防、盾到期和净化各有独立回执，下一笔城况到来时依次揭晓。
  if (final.stage === loss.origin) {
    const nextHit = ahead((event) => event.kind === "strikeResult");
    const nextAction =
      strike.cardId !== null &&
      ahead(
        (event) =>
          event.kind === "diceRolled" || (event.kind === "publicCards" && event.enter === "root"),
      );
    const duration =
      strike.cardId === null ? CITY_STRIKE.barMs : CITY_STRIKE.improve(strike.cardId);
    const sound = cityAidSound(ev);
    const hold = sink.showStrike(final, nextHit || nextAction ? duration : 0, strikeSignal);
    if (sound) sink.playSound(sound);
    if (hold !== undefined) yield hold;
    return;
  }
  const { group } = ev;
  const cities = (group ? group.cities : [{ strike, loss }]).map((city) => ({
    ...city,
    play: sink.deferHit(city.loss),
  }));
  const shield = cities.some(({ loss }) => loss.shieldLoss > 0);
  const defense = cities.some(({ loss }) => loss.defenseLoss > 0);
  const fire = loss.origin === "fireWall" && (shield || defense);
  const hit = cities.find(
    ({ loss }) => loss.sound === "shieldHit" || (loss.impact === "hit" && loss.sound !== null),
  )?.play;
  // 器械贴首次实扣。火头先展开，退盾结束时响格挡或石击，无盾的石击贴首段末。
  if (fire) sink.playSound("fireSweep");
  else hit?.();
  // 同拍已响恢复回音或回都补给时，碎石随降级或都城见底揭晓。退盾已隔开两声。
  const card = useFxStore.getState().publicCards;
  const restored =
    card?.table.stage === "restored" &&
    (card.strike === strike ||
      (strike.fireSource !== undefined && card.strike?.tileIndex === strike.fireSource.tileIndex));
  const supplied = loss.origin === "burning" && sink.supplyPlayedThisBeat(ev.turn);
  const breachAtResult = group !== undefined || (!shield && (restored || supplied));
  const breach = cities.some(({ loss }) => loss.impact !== null && loss.impact !== "hit");
  const shatter = !breachAtResult && loss.sound === "cityBreach" ? cities[0].play : undefined;
  const sweep = group && loss.origin === "fireWall";
  const shields = splitBeat(
    sweep ? cities.filter(({ loss }) => loss.shieldLoss > 0) : shield ? [cities[0]] : [],
    CITY_STRIKE.barMs,
  );
  // 空城计保住最后一点时也须按原次序揭晓零实扣。
  const defenses = splitBeat(
    sweep
      ? cities.filter(({ loss }) => loss.defenseLoss > 0 || loss.shieldLoss === 0)
      : defense
        ? [cities[0]]
        : [],
    defense && (breach || group) ? CITY_STRIKE.breachMs : 0,
  );
  for (const city of cities) {
    const { strike, loss, play } = city;
    const show = (stage: StrikeFrame["stage"], ms: number) =>
      sink.showStrike({ strike, loss, group, stage }, ms, strikeSignal);
    const retreat = shields.get(city);
    if (retreat !== undefined) {
      const hold = show("shield", retreat);
      if (city === cities[0] && fire && hit) sink.playFireHit(hit, true);
      yield hold;
    }
    const damage = defenses.get(city);
    if (damage !== undefined) {
      if (!fire || shield) shatter?.();
      const hold = show("defense", damage);
      if (city === cities[0] && fire && retreat === undefined) {
        const impact = shatter ?? hit;
        if (impact) sink.playFireHit(impact, shield);
      }
      if (hold !== undefined) yield hold;
      else if (!strikeCurrent()) return;
    }
    const breachHere = breachAtResult && loss.sound === "cityBreach" ? play : undefined;
    breachHere?.();
    if (loss.impact === "demolished") {
      yield show("lowered", CITY_STRIKE.levelMs);
      yield show("rebuilt", CITY_STRIKE.levelMs);
    }
    if (loss.takeover !== null) {
      yield show("vacated", CITY_STRIKE.vacateMs);
      const { ownerColorIndex, level } = loss.takeover;
      play?.();
      sink.announceTileChange({
        kind: "propertyChanged",
        tileIndex: strike.tileIndex,
        level,
        ownerColorIndex,
        levelChanged: false,
        ownerChanged: true,
      });
      yield show("taken", CITY_STRIKE.takeoverMs);
    }
    if (loss.impact === "capitalBreached") {
      // 碎石占一拍再揭晓实扣，零两也留这一拍。只有实际扣款才响付款声。
      const focusMs = breachHere ? CITY_STRIKE.breachMs : 0;
      const retainedMs = CITY_STRIKE.retainedMs - focusMs;
      if (focusMs > 0) {
        yield show("capitalBreach", focusMs);
      }
      if (loss.capitalLoss !== null) sink.playSound("pay");
      yield show("retained", retainedMs);
    }
  }
  if (!strikeCurrent() || final.stage !== "paid") return;
  const payment = group ?? loss;
  const coin = payment.rewards.length > 0 ? sink.deferStrikeCoin(payment) : undefined;
  if (!group) {
    // 同一座城各席同拍起飞。抵达事件可能分开派发，收齐后再一起揭晓和发声。
    yield Promise.all(
      payment.rewards.map(({ playerId, amount }) =>
        sink.cashFly(
          {
            playerId,
            from: {
              tileIndex: strike.tileIndex,
              ...(loss.impact === "hit" && { afterHit: true as const }),
            },
            amount,
          },
          strikeSignal,
        ),
      ),
    );
  }
  // 轮末同席紧接着收守城收益。先留一拍读到燃烧实收，避免两笔在同次渲染中相抵。
  const sameSeatIncome =
    loss.origin === "burning" &&
    ahead(
      (next) =>
        next.kind === "cityIncome" &&
        next.turn === ev.turn &&
        next.complete &&
        next.rewards.some(({ seat }) => payment.rewards.some((reward) => reward.seat === seat)),
    );
  const hold = sink.showStrike(final, sameSeatIncome ? FX.cashGlowMs : 0, strikeSignal);
  if (coin && strikeCurrent()) coin();
  if (hold !== undefined) yield hold;
}
