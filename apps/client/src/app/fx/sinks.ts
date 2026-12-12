// FxSink 的两个实现(表现事件的"出口"):
//   ① createEngineSink —— 生产 adapter:把接口组装到既有单例(getAudio/diceApi/
//      useFxStore/useMarch)。不变量①全坐标化(ADR-0029/#608):一切坐标随事件
//      烤好进来,sink 零引擎读取——createEngineSink 无参数,签名即「播放期摸不到
//      引擎」的编译期证明。
//   ② createMemorySink —— 测试 adapter:只录制调用序列,供单测断言
//      present() 的播放顺序与内容,不碰 DOM/音频/store。
import type { CityIncome, StrikeFrame } from "./city-strike";
import { CashArrivalSound, CashWave } from "./cash-arrival";
import { getAudio, type SoundEvent } from "./audio";
import { duelSignsApi } from "./DuelSignsOverlay";
import { useFxStore } from "./fxStore";
import { animateMove, beginMarch } from "./orchestrator";
import { CEREMONY, FX } from "./timings";
import type {
  BankruptcyExitEvent,
  CapitalSupply,
  CashArrivalCue,
  CashFlyEvent,
  DuelSide,
  FxSink,
  MarchCues,
  MarchReadout,
  MarchSegmentFrames,
  MarchStart,
  PropertyChangedEvent,
  SealEvent,
  TreasureExplorationEvent,
} from "./presentation";

/** 印章视觉上抬(格中心 → 印面锚点的静态偏移):表现几何常量,非引擎态。 */
const SEAL_LIFT_PX = 20;

interface CashFlight {
  readonly cues: Map<CashArrivalCue, () => void>;
  withdraw(): void;
  release?: () => void;
}

function finishFlight(flight: CashFlight): void {
  flight.cues.clear();
  flight.release?.();
}

function discardFlight(flight: CashFlight): void {
  flight.withdraw();
  finishFlight(flight);
}

const reducedMotion = () =>
  typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
interface EngineSink extends FxSink {
  discardCashFlights(): void;
  discardSupplies(supplies: readonly CapitalSupply[]): void;
}

/** 主动查阅、操作和校准可随时交还正在展示的城况或收支。 */
function holdReadout(ms: number, signal: AbortSignal): void | Promise<void> {
  if (ms === 0 || signal.aborted || reducedMotion()) return;
  return new Promise<void>((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal.addEventListener("abort", finish, { once: true });
  });
}

