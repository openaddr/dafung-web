// FxSink 的两个实现(表现事件的"出口"):
//   ① createEngineSink —— 生产 adapter:把接口组装到既有单例(getAudio/diceApi/
//      useFxStore/useMarch)。不变量①全坐标化(ADR-0029/#608):一切坐标随事件
//      烤好进来,sink 零引擎读取——createEngineSink 无参数,签名即「播放期摸不到
//      引擎」的编译期证明。
//   ② createMemorySink —— 测试 adapter:只录制调用序列,供单测断言
//      present() 的播放顺序与内容,不碰 DOM/音频/store。
import { getAudio, type SoundEvent } from "./audio";
import { duelSignsApi } from "./DuelSignsOverlay";
import { fallTokenFlag, shakeDesk } from "./desk";
import { useFxStore } from "./fxStore";
import { animateMove, beginMarch } from "./orchestrator";
import { CEREMONY, delay } from "./timings";
import type {
  CashArrivalCue,
  CashFlyEvent,
  DuelSide,
  FxSink,
  MarchCues,
  MarchReadout,
  MarchSegmentFrames,
  MarchStart,
  PropertyChangedEvent,
  SealSound,
  TreasureExplorationEvent,
} from "./presentation";

/** 印章视觉上抬(格中心 → 印面锚点的静态偏移):表现几何常量,非引擎态。 */
const SEAL_LIFT_PX = 20;
type FlightCues = Map<CashArrivalCue, () => void>;
interface EngineSink extends FxSink {
  hasLaunchedCash(cue: CashArrivalCue): boolean;
  discardCashFlights(keep?: CashArrivalCue): void;
  /** 终局等当轮首枚铜钱抵达。已入账或已弃播的铜钱无需等待。 */
  waitForCashArrival(
    cue: CashArrivalCue,
    signal: AbortSignal,
    willLaunch: boolean,
  ): Promise<void> | undefined;
}

