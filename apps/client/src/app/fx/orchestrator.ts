// present 按顺序将表现事件交给 FxSink 播放。
// 掷骰、行军和落地读数在右栏依次更新。地图保留棋子移动、指示线和图形标记。
// 单机与联机的表现都由 event-extract.ts 从权威事件批提取(ADR-0020)。
import type { BoardAnchor } from "@app/components/board/board-viewport";
import { prefersReducedMotion } from "@app/hooks/use-media-query";
import { cityAidSound, finalStrikeFrame } from "./city-strike";
import { finishDuelSigns } from "./DuelSignsOverlay";
import { settlementSignal } from "./settlement-reading";
import { useFxStore } from "./fxStore";
import { directLevy } from "./public-cards";
import { abandonMarch } from "./useMarch";
import {
  cardImpactMs,
  CITY_STRIKE,
  FX,
  getCatchupScale,
  holdReadout,
  playbackSignal,
  type PlaybackSignal,
  siegeWeapon,
  PUBLIC_CARDS,
} from "./timings";
import type {
  CapitalSupply,
  CashArrivalCue,
  FxSink,
  PresentationEvent,
  TreasureExplorationEvent,
} from "./presentation";

// ─────────────────────── 终局封场(D2 全层化)───────────────────────
// D2 的生命周期规则(对局结束 = 表现层使命终结)从骰子 overlay 升格到整个表现层:
// 胜利屏挂载即 finishPresentation(),present 在事件边界发现已封场即收队,剩余表现
// 事件整体不播(在途的那个事件自然播完,不产生半截特效状态)。背景 bug:玩家出局后
// 剩余整局被房间编排 0ms 同步跑完、事件批经合并拍毫秒级下行,客户端实速串行的演出
// 队列积压数分钟,骰子(z-45)一张接一张压在胜利屏(z-40)上摇到排空——D2 原先只
// 清在场一张,管不住队里后续的。收队时把批内未开播 tokenMoved 的行军接管一并收回
// (abandonMarch):anchorMarches 在 play() 拍就已预塞 marching,不收回则棋子被
// TokenLayer 冻结在起点挂行军金边直到整页 reload;同 id 恰有在途动画时,会话令牌
// 即删(#609 per-id 会话),在途循环下个段边界自终止。
// 收队 return 而非 throw:SnapshotEffects 的 catch 是给真异常留的,封场收队是生命
// 周期规则,响 error 日志反而掩真错。
let sealed = false;

/** 终局封场:胜利屏挂载时调用(VictoryScreen);封场后一切 present 立即收队。 */
export function finishPresentation(): void {
  sealed = true;
  dismissInFlightPresentation();
}

/** 收回旧演出。吸附时可保留已结算的城况，离开对局时一并清空。 */
export function dismissInFlightPresentation(snap?: {
  keepStrike: boolean;
  keepVerdict: boolean;
}): void {
  useFxStore.getState().bankruptcyExit?.finish();
  useFxStore.getState().alignCapitals();
  useFxStore.setState({
    progress: null,
    pendingSeatChanges: [],
    incomingReactionSeq: null,
    marchReadout: null,
    marchArrival: null,
    pulses: [],
    ownFlashes: [],
    burningPulses: new Map(),
    seatSkills: new Map(),
    inkBlots: [],
    coinBursts: [],
    coinRains: [],
    seals: [],
  });
  useFxStore.getState().alignStrikes(snap ?? "clear");
  if (!snap?.keepVerdict) useFxStore.getState().dismissPublicCards();
  finishDuelSigns();
  useFxStore.getState().dismissTreasureExploration();
}

// ─────────────────────── 播放器 ───────────────────────
type CashFlights = Map<string, { amount: number; from: BoardAnchor; cues: Set<CashArrivalCue> }>;

/** 只有下一张公开牌要等探宝让位。沿用探宝自身的退场和提前收束，连探中途不抢牌。 */
function waitForExploration(signal: PlaybackSignal) {
  const reading = ({
    treasureExploration,
    pendingExplorations,
  }: ReturnType<typeof useFxStore.getState>) =>
    treasureExploration !== null &&
    (!treasureExploration.aligned || !!pendingExplorations[0]?.reveal);
  if (signal.aborted || prefersReducedMotion() || !reading(useFxStore.getState())) return;
  return new Promise<void>((resolve) => {
    const finish = () => {
      stop();
      signal.removeEventListener("abort", finish);
      resolve();
    };
    const stop = useFxStore.subscribe(reading, finish);
    signal.addEventListener("abort", finish);
  });
}

