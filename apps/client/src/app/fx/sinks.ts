// FxSink 的两个实现(表现事件的"出口"):
//   ① createEngineSink —— 生产 adapter:把接口组装到既有单例(getAudio/diceApi/
//      useFxStore/useMarch)。演出锚点随事件定格（ADR-0029）,sink 零引擎读取——createEngineSink 无参数,签名即「播放期摸不到
//      引擎」的编译期证明。
//   ② createMemorySink —— 测试 adapter:只录制调用序列,供单测断言
//      present() 的播放顺序与内容,不碰 DOM/音频/store。
import type { BoardAnchor } from "@app/components/board/board-viewport";
import type { CardLine, CityIncome, StrikeFrame } from "./city-strike";
import { prefersReducedMotion } from "@app/hooks/use-media-query";
import { CashArrivalSound, CashWave } from "./cash-arrival";
import { getAudio, type DeferredSound, type SoundEvent } from "./audio";
import { duelSignsApi } from "./DuelSignsOverlay";
import { useFxStore } from "./fxStore";
import { refreshHandDraws } from "./hand-draw";
import { settlementSignal } from "./settlement-reading";
import {
  CEREMONY,
  FX,
  getCatchupScale,
  holdReadout,
  playbackSignal,
  type PlaybackSignal,
} from "./timings";
import { animateMove, beginMarch } from "./useMarch";
import type {
  BankruptcyExitEvent,
  CapitalSupply,
  CashArrivalCue,
  CashFlyEvent,
  DuelSide,
  FxSink,
  HandDrawEvent,
  MarchCues,
  MarchReadout,
  MarchSegmentFrames,
  PeekRevealed,
  PropertyChangedEvent,
  SealEvent,
  TreasureExplorationEvent,
  TurnOpeningEvent,
} from "./presentation";

interface CashFlight {
  readonly cues: Map<CashArrivalCue, DeferredSound>;
  withdraw?(): void;
  release?: () => void;
}

function finishFlight(flight: CashFlight): void {
  flight.cues.clear();
  flight.release?.();
}

function discardFlight(flight: CashFlight): void {
  flight.withdraw?.();
  finishFlight(flight);
}

interface EngineSink extends FxSink {
  discardCashFlights(): void;
  discardSupplies(supplies: readonly CapitalSupply[]): void;
  discardBankruptcy(event: BankruptcyExitEvent): void;
}

/** 追帧时省去纯装饰，实际归账、逐格行军和易主仍按原事件交接。 */
function showDecoration(): boolean {
  return getCatchupScale() === 1 && !prefersReducedMotion();
}