/** 生产 sink:单机/联机控制器共用(无引擎依赖,换图换引擎实例均无感)。 */
export function createEngineSink(): EngineSink {
  const arrived = new WeakSet<CashArrivalCue>();
  const flightCues = new WeakMap<() => void, FlightCues>();
  const arrivalWaiters = new WeakMap<CashArrivalCue, { play: () => void; finish: () => void }>();
  const isCashInFlight = (cue: CashArrivalCue) =>
    useFxStore
      .getState()
      .cashFlies.some((fly) => fly.onArrival && flightCues.get(fly.onArrival)?.has(cue));
  // 城损、印章等同步演出会把同一拍的进账拆成多次下发。按同步起飞分组，
  // 一旦编排让出执行权，下一拨就有自己的归账声。抵达顺序由动画决定。
  let launching: { coinPlayed: boolean } | undefined;
  function cashWave() {
    if (launching === undefined) {
      launching = { coinPlayed: false };
      queueMicrotask(() => {
        launching = undefined;
      });
    }
    return launching;
  }
  // 每笔都要在真实抵达时结清跨批身份和终局等待，即使同拨已有其他铜钱发声。
  const claimArrival = (cues: FlightCues) => {
    const sounds: Partial<Record<CashArrivalCue["event"], () => void>> = {};
    for (const [cue, play] of cues) {
      if (arrived.has(cue)) continue;
      arrived.add(cue);
      const waiter = arrivalWaiters.get(cue);
      sounds[cue.event] = waiter ? waiter.play : play;
      waiter?.finish();
    }
    cues.clear();
    return sounds;
  };
  return {
    playSound(event: SoundEvent) {
      getAudio().play(event);
    },
    marchBegin(playerId: string, keyframes: readonly MarchSegmentFrames[], start: MarchStart) {
      beginMarch(playerId, keyframes, start);
    },
    marchToken(playerId, keyframes, cues) {
      return animateMove(playerId, keyframes, cues);
    },
    setMarchReadout(readout) {
      useFxStore.getState().setMarchReadout(readout);
    },
    setCitySettlement(readout) {
      useFxStore.getState().setCitySettlement(readout);
    },
    spawnCoinRain(x, y) {
      useFxStore.getState().spawnCoinRain(x, y);
    },
    stampSeal(x, y, char, tone, sound) {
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
      useFxStore.getState().stampSeal(x, y - SEAL_LIFT_PX, char, tone, onLanding);
    },
    landPulse(x, y) {
      useFxStore.getState().spawnPulse(x, y);
    },
    showDuelSigns(ev) {
      // 多签演出经模块桥直调，组件在整幕收口后返回。
      return duelSignsApi.play(ev);
    },
    showTreasureExploration(ev) {
      return useFxStore.getState().showTreasureExploration(ev);
    },
    async bankruptCeremony(ev) {
      const { blotAtMs, coinsAtMs, settleMs, coinCount } = CEREMONY;
      const coinsTailMs = settleMs - coinsAtMs;
      const audio = getAudio();
      const playCoins = audio.defer("coinsBox", coinsTailMs);
      // 锣声贴倒旗起拍，撒币另占一拍。交棒前渐出，卡顿恢复后收完余声。
      audio.play("bankrupt", settleMs);
      shakeDesk();
      fallTokenFlag(ev.playerId);
      await delay(blotAtMs);
      useFxStore.getState().spawnInkBlot(ev.x, ev.y);
      await delay(coinsAtMs - blotAtMs);
      playCoins();
      useFxStore.getState().spawnCoinBurst(ev.x, ev.y, coinCount);
      await delay(coinsTailMs);
    },
    spawnJinnangLine(x1, y1, x2, y2) {
      useFxStore.getState().spawnJinnangLine(x1, y1, x2, y2);
    },
    revealPeek(ev) {
      useFxStore.getState().revealPeek(ev);
    },
    announceTileChange(ev: PropertyChangedEvent) {
      // 城池宣告(ADR-0015):经 store 下发 nonce,Tile 订阅重播(何时播归播放器)
      useFxStore
        .getState()
        .announceTileChange(ev.tileIndex, ev.levelChanged, ev.ownerChanged, ev.ownerColorIndex);
      // 易主流光(架构体检 B 批出底板):ownerChanged 一并下发流光件,fx 宿主渲染
      if (ev.ownerChanged) useFxStore.getState().pushOwnFlash(ev.tileIndex, ev.ownerColorIndex);
    },
    showBurningPulse(tileIndex, actualDamage) {
      useFxStore.getState().showBurningPulse(tileIndex, actualDamage);
    },
    hasLaunchedCash(cue) {
      return arrived.has(cue) || isCashInFlight(cue);
    },
    discardCashFlights(keep) {
      useFxStore.setState(({ cashFlies }) => ({
        cashFlies: cashFlies.filter(({ onArrival }) => {
          const cues = onArrival && flightCues.get(onArrival);
          if (cues === undefined) return false;
          const play = keep && cues.get(keep);
          cues.clear();
          if (keep === undefined || play === undefined) return false;
          cues.set(keep, play);
          return true;
        }),
      }));
    },
    waitForCashArrival(cue, signal, willLaunch) {
      if (arrived.has(cue) || signal.aborted) return undefined;
      if (!willLaunch && !isCashInFlight(cue)) return undefined;
      // 同一轮可能上一批已起飞。终局封场后，由当前演出接回这一声。
      const play = getAudio().defer(cue.event);
      return new Promise((resolve) => {
        const finish = () => {
          arrivalWaiters.delete(cue);
          signal.removeEventListener("abort", finish);
          resolve();
        };
        arrivalWaiters.set(cue, { play, finish });
        signal.addEventListener("abort", finish, { once: true });
      });
    },
    cashFly(ev: CashFlyEvent) {
      let onArrival: (() => void) | undefined;
      if (ev.arrivalCues !== undefined) {
        const wave = cashWave();
        const audio = getAudio();
        const cues = new Map(ev.arrivalCues.map((cue) => [cue, audio.defer(cue.event)] as const));
        onArrival = () => {
          const { cashTransfer, coin } = claimArrival(cues);
          if (cashTransfer) cashTransfer();
          else if (coin && !wave.coinPlayed) {
            wave.coinPlayed = true;
            coin();
          }
        };
        flightCues.set(onArrival, cues);
      }
      useFxStore.getState().spawnCashFly(ev.playerId, ev.amount, ev.x, ev.y, onArrival);
    },
  };
}