/** 生产 sink:单机/联机控制器共用(无引擎依赖,换图换引擎实例均无感)。 */
export function createEngineSink(): EngineSink {
  const cashSound = new CashArrivalSound();
  const arrived = new WeakSet<CashArrivalCue>();
  // 同一结算的不同铜钱可以共用 cue，等待和取消却只交还本枚。
  const flights = new WeakMap<() => void, CashFlight>();
  // 城损、印章等同步演出会把同拨进账拆成多次下发。按起飞分组，按抵达归账。
  let launching: CashWave | undefined;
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
    const sounds: Partial<Record<CashArrivalCue["event"], () => void>> = {};
    for (const [cue, play] of flight.cues) {
      if (arrived.has(cue)) continue;
      arrived.add(cue);
      if (cue.skill) useFxStore.getState().showPassiveSkill(cue.skill);
      if (cue.supply) {
        useFxStore.setState(({ pendingSupplies }) => ({
          pendingSupplies: pendingSupplies.filter((supply) => supply !== cue.supply),
        }));
      }
      const settled = cue.sellerCash;
      if (settled) {
        useFxStore.setState(({ strike }) => ({
          strike: {
            ...strike,
            pending: strike.pending.filter((row) => !settled.some((payment) => payment === row)),
          },
        }));
      }
      sounds[cue.event] = play;
    }
    finishFlight(flight);
    return sounds;
  };
  return {
    playSound(event: SoundEvent) {
      const audio = getAudio();
      if (event !== "jinnangDraw" || reducedMotion()) return audio.play(event);
      const play = audio.defer(event);
      useFxStore.getState().cueHandDraw(
        () => {
          if (!reducedMotion()) play();
        },
        () => cashSound.playedThisBeat,
      );
    },
    playCoin(payment) {
      cashSound.settle(payment, () => getAudio().play("coin"));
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
      useFxStore.getState().stampSeal({ ...seal, y: seal.y - SEAL_LIFT_PX, onLanding });
    },
    landPulse(x, y) {
      useFxStore.getState().spawnPulse(x, y);
    },
    showDuelSigns(ev) {
      // 多签演出经模块桥直调，组件在整幕收口后返回。
      return duelSignsApi.play(ev);
    },
    showTreasureExploration(ev) {
      useFxStore.getState().showTreasureExploration(ev);
    },
    bankruptCeremony(event) {
      // 原席的出局标记与城池归属直接读取公开局面，无须等待装饰性演出。
      if (document.hidden || window.matchMedia("(prefers-reduced-motion: reduce)").matches)
        return Promise.resolve();
      const { fallMs, blotAtMs, coinsAtMs, settleMs, coinCount } = CEREMONY;
      const audio = getAudio();
      const playCoins = audio.defer("coinsBox", settleMs - coinsAtMs);
      // 锣声贴倒旗起拍，撒币另占一拍。交棒前渐出，卡顿恢复后收完余声。
      audio.play("bankrupt", settleMs);
      return new Promise<void>((resolve) => {
        const { x, y } = event;
        const blot = setTimeout(() => useFxStore.getState().spawnInkBlot(x, y), blotAtMs);
        const coins = setTimeout(() => {
          playCoins();
          useFxStore.getState().spawnCoinBurst(x, y, coinCount);
        }, coinsAtMs);
        const finish = () => {
          clearTimeout(blot);
          clearTimeout(coins);
          clearTimeout(end);
          useFxStore.setState({ bankruptcyExit: null });
          resolve();
        };
        const end = setTimeout(finish, settleMs);
        useFxStore.setState({ bankruptcyExit: { event, fallMs, settleMs, finish } });
      });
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
      cashSound.reset();
      for (const { onArrival } of useFxStore.getState().cashFlies) {
        const flight = onArrival && flights.get(onArrival);
        if (flight) discardFlight(flight);
      }
      useFxStore.getState().cancelHandDraw();
      useFxStore.setState({ pendingSupplies: [], cashFlies: [] });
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
    cashFly(ev: CashFlyEvent, signal?: AbortSignal) {
      if (signal?.aborted) return;
      const reduced = reducedMotion();
      let onArrival: (() => void) | undefined;
      if (ev.arrivalCues !== undefined) {
        const wave = cashWave();
        const audio = getAudio();
        const flight: CashFlight = {
          cues: new Map(ev.arrivalCues.map((cue) => [cue, audio.defer(cue.event)])),
          withdraw: wave.add(
            ev.playerId,
            ev.arrivalCues.filter((cue) => !arrived.has(cue)),
          ),
        };
        onArrival = () => {
          const { cashTransfer, coin } = claimArrival(flight);
          if (cashTransfer) cashTransfer();
          else if (coin) {
            if (reduced) wave.staticCoin = coin;
            else cashSound.settle(wave, coin);
          }
        };
        flights.set(onArrival, flight);
      }
      // 静态归账共用同拨收款回执，不能让下一笔清偿或判胜等动画结束。
      if (reduced) {
        onArrival?.();
        return;
      }
      useFxStore.getState().spawnCashFly(ev.playerId, ev.amount, ev.x, ev.y, onArrival);
      if (signal !== undefined) {
        const cue = ev.arrivalCues?.[0];
        if (!cue || !onArrival) throw new Error("等待归账缺少收款回执");
        const flight = flights.get(onArrival)!;
        const arrival = new Promise<void>((resolve) => {
          const discard = () => {
            useFxStore.setState(({ cashFlies, pendingSupplies }) => ({
              cashFlies: cashFlies.filter((f) => f.onArrival !== onArrival),
              ...(cue.supply && {
                pendingSupplies: pendingSupplies.filter((supply) => supply !== cue.supply),
              }),
            }));
            discardFlight(flight);
          };
          flight.release = () => {
            delete flight.release;
            signal.removeEventListener("abort", discard);
            resolve();
          };
          signal.addEventListener("abort", discard, { once: true });
        });
        const payments = cue.sellerCash;
        if (!payments) return arrival;
        // 同一席紧接着收守城收益时，先让上一笔金额完成回弹，避免同帧只读到轮末增量。
        return arrival.then(() => {
          const next = useFxStore
            .getState()
            .strike.pending.find((row) => row.kind !== "cityIncome" || row.complete);
          if (
            next?.kind === "cityIncome" &&
            payments.some(
              ({ turn, sellerSeat }) =>
                turn === next.turn && next.rewards.some(({ seat }) => seat === sellerSeat),
            )
          )
            return holdReadout(FX.cashBumpMs, signal);
        });
      }
      return undefined;
    },
  };
}

/** memorySink 录制的调用记录(op + 参数):测试断言的就是这个序列。 */
type FxSinkCall =
  | { op: "siege"; frame: StrikeFrame }
  | { op: "income"; income: CityIncome }
  | { op: "sound"; event: SoundEvent }
  | { op: "marchBegin"; playerId: string; keyframes: MarchSegmentFrames[] }
  | { op: "march"; playerId: string; keyframes: MarchSegmentFrames[] }
  | { op: "marchReadout"; readout: MarchReadout }
  | { op: "coinRain"; x: number; y: number }
  | ({ op: "seal" } & Omit<SealEvent, "kind">)
  | { op: "landPulse"; x: number; y: number }
  | { op: "duelSigns"; sides: DuelSide[]; winnerSeat: number | null }
  | ({ op: "bankruptCeremony" } & Omit<BankruptcyExitEvent, "kind">)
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
    playCoin() {
      calls.push({ op: "sound", event: "coin" });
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
    stampSeal({ kind: _kind, ...seal }) {
      calls.push({ op: "seal", ...seal });
    },
    landPulse(x, y) {
      calls.push({ op: "landPulse", x, y });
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