/** 同批可能跨回合。选牌时收回仍在播放的旧段，从本回合第一项继续。 */
export interface BoardPlayback {
  start: number;
  stop: AbortController;
}

/** 播放一组表现事件:串行 await,顺序 = 数组顺序。所有外设经 FxSink 驱动
 *  (生产 = createEngineSink 单例组装;测试 = createMemorySink 录制)。
 *  金钱飞行归账(#764)在此合帧:进账(cashDelta/supplyRain 且 amount>0)先记入
 *  待飞账本,紧邻的连续进账并一枚,遇第一个非进账事件(同步印章也算)或批尾才
 *  cashFly 冲账——同席位合并成「一枚总差额」防粒子雨,来源锚点取最后一笔现场;
 *  被任何演出隔开(骰子/行军/签面等占时长的,或印章等同步件)即分帧各飞。出账
 *  (amount<0)不飞(反向可后置,#764 票面只硬性要求进账方向)。 */
export async function present(
  events: PresentationEvent[],
  sink: FxSink,
  {
    isCurrent = () => true,
    queuedCapitals = false,
    onEvent,
    boardPlayback,
    priorStrike,
    supplyBeforeDuel,
    alignedMarchTurns,
    alignedSupplies,
    alignedExplorations,
    strikeSignal: queueSignal = new AbortController().signal,
    queuedAfter,
    publicCardsTiming = { readUntil: 0 },
    forVictory = false,
  }: {
    isCurrent?: () => boolean;
    queuedCapitals?: boolean;
    /** 串行队列用来辨别合批内是否已走到末回合。 */
    onEvent?: (index: number) => void;
    boardPlayback?: BoardPlayback;
    /** 上一批已命中的攻城，只有本段行军可以与它并行。 */
    priorStrike?: Promise<void>;
    /** 开窗与判胜分批时，决胜回合的补给也必须等铜钱抵达。 */
    supplyBeforeDuel?: number;
    alignedMarchTurns?: ReadonlyMap<number, "read" | "trade">;
    alignedSupplies?: WeakSet<CapitalSupply>;
    alignedExplorations?: WeakSet<TreasureExplorationEvent>;
    strikeSignal?: AbortSignal;
    /** 后续批可能已确认拦检结果，或已有直接对齐的城况。 */
    queuedAfter?: (matches: (event: PresentationEvent) => boolean) => boolean;
    /** 同一队列跨批留出上一张牌的落定时间。 */
    publicCardsTiming?: { readUntil: number; levyArrival?: Promise<void> };
    forVictory?: boolean;
  } = {},
): Promise<void> {
  const canPlay = () => isCurrent() && (forVictory || !sealed);
  const flyPend: CashFlights = new Map();
  const waitForCardBeat = (stop: PlaybackSignal = queueSignal) => {
    // 下一次主行动才交接，留给同组渔利与汇总款并发。跨批共用这次抵达或撤回。
    const { levyArrival } = publicCardsTiming;
    if (levyArrival) {
      delete publicCardsTiming.levyArrival;
      return levyArrival;
    }
    const reading = useFxStore.getState().publicCards?.reading;
    const signal = reading ? playbackSignal(stop, reading.signal) : stop;
    return holdReadout(publicCardsTiming.readUntil - performance.now(), signal);
  };
  // 同批后面还有拼点时，暂存可能被遮住的短演出，等最后一轮拼点结束再按序补发。
  const deferred: (() => void | Promise<void>)[] = [];
  const flushDeferred = async () => {
    for (const fn of deferred) {
      if (!canPlay()) break;
      const playback = fn();
      if (playback !== undefined) await playback;
    }
    deferred.length = 0;
  };
  let lastDuelIndex = events.length - 1;
  while (lastDuelIndex >= 0 && events[lastDuelIndex].kind !== "duelSigns") lastDuelIndex--;
  // 城况对齐可能提前显示掷骰后的牌或回都恢复，分别用其事件身份核对先后。
  const ahead = (i: number, matches: (event: PresentationEvent) => boolean) =>
    events.some((next, index) => index > i && matches(next)) || queuedAfter?.(matches) === true;
  const opensWindow = (event: PresentationEvent) => event.kind === "reactionOpened";
  const cardsAhead = (i: number) => {
    if (!queueSignal.aborted) return false;
    const { publicCards } = useFxStore.getState();
    return (
      publicCards !== null &&
      ahead(i, (next) => next.kind === "publicCards" && next.table === publicCards.table)
    );
  };
  const flushFlies = (defer: boolean) => {
    if (flyPend.size === 0) return;
    for (const [playerId, { cues, ...geometry }] of flyPend) {
      const fly = () =>
        sink.cashFly({
          playerId,
          ...geometry,
          ...(cues.size > 0 ? { arrivalCues: [...cues] } : {}),
        });
      if (defer) deferred.push(fly);
      else fly();
    }
    flyPend.clear();
  };
  for (const [i, ev] of events.entries()) {
    if (!isCurrent()) return; // 作废边界已收回旧会话。
    onEvent?.(i);
    if (sealed && !forVictory) {
      for (const rest of events.slice(i)) {
        if (rest.kind === "tokenMoved") abandonMarch(rest.playerId);
      }
      return; // 终局封场收队:待飞账本/补发账本一并弃(对局已结束,无演出可言)
    }
    // 末轮签面开幕时冲账的飞行也要等到收场。
    const deferSync =
      i <= lastDuelIndex && (!boardPlayback || lastDuelIndex >= boardPlayback.start);
    if (ev.kind !== "cashDelta" && ev.kind !== "supplyRain") flushFlies(deferSync);
    // 建都按席揭晓，补给、交易和轮末收入按实际抵达归账。按席交付的密探结果也保留。
    const visual =
      ev.kind !== "capitalFounded" &&
      ev.kind !== "supplyRain" &&
      ev.kind !== "cashDelta" &&
      ev.kind !== "cityIncome" &&
      ev.kind !== "peekRevealed";
    if (visual && boardPlayback && i < boardPlayback.start) continue;
    const stop = visual ? boardPlayback?.stop.signal : undefined;
    const { strike } = ev;
    const local = settlementSignal(ev);
    if (local?.aborted) continue;
    const actionSignal = local ? playbackSignal(queueSignal, local) : queueSignal;
    const strikeSignal = stop ? playbackSignal(actionSignal, stop) : actionSignal;
    // 城况吸附后只静显技能，不补响。减少动态效果仍由归账出口同拍交接。
    if (
      strikeSignal.aborted &&
      ev.kind === "cashDelta" &&
      ev.sound &&
      ev.sound !== "pay" &&
      ev.sound.skill
    ) {
      useFxStore.getState().showSeatSkill(ev.sound.skill);
      continue;
    }
    const strikeCurrent = () => canPlay() && !strikeSignal.aborted;
    if (strike && strikeSignal.aborted) continue;
    if (
      (ev.kind === "cityIncome" && ev.complete) ||
      (ev.kind === "strikeResult" && ev.loss?.origin === "burning")
    ) {
      const supply = sink.waitForSupply(ev.turn, strikeSignal);
      if (supply) await supply;
      if (!strikeCurrent()) continue;
    }
    // 读牌停顿归上一张。到真正亮牌、起步或命中的这一拍，才让题头和播报接手。
    if (ev.kind === "publicCards" && forVictory && ev.table.stage !== "stopped") continue;
    if (ev.kind === "duelSigns" && ev.contest === null && !forVictory) continue;
    if (
      ev.kind === "publicCards" ||
      (ev.kind === "treasureExploration" &&
        !alignedExplorations?.has(ev) &&
        useFxStore.getState().publicCards?.verdict) ||
      ev.kind === "duelSigns" ||
      (ev.kind === "diceRolled" && !(ev.march && alignedMarchTurns?.has(ev.march.turn)))
    ) {
      const cardBeat = waitForCardBeat(strikeSignal);
      if (cardBeat !== undefined) await cardBeat;
      if (ev.kind === "publicCards") {
        const exploration = waitForExploration(strikeSignal);
        if (exploration) await exploration;
      }
      if (!canPlay()) break;
      if (stop?.aborted) continue;
    }
    if (ev.progress) {
      // 入队会先定位首个公开行动。席位读数等播放器真的走到这一拍才揭晓。
      const { progress, pendingSeatChanges } = useFxStore.getState();
      const { seq } = ev.progress;
      const reveal = pendingSeatChanges.length > 0 && pendingSeatChanges[0].seq <= seq;
      if (!progress || seq > progress.seq || (seq === progress.seq && reveal))
        useFxStore.setState({
          progress: ev.progress,
          ...(reveal && { pendingSeatChanges: pendingSeatChanges.filter((row) => row.seq > seq) }),
        });
    }
    if (ev.kind === "diceRolled" && !cardsAhead(i)) useFxStore.getState().dismissPublicCards();
    // 本回合火烧的逐城读数随行军留到落位。下一次出牌或另一回合掷骰照常收回。
    const fireMarch =
      ev.kind === "diceRolled" &&
      ev.march &&
      useFxStore.getState().strike.frame?.strike.fireSource?.turn === ev.march.turn;
    if (
      (strike && ev.kind === "propertyChanged") ||
      (!strike &&
        ((ev.kind === "diceRolled" && !priorStrike && !fireMarch) ||
          ev.kind === "treasureExploration" ||
          (ev.kind === "publicCards" && ev.enter === "root")))
    ) {
      // 本次守城归账随上一行动退场，后续银两回到同一余额也不能复领该回执。
      if (!strikeSignal.aborted) useFxStore.getState().retireStrike();
      else {
        const { frame } = useFxStore.getState().strike;
        if (frame && !ahead(i, (next) => next.strike === frame.strike))
          useFxStore.setState(({ strike }) => ({ strike: { ...strike, frame: null } }));
      }
    }
    switch (ev.kind) {
      case "roundOpened": {
        const { strike } = useFxStore.getState();
        if (strike.frame?.stage === "upgrade")
          useFxStore.setState({ strike: { ...strike, frame: null } });
        break;
      }
      case "cityIncome":
        if (ev.complete && strikeCurrent()) {
          sink.settleIncome(ev);
          sink.playCoin(ev);
        }
        break;
      case "strikeResult": {
        const { strike, loss } = ev;
        const final = finalStrikeFrame(ev);
        if (loss === null || final.stage === "target") {
          await sink.showStrike(final, 0, strikeSignal);
          break;
        }
        // 升级、修复、布防、盾到期和净化各有独立回执，下一笔城况到来时依次揭晓。
        if (final.stage === loss.origin) {
          const nextHit = ahead(i, (event) => event.kind === "strikeResult");
          const nextAction =
            strike.cardId !== null &&
            ahead(
              i,
              (event) =>
                event.kind === "diceRolled" ||
                (event.kind === "publicCards" && event.enter === "root"),
            );
          const duration =
            strike.cardId === null ? CITY_STRIKE.barMs : CITY_STRIKE.improve(strike.cardId);
          const sound = cityAidSound(ev);
          const hold = sink.showStrike(final, nextHit || nextAction ? duration : 0, strikeSignal);
          if (sound) sink.playSound(sound);
          if (hold !== undefined) await hold;
          break;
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
          ({ loss }) =>
            loss.sound === "shieldHit" || (loss.impact === "hit" && loss.sound !== null),
        )?.play;
        // 器械贴首次实扣。火头先展开，退盾结束时响格挡或石击，无盾的石击贴首段末。
        if (fire) sink.playSound("fireSweep");
        else hit?.();
        if (shield) {
          const hold = sink.showStrike(
            { strike, loss, group, stage: "shield" },
            CITY_STRIKE.barMs,
            strikeSignal,
          );
          if (fire && hit) sink.playFireHit(hit, true);
          await hold;
          if (!strikeCurrent()) break;
        }
        // 同拍已响恢复回音或回都补给时，碎石随降级或都城见底揭晓。退盾已隔开两声。
        const card = useFxStore.getState().publicCards;
        const restored =
          card?.table.stage === "restored" &&
          (card.strike === strike ||
            (strike.fireSource !== undefined &&
              card.strike?.tileIndex === strike.fireSource.tileIndex));
        const supplied = loss.origin === "burning" && sink.supplyPlayedThisBeat(ev.turn);
        const breachAtResult = group !== undefined || (!shield && (restored || supplied));
        if (defense) {
          const breach = cities.some(({ loss }) => loss.impact !== null && loss.impact !== "hit");
          const shatter =
            !breachAtResult && loss.sound === "cityBreach" ? cities[0].play : undefined;
          if (!fire || shield) shatter?.();
          const hold = sink.showStrike(
            { strike, loss, group, stage: "defense" },
            breach || group ? CITY_STRIKE.breachMs : 0,
            strikeSignal,
          );
          if (fire && !shield) {
            const impact = shatter ?? hit;
            if (impact) sink.playFireHit(impact, false);
          }
          if (hold !== undefined) await hold;
          if (!strikeCurrent()) break;
        }
        for (const { strike, loss, play } of cities) {
          const breachHere = breachAtResult && loss.sound === "cityBreach" ? play : undefined;
          breachHere?.();
          if (loss.impact === "demolished") {
            await sink.showStrike(
              { strike, loss, group, stage: "lowered" },
              CITY_STRIKE.levelMs,
              strikeSignal,
            );
            if (!strikeCurrent()) break;
            await sink.showStrike(
              { strike, loss, group, stage: "rebuilt" },
              CITY_STRIKE.levelMs,
              strikeSignal,
            );
            if (!strikeCurrent()) break;
          }
          if (loss.takeover !== null) {
            await sink.showStrike(
              { strike, loss, group, stage: "vacated" },
              CITY_STRIKE.vacateMs,
              strikeSignal,
            );
            if (!strikeCurrent()) break;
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
            await sink.showStrike(
              { strike, loss, group, stage: "taken" },
              CITY_STRIKE.takeoverMs,
              strikeSignal,
            );
            if (!strikeCurrent()) break;
          }
          if (loss.impact === "capitalBreached") {
            // 碎石占一拍再揭晓实扣，零两也留这一拍。只有实际扣款才响付款声。
            const focusMs = breachHere ? CITY_STRIKE.breachMs : 0;
            const retainedMs = CITY_STRIKE.retainedMs - focusMs;
            if (focusMs > 0) {
              await sink.showStrike(
                { strike, loss, group, stage: "capitalBreach" },
                focusMs,
                strikeSignal,
              );
              if (!strikeCurrent()) break;
            }
            if (loss.capitalLoss !== null) sink.playSound("pay");
            await sink.showStrike(
              { strike, loss, group, stage: "retained" },
              retainedMs,
              strikeSignal,
            );
            if (!strikeCurrent()) break;
          }
        }
        if (!strikeCurrent() || final.stage !== "paid") break;
        const payment = group ?? loss;
        const coin = payment.rewards.length > 0 ? sink.deferStrikeCoin(payment) : undefined;
        if (!group) {
          // 同一座城各席同拍起飞。抵达事件可能分开派发，收齐后再一起揭晓和发声。
          await Promise.all(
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
          if (!strikeCurrent()) break;
        }
        // 轮末同席紧接着收守城收益。先留一拍读到燃烧实收，避免两笔在同次渲染中相抵。
        const sameSeatIncome =
          loss.origin === "burning" &&
          ahead(
            i,
            (next) =>
              next.kind === "cityIncome" &&
              next.turn === ev.turn &&
              next.complete &&
              next.rewards.some(({ seat }) =>
                payment.rewards.some((reward) => reward.seat === seat),
              ),
          );
        const hold = sink.showStrike(final, sameSeatIncome ? FX.cashGlowMs : 0, strikeSignal);
        if (coin && strikeCurrent()) coin();
        if (hold !== undefined) await hold;
        break;
      }
      case "diceRolled": {
        if (ev.march && alignedMarchTurns?.has(ev.march.turn)) break;
        if (ev.march !== undefined) sink.setMarchReadout(ev.march);
        sink.playSound("diceLand");
        break;
      }
      case "tokenMoved": {
        // 不变量①哑渲染:逐帧坐标提取拍已烤进事件,present 只透传(零引擎读取)。
        let readout = ev.march;
        if (readout && alignedMarchTurns?.has(readout.turn)) break;
        if (readout !== undefined) sink.setMarchReadout(readout);
        await sink.marchToken(ev.playerId, ev.keyframes, {
          start(timeline) {
            if (readout === undefined || !canPlay()) return;
            readout = { ...readout, timeline };
            sink.setMarchReadout(readout);
          },
          arrive() {
            if (readout === undefined || !canPlay()) return;
            readout = { ...readout, walked: readout.walked + 1 };
            sink.setMarchReadout(readout);
          },
        });
        break;
      }
      case "marchReadout": {
        const { readout } = ev;
        const aligned = alignedMarchTurns?.get(readout.turn);
        // 走到这一格时若已放行或拦停，直接接续行或结算，避免再次显示「待拦检」。
        if (
          readout.stage === "inspection" &&
          ahead(
            i,
            (next) =>
              next.kind === "marchReadout" &&
              next.readout.turn === readout.turn &&
              next.readout.seat === readout.seat,
          )
        )
          break;
        const stopped = readout.stage === "arrived" && readout.interceptedBy;
        // 同批交涉只提前交还棋子。实际拦停仍经这次落点交枪，查阅和重连保持静显。
        if (!aligned || (aligned === "trade" && stopped)) {
          sink.setMarchReadout(readout);
          if (stopped) sink.playSound("ambushClash");
        }
        // 末次拦停与判胜合批时，先让落点、牌面和指示线一起可读，再交给轮末结算。
        if (forVictory && stopped) {
          const beat = waitForCardBeat();
          if (beat) await beat;
        }
        break;
      }
      case "publicCards": {
        if (
          !canPlay() ||
          local?.aborted ||
          ((strike || directLevy(ev.table)) && strikeSignal.aborted) ||
          cardsAhead(i)
        )
          break;
        // 整张作废没有实扣或到账接棒，给判词一段完整停留。新窗会撤销原计的停顿。
        const readMs = ev.table.stage === "voided" ? PUBLIC_CARDS.holdMs : PUBLIC_CARDS.readMs;
        if (
          strike &&
          ev.enter !== "response" &&
          (ev.table.stage === "played" || ev.table.stage === "restored") &&
          (siegeWeapon(strike.cardId) || strike.cardId === "火烧连营")
        ) {
          const waiting = useFxStore.getState().attacks.beforeNext(strikeSignal);
          if (waiting) await waiting;
          if (!strikeCurrent() || cardsAhead(i)) break;
        }
        if (strike && ev.enter === "root") {
          useFxStore.getState().dismissPublicCards();
          await sink.showStrike(
            { strike, loss: null, stage: "source" },
            CITY_STRIKE.source(strike.nearby, strike.cardId),
            strikeSignal,
          );
          if (!strikeCurrent()) break;
          useFxStore.getState().showPublicCards(ev);
          await sink.showStrike(
            { strike, loss: null, stage: "card" },
            CITY_STRIKE.card(strike.nearby, strike.cardId),
            strikeSignal,
          );
          if (ev.table.kind === "skill" && strikeCurrent()) {
            await sink.showStrike(
              { strike, loss: null, stage: "target" },
              CITY_STRIKE.line(strike.nearby),
              strikeSignal,
            );
          }
          break;
        }
        if (strike) {
          useFxStore.getState().showPublicCards(ev);
          if (
            !prefersReducedMotion() &&
            ev.retire &&
            ev.table.kind === "jinnang" &&
            ev.table.responses.length > 0
          )
            publicCardsTiming.readUntil = performance.now() + readMs;
          if (ev.enter === "response") {
            await sink.showStrike(
              { strike, loss: null, stage: "target" },
              CITY_STRIKE.responseMs,
              strikeSignal,
            );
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
            await sink.showStrike(
              { strike, loss: null, stage: "target" },
              CITY_STRIKE.line(strike.nearby, strike.cardId),
              strikeSignal,
            );
          }
          break;
        }
        useFxStore.getState().showPublicCards(ev);
        if (ev.reading?.signal.aborted) {
          publicCardsTiming.readUntil = 0;
          break;
        }
        if (prefersReducedMotion()) break;
        publicCardsTiming.readUntil = performance.now();
        if (ev.enter !== null) publicCardsTiming.readUntil += PUBLIC_CARDS.enterMs;
        if (ev.retire) publicCardsTiming.readUntil += readMs;
        break;
      }
      case "cashDelta":
      case "supplyRain": {
        const { playerId, from, amount, sound } = ev;
        const supply = ev.kind === "supplyRain";
        // 卖家交割及紧接的收支各自归账，抵达才接下一笔。查阅或操作时直接对齐。
        if (sound && sound !== "pay" && sound.sellerCash) {
          flushFlies(deferSync);
          if (!strikeSignal.aborted)
            await sink.cashFly({ playerId, from, amount, arrivalCues: [sound] }, strikeSignal);
          break;
        }
        if (sound && sound !== "pay" && sound.levy) {
          flushFlies(deferSync);
          const fly = () => {
            if (strikeSignal.aborted) return;
            const card = useFxStore.getState().publicCards;
            const arrival = sink.cashFly(
              { playerId, from, amount, arrivalCues: [sound] },
              strikeSignal,
            );
            if (arrival && card && directLevy(card.table)) publicCardsTiming.levyArrival = arrival;
          };
          if (deferSync) deferred.push(fly);
          else fly();
          break;
        }
        // 技能实收有自己的来源与触发时机，不能与前后的交易或另一项技能并账。
        const skill = sound && sound !== "pay" && sound.skill;
        if (skill) flushFlies(deferSync);
        if (supply) {
          if (sound && sound !== "pay" && sound.supply && alignedSupplies?.has(sound.supply)) break;
          // 都城补给单独交接，不与同批的交易或轮末收入合并。
          flushFlies(deferSync);
          // 补给归账后再接燃烧、轮末收入或直接判胜。查阅、追平沿用原来的取消通路。
          if (
            sound &&
            sound !== "pay" &&
            sound.supply &&
            !strikeSignal.aborted &&
            (forVictory ||
              sound.supply.turn === supplyBeforeDuel ||
              events
                .slice(i + 1)
                .some(
                  (event) =>
                    event.kind === "cityIncome" ||
                    (event.kind === "strikeResult" && event.loss?.origin === "burning"),
                ))
          ) {
            sink.spawnCoinRain(from);
            await sink.cashFly({ playerId, from, amount, arrivalCues: [sound] }, strikeSignal);
            break;
          }
        }
        const spawn = () => {
          if (supply) sink.spawnCoinRain(from);
          if (sound === "pay") sink.playSound(sound);
        };
        if (deferSync) deferred.push(spawn);
        else spawn();
        if (amount > 0) {
          const pend = flyPend.get(playerId);
          const cues = pend?.cues ?? new Set<CashArrivalCue>();
          if (sound !== undefined && sound !== "pay") cues.add(sound);
          // 合并枚沿用最后一笔进账的来源坐标，各结算的身份保留到实际抵达时再合并发声。
          flyPend.set(playerId, { from, amount: (pend?.amount ?? 0) + amount, cues });
        }
        if (supply || skill) flushFlies(deferSync);
        break;
      }
      case "capitalFounded": {
        const { capitals } = useFxStore.getState();
        if (queuedCapitals && capitals?.pending[0] !== ev) break;
        if (capitals?.draw) await capitals.draw.ready;
        if (!canPlay() || capitals?.stop.signal.aborted) break;
        if (capitals) {
          useFxStore.getState().resetCashBaseline();
          const current = useFxStore.getState().capitals!;
          useFxStore.setState({ capitals: { ...current, draw: null, raising: true } });
        }
        sink.stampSeal(ev.seal);
        sink.announceTileChange(ev.city);
        if (capitals) {
          await holdReadout(FX.capitalRaiseMs, capitals.stop.signal);
          if (!canPlay() || capitals.stop.signal.aborted) break;
          const current = useFxStore.getState().capitals!;
          const pending = current.pending.slice(1);
          useFxStore.setState({
            capitals: pending.length ? { ...current, pending, raising: false } : null,
          });
        }
        break;
      }
      case "sealStamped": {
        // 探宝的得印跟随该次判词。交易和窃取仍在原位落印。
        if (events.some((item) => item.kind === "treasureExploration" && item.gainSeal === ev))
          break;
        // 显式安排的结算印章在拼点收场后显示，静音的得印也随结算。
        if (ev.sound !== undefined && deferSync) deferred.push(() => sink.stampSeal(ev));
        else sink.stampSeal(ev);
        break;
      }
      case "skillReplaced":
      case "passiveSkill":
        useFxStore.getState().showSeatSkill(ev);
        break;
      case "landPulse":
        // 技能施展时，在提取阶段定格的位置显示金圈。
        sink.landPulse(ev.at);
        break;
      case "duelSigns": {
        // 签面收场后才推进后续账目并补发本批暂存的演出。
        // 决胜平局已开新窗时，上一轮加点由签下回执交代，新窗无需等待亮牌尾段。
        await sink.showDuelSigns(ev);
        if (canPlay() && i === lastDuelIndex) await flushDeferred();
        break;
      }
      case "treasureExploration": {
        if (alignedExplorations?.has(ev) || cardsAhead(i)) break;
        const reveal = () => {
          if (ev.gainSeal) sink.stampSeal(ev.gainSeal);
          sink.showTreasureExploration(ev);
        };
        // 连探只让出公开位，自动掷骰、行军与限时应答继续推进。
        const current = useFxStore.getState().treasureExploration;
        if (current && !current.aligned && !prefersReducedMotion()) {
          useFxStore.setState(({ pendingExplorations }) => ({
            pendingExplorations: pendingExplorations.map((row) =>
              row.event === ev ? { event: ev, reveal } : row,
            ),
          }));
        } else reveal();
        break;
      }
      case "bankruptCeremony":
        // 破产仪式(S7):三拍串行编排(倒旗→墨渍→撒币，锣声和撒币声贴拍),await 到收口。
        await sink.bankruptCeremony(ev);
        break;
      case "drawStatus":
        // 施加和跳过已经随本次公开进度交给席位条。
        break;
      case "handDraw": {
        // 判胜可能另批到达，末回合已经在播的攻城仍会走到草船借箭的入手回执。
        if (forVictory || useFxStore.getState().victoryPresentation !== null) break;
        if (!prefersReducedMotion()) sink.showHandDraw(ev);
        // 新窗可能已随本批或后续批到达，保留新窗的应答提示音。
        if (ev.self && !ahead(i, opensWindow)) sink.playSound("jinnangDraw");
        // 同批或已排队的下一拍会直接扣掉刚摸到的张数时，先让旁观席看完这次放大。
        if (ev.self || getCatchupScale() > 1) break;
        const [next] = useFxStore.getState().pendingSeatChanges;
        if (
          next?.seat === ev.seat &&
          next.hand?.change.kind === "spend" &&
          !ahead(i, (cue) => !!cue.progress && cue.progress.seq < next.seq)
        ) {
          const beat = holdReadout(FX.handDrawMs, strikeSignal);
          if (beat) await beat;
        }
        break;
      }
      case "sound":
        if (ev.pawn !== undefined && (forVictory || strikeSignal.aborted || ahead(i, opensWindow)))
          break;
        // 查过的终判可能仍排在前一张牌后面，到它时只交接静态牌面。
        if (
          (ev.pawn !== undefined ||
            ev.event === "jinnangCountered" ||
            ev.event === "jinnangRestored") &&
          useFxStore.getState().publicCards?.reading?.signal.aborted
        )
          break;
        sink.playSound(ev.event, ev.pawn);
        break;
      case "reactionOpened":
        // 降噪口或无需本席应答时也交还上一手，不靠开窗声触发清理。
        useFxStore.getState().cancelCardSounds();
        if (!queueSignal.aborted && !prefersReducedMotion() && !ahead(i, opensWindow))
          useFxStore.setState({ incomingReactionSeq: ev.seq });
        break;
      case "jinnangPlayed": {
        if (cardsAhead(i)) break;
        // 同批合并了后续亮牌时就地画线，避免推迟到下一环。只有当前帧仍在场才能补发。
        const owner = useFxStore.getState().publicCards;
        if (owner?.reading?.signal.aborted) break;
        const dispatchLines = () => {
          if (owner !== useFxStore.getState().publicCards || owner?.table.stage === "voided")
            return;
          for (const line of ev.lines) sink.spawnJinnangLine(line);
        };
        if (ev.counter) {
          if (prefersReducedMotion()) break;
          dispatchLines();
          // 终判会同步收线。至少留一拍给本环的识破指向，减少动态效果由读牌时钟直接跳过。
          publicCardsTiming.readUntil = Math.max(
            publicCardsTiming.readUntil,
            performance.now() + PUBLIC_CARDS.enterMs,
          );
        } else if (strike && ev.cardId === strike.cardId) {
          await sink.showStrike(
            { strike, loss: null, stage: "target" },
            CITY_STRIKE.line(strike.nearby, strike.cardId),
            strikeSignal,
          );
        } else if (owner?.aim?.lines === ev.lines) {
          // 无人应答的原牌从亮棋到落线后交接本组实效。活窗与临时拆牌线独立。
          if (owner.enter === "root" && directLevy(owner.table)) {
            const impact = holdReadout(cardImpactMs(owner.aim.nearby), strikeSignal);
            if (impact) await impact;
          }
          break;
        } else if (deferSync) {
          deferred.push(dispatchLines);
        } else {
          dispatchLines();
        }
        break;
      }
      case "peekRevealed":
        // 窥探弹层(#575):viewer-only 演出同步下发(fxStore 开关态,关闭即清),
        // 不占编排时长——游戏在弹层后照常推进;非 viewer 座位由弹层组件按
        // viewerSeat===本座自门(零渲染)。
        sink.revealPeek(ev);
        break;
      case "propertyChanged": {
        // 城池宣告(ADR-0015):经 sink 下发 nonce 驱动 Tile 重播宣告动画。
        // 同步下发(无编排时长)——与相邻事件的相对序由 store 写入序保证。
        const announce = () => {
          sink.announceTileChange(ev);
          if (ev.sound != null) sink.playSound(ev.sound);
        };
        if (ev.sound !== undefined && deferSync) deferred.push(announce);
        else announce();
        break;
      }
      case "cityBurned": {
        const showFlame = () => sink.showBurningPulse(ev.tileIndex, ev.actualDamage);
        if (deferSync) deferred.push(showFlame);
        else showFlame();
        break;
      }
    }
    // 先交还本段的落点，再让到达后的城况和收支接续上一笔归账。
    if (priorStrike && ev.kind === "marchReadout") {
      await priorStrike;
      priorStrike = undefined;
    }
  }
  if (canPlay()) flushFlies(false); // 批尾冲账:纯进账批的合并枚在此起飞
  return priorStrike;
}

/** 离局时清除封场、私有窥探和计时器。同进程进入下一局时可以重新播放。 */
export function resetFxOrchestration(): void {
  sealed = false;
  dismissInFlightPresentation();
  useFxStore.getState().resetFx();
}