/** 生产 sink:单机/联机控制器共用(无引擎依赖,换图换引擎实例均无感)。 */
export function createEngineSink(): EngineSink {
  // 纸声只避让本队列已发出的落币或净化水声，归账合响仍仅由铜钱决定。
  let beforeDrawAt: number | undefined;
  const markBeforeDraw = () => {
    beforeDrawAt = performance.now();
  };
  const cashSound = new CashArrivalSound(markBeforeDraw);
  const arrived = new WeakSet<CashArrivalCue>();
  const dismissedExits = new WeakSet<BankruptcyExitEvent>();
  // 同一结算的不同铜钱可以共用 cue，等待和取消却只交还本枚。
  const flights = new WeakMap<() => void, CashFlight>();
  // 无轮末回执的普通补给独立飞行。到期燃烧、守城收益可能在飞钱期间才另批到达。
  const flyingSupplies = new Map<number, { cue: CashArrivalCue; arrival: Promise<void> }>();
  // 同一席紧接着收守城收益时，先留一拍显示上一笔金额。
  function holdBeforeIncome(cue: CashArrivalCue, signal: PlaybackSignal) {
    const { sellerCash, supply } = cue;
    if (!sellerCash && !arrived.has(cue)) return;
    const { strike, strikeAbort } = useFxStore.getState();
    const next = strike.pending.find((row) => row.kind !== "cityIncome" || row.complete);
    if (
      next?.kind === "cityIncome" &&
      next.rewards.some(
        ({ seat }) =>
          (supply?.turn === next.turn && supply.seat === seat) ||
          sellerCash?.some(
            (row) =>
              row.turn === next.turn &&
              (row.kind === "treasureTraded" ? row.sellerSeat : row.seat) === seat,
          ),
      )
    )
      // 查阅成交只收回该笔铜钱。下一笔收入仍按自己的信号等候，校准、减动可直接收束。
      return holdReadout(
        FX.cashGlowMs,
        sellerCash ? playbackSignal(strikeAbort.signal, settlementSignal(next)!) : signal,
      );
  }
  // 城损、印章等同步演出会把同拨进账拆成多次下发。按起飞分组，按抵达归账。
  let launching: CashWave | undefined;
  const marches = new WeakMap<object, CashWave>();
  function cashWave() {
    if (launching !== undefined) return launching;
    const wave = new CashWave();
    launching = wave;
    queueMicrotask(() => {
      if (launching !== wave) return; // 断线、吸附或交棒已经收回本拨。
      launching = undefined;
      if (wave.staticCoin) cashSound.settle(wave, wave.staticCoin);
    });
    return wave;
  }
  // 每笔都要在真实抵达时结清跨批身份和等候的演出，即使同拨已有其他铜钱发声。
  const claimArrival = (flight: CashFlight) => {
    const sounds: Partial<Record<CashArrivalCue["event"], DeferredSound>> = {};
    for (const [cue, play] of flight.cues) {
      if (arrived.has(cue)) continue;
      arrived.add(cue);
      if (cue.gainSeal) useFxStore.getState().stampSeal(cue.gainSeal);
      if (cue.skill) useFxStore.getState().showSeatSkill(cue.skill);
      if (cue.supply) {
        useFxStore.setState(({ pendingSupplies }) => ({
          pendingSupplies: pendingSupplies.filter((supply) => supply !== cue.supply),
        }));
      }
      const settled = cue.sellerCash;
      if (cue.levy) useFxStore.getState().showLevy(cue.levy);
      if (settled || cue.levy) {
        useFxStore.setState(({ strike }) => ({
          strike: {
            ...strike,
            pending: strike.pending.filter(
              (row) => row !== cue.levy && !settled?.some((payment) => payment === row),
            ),
          },
        }));
      }
      sounds[cue.event] = play;
    }
    finishFlight(flight);
    return sounds;
  };
  return {
    showTurnOpening(event) {
      useFxStore.getState().showTurnOpening(event);
    },
    showHandDraw(event) {
      useFxStore.getState().handDraws.show(event);
      refreshHandDraws();
    },
    playSound(event, pawn) {
      if (event === "fireSweep") {
        const sweep = useFxStore.getState().attacks.deferSweep();
        sweep();
        return;
      }
      const audio = getAudio();
      if (pawn !== undefined && !prefersReducedMotion())
        return useFxStore.getState().cuePawn(pawn, audio.defer(event));
      if ((event === "mend" || event === "reinforce") && !prefersReducedMotion())
        return useFxStore.getState().cueRestore(event, audio.defer(event));
      if (event === "ambushClash" && !prefersReducedMotion())
        return useFxStore.getState().cueAmbush(audio.defer(event));
      if (event === "purify") {
        if (audio.defer(event)()) markBeforeDraw();
        return;
      }
      if (event !== "jinnangDraw" || prefersReducedMotion()) return audio.play(event);
      const play = audio.defer(event);
      useFxStore.getState().cueHandDraw(
        () => {
          if (!prefersReducedMotion()) play();
        },
        cashSound.playedThisBeat,
        () => beforeDrawAt,
      );
    },
    playFireHit(play, shield) {
      useFxStore.getState().attacks.afterFire(play, shield);
    },
    deferHit(loss) {
      return useFxStore.getState().attacks.deferHit(loss);
    },
    playCoin(payment) {
      cashSound.settle(payment, getAudio().defer("coin"));
    },
    deferStrikeCoin(payment) {
      const coin = getAudio().defer("coin");
      return () => cashSound.settle(payment, coin);
    },
    marchBegin: beginMarch,
    marchToken: animateMove,
    setMarchReadout(readout) {
      useFxStore.getState().setMarchReadout(readout);
    },
    spawnCoinRain(at) {
      if (showDecoration()) useFxStore.getState().spawnCoinRain(at);
    },
    stampSeal({ kind: _kind, sound, ...seal }) {
      const audio = getAudio();
      if (sound === undefined) audio.play("stamp");
      let playLanding = sound == null ? undefined : audio.defer(sound);
      const onLanding =
        playLanding &&
        (() => {
          const play = playLanding;
          playLanding = undefined;
          play?.();
        });
      useFxStore.getState().stampSeal({ ...seal, onLanding });
    },
    landPulse(at) {
      if (showDecoration()) useFxStore.getState().spawnPulse(at);
    },
    showDuelSigns(ev) {
      // 多签演出经模块桥直调，组件在整幕收口后返回。
      return duelSignsApi.play(ev);
    },
    showTreasureExploration(ev) {
      useFxStore.getState().showTreasureExploration(ev);
    },
    discardBankruptcy(event) {
      dismissedExits.add(event);
      const exit = useFxStore.getState().bankruptcyExit;
      if (exit?.event === event) exit.finish();
    },
    bankruptCeremony(event) {
      if (document.hidden) return Promise.resolve();
      // 与出局席同拍短留原主印。应答、减动只略去倒旗和撒币，无须等印记撤下。
      useFxStore.getState().showReleasedCities(event);
      if (dismissedExits.has(event) || prefersReducedMotion()) return Promise.resolve();
      const { fallMs, blotAtMs, coinsAtMs, settleMs, coinCount } = CEREMONY;
      const audio = getAudio();
      const playCoins = audio.defer("coinsBox", settleMs - coinsAtMs);
      // 锣声贴倒旗起拍，撒币另占一拍。交棒前渐出，卡顿恢复后收完余声。
      audio.play("bankrupt", settleMs);
      return new Promise<void>((resolve) => {
        const { pawn } = event;
        const blot = setTimeout(() => useFxStore.getState().spawnInkBlot(pawn), blotAtMs);
        const coins = setTimeout(() => {
          playCoins();
          useFxStore.getState().spawnCoinBurst(pawn, coinCount);
        }, coinsAtMs);
        const settle = () => {
          clearTimeout(blot);
          clearTimeout(coins);
          clearTimeout(end);
          useFxStore.setState({ bankruptcyExit: null });
          resolve();
        };
        const end = setTimeout(settle, settleMs);
        // 正常交棒允许已撒出的铜钱自然落完。减动、快进或应答则立即收起。
        const finish = () => {
          useFxStore.setState({ inkBlots: [], coinBursts: [] });
          settle();
        };
        useFxStore.setState({ bankruptcyExit: { event, fallMs, settleMs, finish } });
      });
    },
    spawnJinnangLine(line) {
      useFxStore.getState().spawnJinnangLine(line);
    },
    revealPeek(ev) {
      useFxStore.getState().revealPeek(ev);
    },
    announceTileChange(ev: PropertyChangedEvent) {
      if (ev.levelChanged) useFxStore.getState().flashLevel(ev.tileIndex);
      if (ev.ownerChanged && showDecoration())
        useFxStore.getState().pushOwnFlash(ev.tileIndex, ev.ownerColorIndex);
    },
    showBurningPulse(tileIndex, actualDamage) {
      useFxStore.getState().showBurningPulse(tileIndex, actualDamage);
    },
    discardSupplies(supplies) {
      useFxStore.setState(({ cashFlies, pendingSupplies }) => ({
        pendingSupplies: pendingSupplies.filter((supply) => !supplies.includes(supply)),
        cashFlies: cashFlies.filter(({ onArrival }) => {
          const flight = onArrival && flights.get(onArrival);
          if (!flight) return true;
          for (const { supply } of flight.cues.keys()) {
            if (supply && supplies.includes(supply)) {
              discardFlight(flight);
              return false;
            }
          }
          return true;
        }),
      }));
    },
    discardCashFlights() {
      launching = undefined;
      cashSound.endBeat();
      beforeDrawAt = undefined;
      for (const { onArrival } of useFxStore.getState().cashFlies) {
        const flight = onArrival && flights.get(onArrival);
        if (flight) discardFlight(flight);
      }
      useFxStore.getState().cancelCardSounds();
      useFxStore.setState({ pendingSupplies: [], cashFlies: [] });
    },
    waitForSupply(turn, signal) {
      const pending = flyingSupplies.get(turn);
      if (pending === undefined || signal.aborted) return;
      return pending.arrival.then(() => holdBeforeIncome(pending.cue, signal));
    },
    supplyPlayedThisBeat(turn) {
      return cashSound.supplyPlayedThisBeat(turn);
    },
    settleIncome(income) {
      useFxStore.setState(({ strike }) => ({
        strike: {
          ...strike,
          income,
          pending: strike.pending.filter(
            (row) => row.kind !== "cityIncome" || row.round !== income.round,
          ),
        },
      }));
    },
    showStrike(frame, holdMs, signal) {
      useFxStore.getState().showStrike(frame);
      return holdReadout(holdMs, signal);
    },
    cashFly(ev: CashFlyEvent, signal?: PlaybackSignal) {
      if (signal?.aborted) return;
      const reduced = prefersReducedMotion();
      const cue = ev.arrivalCues?.[0];
      // 攻城发奖只等本枚抵达，收齐时才响。所有铜钱共用撤回和释放路径。
      const flight: CashFlight = { cues: new Map() };
      // 细水长流只在本席原位更新，不能抢走同拨补给或攻城奖励的抵达声。
      const salary = cue?.skill?.skillId === "suifeng";
      let onArrival = () => finishFlight(flight);
      if (ev.arrivalCues !== undefined) {
        const group = cue?.marchWave;
        const wave = (group && marches.get(group)) || cashWave();
        if (group) marches.set(group, wave);
        const audio = getAudio();
        for (const cue of ev.arrivalCues) flight.cues.set(cue, audio.defer(cue.event));
        flight.withdraw = wave.add(
          ev.playerId,
          ev.arrivalCues.filter((cue) => !arrived.has(cue)),
        );
        onArrival = () => {
          const { cashTransfer, coin } = claimArrival(flight);
          if (cashTransfer) cashTransfer();
          else if (coin && !salary) {
            if (reduced) wave.staticCoin = coin;
            else cashSound.settle(wave, coin);
          }
        };
      }
      // 静态归账共用同拨收款回执，不能让下一笔清偿或判胜等动画结束。
      if (reduced || cue?.marchWave || salary) {
        onArrival();
        return;
      }
      // 旁席的「渔翁得利」从实际付款席起飞，与汇总款共用撤回信号。只由汇总款揭晓整笔收支。
      if (cue?.levy)
        for (const { playerId, from, skill } of cue.levy.bonuses)
          if (playerId !== ev.playerId)
            void this.cashFly(
              { playerId, from: { ...from, nearSeat: true }, amount: skill.cash! },
              signal,
            );
      flights.set(onArrival, flight);
      // 成交触发的「渔翁得利」从买家实际付款的棋位出发。其他被动技沿用席旁的短弧。
      const source = cue?.skill?.source;
      const tradeLoss = source?.kind === "loss" && source.payment.kind === "treasureTraded";
      const from =
        source && !cue.gainSeal && !tradeLoss ? { ...ev.from, nearSeat: true as const } : ev.from;
      useFxStore.getState().spawnCashFly(ev.playerId, ev.amount, from, onArrival, cue?.levy);
      const supply = cue?.supply;
      if (signal === undefined && !supply) return;
      const arrival = new Promise<void>((resolve) => {
        const discard = () => {
          useFxStore.setState(({ cashFlies, pendingSupplies }) => ({
            cashFlies: cashFlies.filter((f) => f.onArrival !== onArrival),
            ...(supply && {
              pendingSupplies: pendingSupplies.filter((item) => item !== supply),
            }),
          }));
          discardFlight(flight);
        };
        flight.release = () => {
          delete flight.release;
          if (supply) flyingSupplies.delete(supply.turn);
          signal?.removeEventListener("abort", discard);
          resolve();
        };
        signal?.addEventListener("abort", discard);
      });
      if (signal === undefined) {
        if (cue && supply) flyingSupplies.set(supply.turn, { cue, arrival });
        return;
      }
      if (!cue || (!cue.sellerCash && !supply)) return arrival;
      return arrival.then(() => holdBeforeIncome(cue, signal));
    },
  };
}