/** memorySink 录制的调用记录(op + 参数):测试断言的就是这个序列。 */
type FxSinkCall =
  | { op: "sound"; event: SoundEvent }
  | { op: "marchBegin"; playerId: string; keyframes: MarchSegmentFrames[] }
  | { op: "march"; playerId: string; keyframes: MarchSegmentFrames[] }
  | { op: "marchReadout"; readout: MarchReadout }
  | { op: "coinRain"; x: number; y: number }
  | { op: "seal"; x: number; y: number; char: string; tone?: "gold"; sound?: SealSound }
  | { op: "landPulse"; x: number; y: number }
  | { op: "duelSigns"; sides: DuelSide[]; winnerSeat: number | null }
  | { op: "bankruptCeremony"; playerId: string; x: number; y: number }
  | { op: "jinnangLine"; x1: number; y1: number; x2: number; y2: number }
  | {
      op: "peekRevealed";
      viewerSeat: number;
      targetSeat: number;
      cardId: string;
      guohao: string;
      hand: string[];
    }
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
  | { op: "treasureExploration"; event: TreasureExplorationEvent }
  | { op: "citySettlement"; readout: Parameters<FxSink["setCitySettlement"]>[0] };

/** 测试 sink:录制所有调用;march/dice/签面/仪式立即 resolve(不测 DOM 细节,只测事件语义与时序)。 */
export function createMemorySink(): FxSink & { calls: FxSinkCall[] } {
  const calls: FxSinkCall[] = [];
  return {
    calls,
    playSound(event) {
      calls.push({ op: "sound", event });
    },
    marchBegin(playerId: string, keyframes: readonly MarchSegmentFrames[]) {
      calls.push({ op: "marchBegin", playerId, keyframes: [...keyframes] });
    },
    async marchToken(playerId: string, keyframes: readonly MarchSegmentFrames[], cues: MarchCues) {
      calls.push({ op: "march", playerId, keyframes: [...keyframes] });
      for (const [index, segment] of keyframes.entries()) {
        cues.depart(segment);
        cues.arrive(index);
      }
    },
    setMarchReadout(readout) {
      calls.push({ op: "marchReadout", readout });
    },
    setCitySettlement(readout) {
      calls.push({ op: "citySettlement", readout });
    },
    spawnCoinRain(x, y) {
      calls.push({ op: "coinRain", x, y });
    },
    stampSeal(x, y, char, tone, sound) {
      calls.push({
        op: "seal",
        x,
        y,
        char,
        ...(tone == null ? {} : { tone }),
        ...(sound === undefined ? {} : { sound }),
      });
    },
    landPulse(x, y) {
      calls.push({ op: "landPulse", x, y });
    },
    async showDuelSigns(ev) {
      calls.push({ op: "duelSigns", sides: ev.sides, winnerSeat: ev.winnerSeat });
    },
    async showTreasureExploration(event) {
      calls.push({ op: "treasureExploration", event });
    },
    async bankruptCeremony(ev) {
      calls.push({ op: "bankruptCeremony", playerId: ev.playerId, x: ev.x, y: ev.y });
    },
    spawnJinnangLine(x1, y1, x2, y2) {
      calls.push({ op: "jinnangLine", x1, y1, x2, y2 });
    },
    revealPeek(ev) {
      calls.push({
        op: "peekRevealed",
        viewerSeat: ev.viewerSeat,
        targetSeat: ev.targetSeat,
        cardId: ev.cardId,
        guohao: ev.guohao,
        hand: [...ev.hand],
      });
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
    cashFly(ev: CashFlyEvent) {
      calls.push({ op: "cashFly", ...ev });
    },
  };
}