/** memorySink 录制的调用记录(op + 参数):测试断言的就是这个序列。 */
type FxSinkCall =
  | { op: "turnOpening"; event: TurnOpeningEvent }
  | ({ op: "handDraw" } & Omit<HandDrawEvent, "kind">)
  | { op: "siege"; frame: StrikeFrame }
  | { op: "income"; income: CityIncome }
  | { op: "sound"; event: SoundEvent }
  | { op: "marchBegin"; playerId: string; keyframes: MarchSegmentFrames[] }
  | { op: "march"; playerId: string; keyframes: MarchSegmentFrames[] }
  | { op: "marchReadout"; readout: MarchReadout }
  | { op: "coinRain"; at: BoardAnchor }
  | ({ op: "seal" } & Omit<SealEvent, "kind">)
  | { op: "landPulse"; at: BoardAnchor }
  | { op: "duelSigns"; sides: DuelSide[]; winnerSeat: number | null }
  | ({ op: "bankruptCeremony" } & Omit<BankruptcyExitEvent, "kind">)
  | ({ op: "jinnangLine" } & CardLine)
  | { op: "peekRevealed"; event: PeekRevealed }
  | {
      op: "announceTile";
      tileIndex: number;
      level: number | null;
      ownerColorIndex: number | null;
      levelChanged: boolean;
      ownerChanged: boolean;
    }
  | ({ op: "cashFly" } & CashFlyEvent)
  | { op: "burningPulse"; tileIndex: number; actualDamage: number }
  | { op: "treasureExploration"; event: TreasureExplorationEvent };

/** 测试 sink:录制所有调用;march/dice/签面/仪式立即 resolve(不测 DOM 细节,只测事件语义与时序)。 */
export function createMemorySink(): FxSink & { calls: FxSinkCall[] } {
  const calls: FxSinkCall[] = [];
  return {
    calls,
    showTurnOpening(event) {
      calls.push({ op: "turnOpening", event });
    },
    showHandDraw({ seat, count, self }) {
      calls.push({ op: "handDraw", seat, count, self });
    },
    playSound(event) {
      calls.push({ op: "sound", event });
    },
    playFireHit(play) {
      play();
    },
    deferHit({ sound }) {
      return sound === null ? undefined : () => this.playSound(sound);
    },
    playCoin() {
      calls.push({ op: "sound", event: "coin" });
    },
    deferStrikeCoin() {
      return () => calls.push({ op: "sound", event: "coin" });
    },
    marchBegin(playerId: string, keyframes: readonly MarchSegmentFrames[]) {
      calls.push({ op: "marchBegin", playerId, keyframes: [...keyframes] });
    },
    async marchToken(playerId: string, keyframes: readonly MarchSegmentFrames[], cues: MarchCues) {
      calls.push({ op: "march", playerId, keyframes: [...keyframes] });
      for (const index of keyframes.keys()) {
        cues.leave?.(index);
        cues.arrive(index);
      }
    },
    setMarchReadout(readout) {
      calls.push({ op: "marchReadout", readout });
    },
    spawnCoinRain(at) {
      calls.push({ op: "coinRain", at });
    },
    stampSeal({ kind: _kind, ...seal }) {
      calls.push({ op: "seal", ...seal });
    },
    landPulse(at) {
      calls.push({ op: "landPulse", at });
    },
    async showDuelSigns(ev) {
      calls.push({ op: "duelSigns", sides: ev.sides, winnerSeat: ev.winnerSeat });
    },
    showTreasureExploration(event) {
      calls.push({ op: "treasureExploration", event });
    },
    async bankruptCeremony({ kind: _kind, ...exit }) {
      calls.push({ op: "bankruptCeremony", ...exit });
    },
    spawnJinnangLine(line) {
      calls.push({ op: "jinnangLine", ...line });
    },
    revealPeek(event) {
      calls.push({ op: "peekRevealed", event });
    },
    announceTileChange(ev) {
      calls.push({
        op: "announceTile",
        tileIndex: ev.tileIndex,
        level: ev.level,
        ownerColorIndex: ev.ownerColorIndex,
        levelChanged: ev.levelChanged,
        ownerChanged: ev.ownerChanged,
      });
    },
    showBurningPulse(tileIndex, actualDamage) {
      calls.push({ op: "burningPulse", tileIndex, actualDamage });
    },
    waitForSupply() {
      return undefined;
    },
    supplyPlayedThisBeat() {
      // 记录器只记起飞，不触发抵达回调。
      return false;
    },
    settleIncome(income) {
      calls.push({ op: "income", income });
    },
    showStrike(frame) {
      calls.push({ op: "siege", frame });
    },
    cashFly(ev: CashFlyEvent) {
      calls.push({ op: "cashFly", ...ev });
    },
  };
}
