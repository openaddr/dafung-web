// 瞬时表现与对局快照分开保存。各组件订阅亮牌、行军、归账和拼点等演出状态。
// 表现事件保留提取时的城格与偏移，屏幕投影随沙盘城心变化。
import type { BoardAnchor } from "@app/components/board/board-viewport";
import { recordBurning, recordSettlement } from "@app/frameDiag";
import { jinnangCardOf } from "@dafung/core/engine/jinnang";
import { HandDraws } from "./hand-draw";
import { CASH_FEEDBACK_MS, CashReveals, type SeatCashReceipt } from "./cash-lead";
import { PlaybackProgress, type PlaybackState } from "./playback-progress";
import { AttackMotion, siegeFocus, type AttackBeat } from "./attack-motion";
import {
  expireStrike,
  revealStrike,
  strikeReading,
  yieldStrikes,
  type SiegeResult,
} from "./strike-readout";
import { create, type StoreApi } from "zustand";
import { subscribeWithSelector } from "zustand/middleware";
import { prefersReducedMotion } from "@app/hooks/use-media-query";
import {
  cardImpactMs,
  cardMotionMs,
  CEREMONY,
  CITY_STRIKE,
  fireTravelMs,
  FX,
  getCatchupScale,
  MARCH,
  nextFrame,
  PUBLIC_CARDS,
  siegeWeapon,
  UI,
} from "./timings";
import type {
  BankruptcyExitEvent,
  CapitalFounding,
  CapitalSupply,
  CashFlyEvent,
  DuelSignsEvent,
  LevyPayment,
  MarchArrival,
  MarchReadout,
  MarchTrail,
  PassiveSkillCue,
  SeatSkillCue,
  PeekRevealed,
  PresentationEvent,
  SealEvent,
  TreasureExplorationEvent,
  TurnOpeningEvent,
} from "./presentation";
import {
  cityAidSound,
  finalStrikeFrame,
  strikeFrames,
  type CardLine,
  type CityIncome,
  type PendingPayment,
  type StrikeGroup,
  type StrikeLoss,
  type StrikePlayback,
  type StrikeResult,
  type StrikeFrame,
} from "./city-strike";
import {
  confirmedFireWall,
  directLevy,
  dismantleResult,
  pawnEffect,
  pawnSoundTiming,
  type PawnSound,
  type PublicCardsCue,
} from "./public-cards";
import { settlementSignal, settlePayments } from "./settlement-reading";

/** 补给铜钱雨定数枚数(曾驻 FxLayer,#1140 散布烤产线后随迁——数量与散布同源)。 */
const SUPPLY_COINS = 6;
type CoinScatter = ReadonlyArray<{ dx: number; dy: number }>;

/** 补给雨散布:横向 ±30 逻辑像素、纵向 90~120 落差(原 FxLayer 渲染期随机式原样迁移)。 */
function supplyCoinScatter(): CoinScatter {
  return Array.from({ length: SUPPLY_COINS }, () => ({
    dx: Math.round((Math.random() - 0.5) * 60),
    dy: 90 + Math.round(Math.random() * 30),
  }));
}

/** 撒币散布:径向抛散 ±75 / 上抛 -20~110(原 FxLayer 渲染期随机式原样迁移)。 */
function burstCoinScatter(count: number): CoinScatter {
  return Array.from({ length: count }, () => ({
    dx: Math.round((Math.random() - 0.5) * 150),
    dy: Math.round(Math.random() * 130) - 20,
  }));
}

/** 同类可并存，入队时定格落点，到期只撤下本次演出。 */
interface TimedFx {
  releasedCities: { event: BankruptcyExitEvent };
  roofFlames: { tile: number; turn: number; duration: number };
  pulses: { at: BoardAnchor };
  inkBlots: { at: BoardAnchor };
  coinRains: { at: BoardAnchor; coinScatter: CoinScatter };
  coinBursts: { at: BoardAnchor; scatter: CoinScatter };
  jinnangLines: CardLine;
  /** 当前牌叠让位后，旧判词在原席短留到同一个截止。 */
  dismantleResults: NonNullable<ReturnType<typeof dismantleResult>>;
  /** 易主流光，回到无主时用金色。 */
  ownFlashes: { tileIndex: number; colorIndex: number | null };
}

type TimedQueues = { [K in keyof TimedFx]: (TimedFx[K] & { id: number })[] };

export interface SealFx extends Omit<SealEvent, "kind" | "sound"> {
  id: number;
  aligned: boolean;
  lingerMs: number;
  onLanding?: () => void;
}

interface TreasureExplorationFx extends TreasureExplorationEvent {
  id: number;
  aligned: boolean;
  sealId: number | undefined;
}

export type ExplorationStep = "die" | "points" | "result";

interface PendingExploration {
  readonly event: TreasureExplorationEvent;
  /** 走到本笔才可接替上一张探宝，排在前序行动之后的回执仍只占播报位置。 */
  readonly reveal?: () => void;
}

function withoutExplorationSeal({ treasureExploration, seals }: FxState) {
  const id = treasureExploration?.sealId;
  return id === undefined ? seals : seals.filter((seal) => seal.id !== id);
}

/** 棋边动作和席位提示只用亮牌当时的时刻与倍率。换签、重挂不重发。 */
function pawnBeat(cue: PublicCardsCue, dismantle: ReturnType<typeof dismantleResult>) {
  const { table, aim } = cue;
  if (table.kind !== "jinnang" || !aim) return;
  const kind = pawnEffect(cue)?.kind;
  if (
    kind === "skillSwap" ||
    kind === "extraTurn" ||
    kind === "marchBonus" ||
    kind === "cityDamageBonus"
  ) {
    const lead =
      table.rootSeq === null && kind !== "skillSwap" ? CITY_STRIKE.source(aim.nearby) : 0;
    return { kind, at: performance.now() + lead, duration: cardMotionMs() };
  }
  if (table.targets.kind !== "seat") return;
  if (dismantle && dismantle.outcome !== "failed") {
    return {
      kind: "dismantle" as const,
      target: dismantle.seat,
      discarded: dismantle.outcome === "discarded",
      at: performance.now() + (table.rootSeq === null ? CITY_STRIKE.source(aim.nearby) : 0),
      duration: PUBLIC_CARDS.enterMs,
    };
  }
  if (kind !== "stealTreasure" && kind !== "skipDraw" && kind !== "peek") return;
  const lead =
    table.rootSeq === null && kind !== "peek"
      ? CITY_STRIKE.source(aim.nearby) + CITY_STRIKE.card(aim.nearby)
      : 0;
  return {
    kind,
    source: table.root.seat,
    target: table.targets.ids[0],
    at: performance.now() + lead,
    // 返程借用一拍飞牌时间，不延长操作等待。
    duration: cardMotionMs() + (kind === "stealTreasure" ? CITY_STRIKE.card(aim.nearby) : 0),
  };
}

export interface PublicCardsFx extends Omit<PublicCardsCue, "kind" | "retire"> {
  id: number;
  replacement?: Extract<SeatSkillCue, { kind: "skillReplaced" }>;
  aligned: boolean;
  pawnBeat?: ReturnType<typeof pawnBeat>;
  enterMs: number;
  leaving: boolean;
  exitMs: number;
}

/** 同席只有一行技名。保留正在展示的回执和本席随后到账的技能。 */
type SeatSkillFx = SeatSkillCue & {
  id: number;
  /** 本席已交给技能提示的每笔实收。细水长流虽合并读出，各笔仍保留独立行号。 */
  cashSeqs: readonly number[];
  /** 只在原副行切换来源和技名，两者共用一次停留，金额始终可见。 */
  showingSource?: boolean;
  pending: readonly SeatSkillCue[];
};

function skillCashSeqs(cue: SeatSkillCue): number[] {
  return cue.kind === "passiveSkill" && cue.cashSeq !== undefined ? [cue.cashSeq] : [];
}

/** 随机应变换入细水长流时仍要提示换技。只合并已经到账的细水长流。 */
export function isSalaryIncome(
  cue: SeatSkillCue,
): cue is PassiveSkillCue & { skillId: "suifeng"; cash: number } {
  return cue.skillId === "suifeng" && cue.cash !== undefined;
}

/** 金钱飞行归账(#764):进账从来源棋子格飞一枚铜钱至收账者席位格。一条记录 =
 *  一枚在途铜钱(present 侧已按「同席位同帧合并总差额」收敛,sink 只收合并后的)。
 *  存活期 = CSS 飞行全程,animationend 即移除(抵达拍自摘,无第二套超时清理)。 */
export interface CashFlyFx {
  id: number;
  /** 收账玩家 id(座位号渲染期经快照解析;快照缺人 = 接线 bug,炸出不兜底)。 */
  playerId: string;
  /** 归账总额(恒 >0:出账方向不飞,#764 出账反向后置)。 */
  amount: number;
  from: CashFlyEvent["from"];
  /** 仅随实际起飞的汇总款公开付款人。 */
  levy?: LevyPayment;
  /** 音效随铜钱存活，动画抵达后才执行。 */
  onArrival?: () => void;
}

type VictoryPresentation =
  | { phase: "prelude"; gameId: string; hasDuel: boolean }
  | { phase: "scroll"; gameId: string; playDrum: () => void; playTheme: () => void }
  | { phase: "celebrating"; gameId: string; playTheme: (() => void) | null };

/** 连续窥探时用新 id 重挂弹层，清除上次查阅位置。 */
export type PeekFx = PeekRevealed & { readonly id: number };

const expiryTimers = new Set<ReturnType<typeof setTimeout>>();

function expireAfter(clear: () => void, ms: number) {
  const timer = setTimeout(() => {
    expiryTimers.delete(timer);
    clear();
  }, ms);
  expiryTimers.add(timer);
}

let nextId = 1;
let handDrawGeneration = 0;
/** 正常换手和原定落点只认领一次。过时或已撤销的计时器不能认领新动作。 */
class PendingSound {
  private play: (() => void) | null = null;

  schedule(delay: number, play: () => void) {
    this.play = play;
    if (delay <= 0) return this.finish();
    expireAfter(() => {
      if (this.play === play) this.finish();
    }, delay);
  }

  finish() {
    const play = this.play;
    this.clear();
    play?.();
  }

  clear() {
    this.play = null;
  }
}

const pendingPawn = new PendingSound();
const pendingRestore = new PendingSound();
type AlignedPayment =
  | CityIncome
  | StrikeGroup
  | StrikeLoss
  | "cashTransfer"
  | NonNullable<ReturnType<typeof cityAidSound>>;

/** 主动核账或切减动时，沿用尚未抵达的交易回执。已抵达的技能已从待账中移除。 */
function revealTradeSkills(payments: readonly PendingPayment[], show: (cue: SeatSkillCue) => void) {
  for (const row of payments)
    if ((row.kind === "treasureTraded" || row.kind === "sellerChange") && row.tradeSkill)
      show(row.tradeSkill);
}

function spawnTimed<K extends keyof TimedFx>(
  set: StoreApi<FxState>["setState"],
  key: K,
  fx: TimedFx[K],
  durationMs: number,
  retain?: (state: FxState) => TimedQueues[K],
) {
  const id = nextId++;
  set((s) => {
    const keep = retain ? retain(s) : s[key];
    return { [key]: [...keep, { id, ...fx }] };
  });
  expireAfter(() => {
    set((s) =>
      s[key].some((item) => item.id === id)
        ? { [key]: s[key].filter((item) => item.id !== id) }
        : s,
    );
  }, durationMs);
}

function retireSiegeResults(
  set: StoreApi<FxState>["setState"],
  occupied: (tile: number) => boolean,
) {
  set((s) => {
    const siegeResults = s.siegeResults.filter(({ strike }) => !occupied(strike.tileIndex));
    return s.siegeResults.length === siegeResults.length ? s : { siegeResults };
  });
}

/** 只有已交接的回执能留下读数。交给下一张牌时沿用原截止，不重播声音和收支。 */
function keepSiegeResults(set: StoreApi<FxState>["setState"], frame: StrikeFrame) {
  for (const city of strikeFrames(frame)) {
    const reading = strikeReading(nextId++, city);
    if (!reading) {
      retireSiegeResults(set, (tile) => tile === city.strike.tileIndex);
      continue;
    }
    set(({ siegeResults }) => ({ siegeResults: revealStrike(siegeResults, reading) }));
    expireAfter(
      () =>
        set((s) => {
          const siegeResults = expireStrike(s.siegeResults, reading.id);
          return siegeResults === s.siegeResults ? s : { siegeResults };
        }),
      CITY_STRIKE.readoutMs,
    );
  }
}

interface FxState extends TimedQueues, PlaybackState {
  playback: PlaybackProgress;
  /** 收印后仍记住已交棒的回合，避免读屏换回同一手的国号。 */
  turnOpening: {
    event: TurnOpeningEvent;
    display: "motion" | "still" | "dismissed" | "muted";
  } | null;
  showTurnOpening(event: TurnOpeningEvent): void;
  retireTurnOpening(event: TurnOpeningEvent): void;
  handDraws: HandDraws;
  /** 首批建都等可见棋盘翻签。其余各席沿用同一表现队列。 */
  capitals: {
    pending: readonly CapitalFounding[];
    raising: boolean;
    draw: { ready: Promise<void>; finish: () => void } | null;
    stop: AbortController;
  } | null;
  alignCapitals(): void;
  /** 只在追平或恢复时切换。数字补间和增减浮标共用同一笔校准后的起算余额。 */
  cashBaselineId: number;
  cashReceipts: Map<number, SeatCashReceipt[]>;
  resetCashBaseline(alignedTurn?: number): void;
  /** 最近一次交接的横征分项。由各席的原位浮标按回执身份消费一次。 */
  levyReceipts: LevyPayment["receipts"];
  showLevy(payment: LevyPayment): void;
  cueHandDraw(
    play: () => void,
    coinThisBeat: boolean,
    beforeDrawAt: () => number | undefined,
  ): void;
  cancelCardSounds(): void;
  strike: StrikePlayback;
  siegeResults: SiegeResult[];
  attack: AttackBeat | null;
  attacks: AttackMotion;
  strikeAbort: AbortController;
  showStrike(frame: StrikeFrame): void;
  yieldSiegeResults(occupied: (tile: number) => boolean): void;
  retireStrike(): void;
  cuePawn(sound: PawnSound, play: () => void): void;
  cueRestore(sound: "mend" | "reinforce", play: () => void): void;
  inspectPayments(payments: StrikePlayback["pending"]): AlignedPayment[];
  alignStrikes(
    mode?:
      | "clear"
      | "align"
      | "input"
      | "reduce"
      | "roundSkillDraft"
      | { keepStrike: boolean; turn: number },
  ): AlignedPayment[];
  seals: SealFx[];
  incomingReactionSeq: number | null;
  publicCards: PublicCardsFx | null;
  /** 等待出场的亮牌。按事件身份登记，播放或作废时退账。 */
  pendingPublicCards: readonly PublicCardsCue[];
  queuePublicCards(cues: readonly PublicCardsCue[]): void;
  settlePublicCards(cues: readonly PublicCardsCue[]): void;
  keepDismantle(cue: PublicCardsCue): ReturnType<typeof dismantleResult>;
  showPublicCards(cue: PublicCardsCue, snap?: boolean): void;
  freezeBoardMotion(): void;
  dismissPublicCards(): void;
  fadePublicCards(id: number): void;
  finishBoardBefore(turn: number): void;
  treasureExploration: TreasureExplorationFx | null;
  /** 只有换牌或收束才交还公开位，揭晓加点时保留同一张牌与同一个得印。 */
  explorationStep: ExplorationStep;
  pendingExplorations: readonly PendingExploration[];
  /** 窥探弹层(#575):null=关闭(关闭即清,无任何残留)。 */
  peek: PeekFx | null;
  /** 行军动画接管中的玩家 id(→ BoardView.skipTokenIds):React 声明式定位让位;
   *  外部移出某 id = 在途行军的取消令牌(selector 订阅在 useMarch,按 id 派发:
   *  会话作废 + 清 marchPos,#609 per-id 行军会话)——终局封场的接管收回
   *  (orchestrator→abandonMarch)与重连边界(abandonAllMarches)即走此通道。 */
  marching: ReadonlySet<string>;
  /** 右栏按播放中的实际行军段更新，落点短暂停留。 */
  marchReadout: MarchReadout | null;
  /** 落地抉择可读取本次到达，即使正文演出已经退场。 */
  marchArrival: MarchArrival | MarchTrail | null;
  pendingSupplies: readonly CapitalSupply[];
  /** 等级闪按城格累计。 */
  levelChanges: ReadonlyMap<number, number>;
  /** 到期拍短暂显示实际扣防，按城池格记录。 */
  burningPulses: ReadonlyMap<number, { id: number; actualDamage: number }>;
  seatSkills: ReadonlyMap<number, SeatSkillFx>;
  showSeatSkill(cue: SeatSkillCue): void;
  showReleasedCities(event: BankruptcyExitEvent): void;
  bankruptcyExit: {
    event: BankruptcyExitEvent;
    fallMs: number;
    settleMs: number;
    finish(): void;
  } | null;
  /** 金钱飞行归账(#764):在途铜钱集(进账方向,present 合帧后单枚下发)。 */
  cashFlies: CashFlyFx[];
  /** 实时胜局的归账、拼点和卷轴交棒。 */
  victoryPresentation: VictoryPresentation | null;
  /** 竞赛与决胜尚未宣判的各轮签面，签面、席位栏和播报共用。 */
  pendingDuels: readonly DuelSignsEvent[];

  spawnCoinRain(at: BoardAnchor): void;
  stampSeal(seal: Omit<SealFx, "id" | "lingerMs" | "aligned">): void;
  spawnJinnangLine(line: CardLine): void;
  revealPeek(ev: PeekRevealed): void;
  /** 关闭窥探弹层(#575):关闭即清,无任何残留。 */
  closePeek(): void;
  showTreasureExploration(event: TreasureExplorationEvent, aligned?: boolean): void;
  alignTreasureExploration(source: "event" | "snapshot"): void;
  dismissTreasureExploration(): void;
  /** 金圈一拍(技能施展定音,#850)。 */
  spawnPulse(at: BoardAnchor): void;
  /** 破产仪式墨渍晕开(S7)。 */
  spawnInkBlot(at: BoardAnchor): void;
  /** 破产仪式铜钱撒落(S7)。 */
  spawnCoinBurst(at: BoardAnchor, count: number): void;
  /** 金钱飞行归账(#764):下发一枚在途铜钱(进账;合并已在 present 侧完成)。 */
  spawnCashFly(
    playerId: string,
    amount: number,
    from: CashFlyEvent["from"],
    onArrival?: () => void,
    levy?: LevyPayment,
  ): void;
  /** 认领并摘除抵达的铜钱，旧回调无法再次点亮余额或触发音效。 */
  removeCashFly(id: number): CashFlyFx | undefined;
  setVictoryPresentation(presentation: VictoryPresentation | null): void;
  addMarching(id: string): void;
  removeMarching(id: string): void;
  setMarchReadout(readout: MarchReadout | null): void;
  cueAmbush(play: () => void): void;
  flashLevel(tileIndex: number): void;
  showBurningPulse(tileIndex: number, actualDamage: number): void;
  /** 易主流光(架构体检 B 批出底板):ownerChanged 时由 FxSink.announceTileChange
   *  一并下发,FxLayer 在 fx 宿主渲染 mini-svg 流光,TTL=FX.ownFlashMs 自清。 */
  pushOwnFlash(tileIndex: number, colorIndex: number | null): void;
  /** 清空全部(重开局/切屏时防陈旧特效滞留)。 */
  resetFx(): void;
}

/** 投石、冲车亮牌时交给原牌，棋子和国号同步收光。 */
export function cardSourceSeat({ strike: { frame }, publicCards }: FxState): number | null {
  if (frame !== null) {
    const focus = siegeFocus(frame, publicCards?.table.stage);
    if (focus !== null) return focus === "source" ? frame.strike.seat : null;
    return frame.stage === "source" || frame.stage === "card" ? frame.strike.seat : null;
  }
  if (
    publicCards?.enter === "root" &&
    publicCards.aim &&
    publicCards.table.kind === "jinnang" &&
    !siegeWeapon(publicCards.strike?.cardId)
  )
    return publicCards.table.root.seat;
  return null;
}

/** 在采样窗口结束或发生卡顿时读取当时的演出数量，不订阅每次状态变化。 */
export function readEffectCounts() {
  const s = useFxStore.getState();
  return {
    marching: s.marching.size,
    coinRains: s.coinRains.length,
    seals: s.seals.length,
    cashFlies: s.cashFlies.length,
    jinnangLines: s.jinnangLines.length,
    pulses: s.pulses.length,
  };
}

/** 按实际入队顺序收集回执。公开牌和决胜签面留给各自的登记时机。 */
export function queuePendingReceipts(events: readonly PresentationEvent[], firstFrame: boolean) {
  const picks: CapitalFounding[] = [];
  const supplies: CapitalSupply[] = [];
  const explorations: PendingExploration[] = [];
  const payments: PendingPayment[] = [];
  const publicCards: PublicCardsCue[] = [];
  const strikes: StrikeResult[] = [];
  const duels: DuelSignsEvent[] = [];
  for (const event of events) {
    switch (event.kind) {
      case "capitalFounded":
        picks.push(event);
        break;
      case "supplyRain":
        if (event.sound && event.sound !== "pay" && event.sound.supply)
          supplies.push(event.sound.supply);
        break;
      case "treasureExploration":
        explorations.push({ event });
        break;
      case "cityIncome":
      case "strikeResult":
        payments.push(event);
        if (event.kind === "strikeResult") strikes.push(event);
        break;
      case "cashDelta":
        if (event.sound && event.sound !== "pay") {
          if (event.sound.sellerCash) payments.push(...event.sound.sellerCash);
          if (event.sound.levy) payments.push(event.sound.levy);
        }
        break;
      case "publicCards":
        publicCards.push(event);
        break;
      case "duelSigns":
        duels.push(event);
        break;
    }
  }

  const fx = useFxStore.getState();
  const update: Partial<FxState> = {};
  if (picks.length && !(firstFrame && prefersReducedMotion())) {
    const current = fx.capitals;
    if (current) update.capitals = { ...current, pending: current.pending.concat(picks) };
    else {
      let draw = null;
      if (firstFrame && typeof document !== "undefined") {
        let finish!: () => void;
        const ready = new Promise<void>((resolve) => {
          finish = resolve;
        });
        draw = { ready, finish };
      }
      update.capitals = { pending: picks, raising: false, draw, stop: new AbortController() };
    }
  }
  if (supplies.length) update.pendingSupplies = fx.pendingSupplies.concat(supplies);
  if (explorations.length) update.pendingExplorations = fx.pendingExplorations.concat(explorations);
  if (payments.length)
    update.strike = { ...fx.strike, pending: fx.strike.pending.concat(payments) };
  if (Object.keys(update).length) useFxStore.setState(update);
  return { explorations, publicCards, strikes, duels };
}

/** 开局和清场都重新分配队列、映射和取消信号。建都与破产退场各自完成收尾。 */
function emptyFx() {
  return {
    progress: null,
    turnOpening: null,
    pendingSeatChanges: [],
    handDraws: new HandDraws(),
    cashBaselineId: 0,
    cashReceipts: new Map(),
    levyReceipts: new Map(),
    coinRains: [],
    seals: [],
    strike: { pending: [], frame: null },
    siegeResults: [],
    dismantleResults: [],
    attack: null,
    strikeAbort: new AbortController(),
    incomingReactionSeq: null,
    publicCards: null,
    pendingPublicCards: [],
    treasureExploration: null,
    explorationStep: "result",
    pendingExplorations: [],
    jinnangLines: [],
    peek: null,
    marching: new Set<string>(),
    marchReadout: null,
    marchArrival: null,
    pendingSupplies: [],
    levelChanges: new Map<number, number>(),
    burningPulses: new Map(),
    ownFlashes: [],
    pulses: [],
    seatSkills: new Map(),
    releasedCities: [],
    roofFlames: [],
    inkBlots: [],
    coinBursts: [],
    cashFlies: [],
    victoryPresentation: null,
    pendingDuels: [],
  } satisfies Partial<FxState>;
}

export const useFxStore = create<FxState>()(
  subscribeWithSelector((set, get) => ({
    ...emptyFx(),
    showTurnOpening(event) {
      set({ turnOpening: { event, display: prefersReducedMotion() ? "still" : "motion" } });
      expireAfter(() => get().retireTurnOpening(event), UI.turnOpeningMs);
    },
    retireTurnOpening(event) {
      const { turnOpening } = get();
      if (
        turnOpening?.event === event &&
        (turnOpening.display === "motion" || turnOpening.display === "still")
      )
        set({ turnOpening: { event, display: "dismissed" } });
    },
    playback: new PlaybackProgress(get, set, (changed) =>
      retireSiegeResults(set, (tile) => tile === changed),
    ),
    attacks: new AttackMotion(
      (attack) => set({ attack }),
      ({ tileIndex: tile, turn }) => {
        const sweep = CITY_STRIKE.fireSweepMs;
        const duration = sweep - fireTravelMs(sweep);
        spawnTimed(set, "roofFlames", { tile, turn, duration }, duration);
      },
    ),
    capitals: null,
    alignCapitals() {
      const { capitals, seals } = get();
      if (!capitals) return;
      capitals.draw?.finish();
      capitals.stop.abort();
      set({ capitals: null, seals: seals.filter((seal) => seal.char !== "筑") });
    },
    resetCashBaseline(alignedTurn) {
      // 摘要恢复没有新到账。吸附则沿用本回合已经按进度揭晓的收付，未收齐的守城收益仍待末城。
      if (alignedTurn === undefined) cashReveals = new CashReveals();
      const cashReceipts = new Map(
        [...get().cashReceipts].filter(([, entries]) => entries[0].turn === alignedTurn),
      );
      set({ cashBaselineId: nextId++, levyReceipts: new Map(), cashReceipts });
    },
    showLevy({ receipts, bonuses }) {
      recordSettlement("横征", receipts.size);
      set({ levyReceipts: receipts });
      for (const { skill } of bonuses) get().showSeatSkill(skill);
    },
    bankruptcyExit: null,
    showReleasedCities(event) {
      spawnTimed(set, "releasedCities", { event }, CEREMONY.settleMs);
    },

    cueHandDraw(play, coinThisBeat, beforeDrawAt) {
      // 下一次本席入手接替尚未响起的旧提示。间隔取摸牌时的追帧倍率。
      const generation = ++handDrawGeneration;
      const interval = FX.drawAfterCoinMs;
      const remaining = () => {
        const at = beforeDrawAt();
        return at === undefined ? 0 : Math.max(0, Math.ceil(at + interval - performance.now()));
      };
      const finish = () => {
        if (generation === handDrawGeneration) play();
      };
      const recheck = () => {
        if (generation !== handDrawGeneration) return;
        // 另一拨技能铜钱可能在等候中飞抵。只补一次，避免连续归账一直推迟纸声。
        const delay = remaining();
        if (delay === 0) finish();
        else expireAfter(finish, delay);
      };
      const reveal = () => {
        if (generation !== handDrawGeneration) return;
        const delay = remaining();
        if (delay === 0) return play();
        expireAfter(recheck, delay);
      };
      // 末笔守城收入已入队时，在本拍末核对铜钱声。回都补给仍待飞抵时，守城归账还在下一拍。
      const { strike, pendingSupplies } = get();
      if (
        !coinThisBeat &&
        strike.pending.some(
          (row) =>
            row.kind === "cityIncome" &&
            row.complete &&
            !pendingSupplies.some((supply) => supply.turn === row.turn),
        )
      )
        expireAfter(reveal, 0);
      else reveal();
    },

    cancelCardSounds() {
      handDrawGeneration++;
      // 开窗、吸附和重同步同时撤回待响的棋边结果。
      pendingPawn.clear();
    },

    cuePawn(sound, play) {
      const beat = get().publicCards?.pawnBeat;
      if (beat?.kind !== sound) return;
      const { progress, peakMs } = pawnSoundTiming[sound];
      const delay = Math.round(beat.at + beat.duration * progress - peakMs - performance.now());
      pendingPawn.schedule(delay, () => {
        const card = get().publicCards;
        if (card?.pawnBeat === beat && !card.reading?.signal.aborted) play();
      });
    },

    cueRestore(sound, play) {
      const { frame } = get().strike;
      if (frame === null) throw new Error("补防声缺少城况回执");
      if (frame.aligned) return play();
      // city-aid.css 中锤落、援旗抵城都在动作约四成处，扣掉录音起音到峰值的时间。
      const delay = Math.round(cardMotionMs() * 0.4) - (sound === "mend" ? 19 : 68);
      pendingRestore.schedule(delay, () => {
        if (get().strike.frame === frame) play();
      });
    },

    retireStrike() {
      pendingRestore.finish();
      set(({ strike }) => ({
        strike: { pending: strike.pending, frame: null },
      }));
    },

    yieldSiegeResults(occupied) {
      const results = get().siegeResults;
      const siegeResults = yieldStrikes(results, ({ tileIndex }) => occupied(tileIndex));
      if (siegeResults !== results) set({ siegeResults });
    },

    showStrike(frame) {
      pendingRestore.finish();
      const { attacks, publicCards } = get();
      if (siegeFocus(frame, publicCards?.table.stage) === "approach")
        attacks.launch(frame.strike, get().strike.pending);
      if (frame.stage === "shield" || frame.stage === "defense") attacks.impact(frame);
      if (frame.stage === "voided" || (frame.stage === "target" && frame.loss !== null))
        attacks.finishMiss(frame);
      const complete = frame.stage === finalStrikeFrame(frame).stage;
      if (complete) keepSiegeResults(set, frame);
      set(({ strike }) => {
        const pending = complete
          ? strike.pending.filter(
              (r) =>
                r.kind !== "strikeResult" ||
                (frame.group ? r.group !== frame.group : r.strike !== frame.strike),
            )
          : strike.pending;
        return { strike: { frame, pending } };
      });
    },

    inspectPayments(payments) {
      if (!payments.length) return [];
      get().attacks.handoff(payments, "查阅或应答");
      const { pending, income } = settlePayments(get().strike, payments);
      revealTradeSkills(payments, get().showSeatSkill);
      const { strike, pendingPublicCards, publicCards, treasureExploration } = get();
      const cards = pendingPublicCards.filter((card) => settlementSignal(card)?.aborted);
      const cue = cards.at(-1);
      const currentAim = publicCards?.aim;
      const sameCard = currentAim && cards.some((card) => card.aim?.lines === currentAim.lines);
      for (const card of cards) card.reading?.abort();
      const strikes = payments.filter((row) => row.kind === "strikeResult");
      for (const result of strikes) keepSiegeResults(set, finalStrikeFrame(result));
      const levy = payments.filter((row) => row.kind === "levy").at(-1);
      const latest = strikes.at(-1);
      const current = strike.frame;
      const aligned =
        latest &&
        (!current ||
          current.aligned ||
          strikes.some(
            (item) =>
              item.strike === current.strike || (item.group && item.group === current.group),
          ));
      if (levy) get().showLevy(levy);
      set({
        strike: {
          ...strike,
          pending,
          frame: aligned ? { ...finalStrikeFrame(latest), aligned: true } : current,
          ...(income && { income }),
        },
        pendingPublicCards: pendingPublicCards.filter((card) => !cards.includes(card)),
      });
      if (cue && !treasureExploration && (!publicCards || sameCard))
        get().showPublicCards({ ...cue, enter: null });
      const sounds: AlignedPayment[] = [];
      if (latest?.group && latest.group.rewards.length > 0) sounds.push(latest.group);
      if (income?.complete) sounds.push(income);
      return sounds;
    },

    alignStrikes(mode = "align") {
      const { strike, strikeAbort, pendingPublicCards, publicCards } = get();
      const clear = mode === "clear";
      const snap = typeof mode === "object";
      const reason = clear
        ? "重新同步"
        : snap
          ? "追帧吸附"
          : mode === "reduce" || prefersReducedMotion()
            ? "减动"
            : mode === "input"
              ? "接续操作"
              : "查阅或应答";
      if (reason !== "接续操作" && reason !== "查阅或应答") get().attacks.stop(reason);
      if (clear || snap || mode === "reduce") {
        if (get().roofFlames.length) set({ roofFlames: [] });
        get().cancelCardSounds();
        get().handDraws.clear();
      }
      // 下一席出牌或选技不打断上席仍在行军的补给。主动查阅会先对齐行军。
      const results = strike.pending
        .filter((row) => row.kind === "strikeResult")
        .filter((row) => !snap || row.turn === mode.turn);
      const latest = results.at(-1);
      const levy = strike.pending.filter((row) => row.kind === "levy").at(-1);
      const trading =
        levy !== undefined ||
        strike.pending.some((row) => row.kind === "treasureTraded" || row.kind === "sellerChange");
      const incomes = strike.pending.filter((row) => row.kind === "cityIncome");
      const last = incomes.at(-1);
      // 轮首候选不依赖余额。其他席确认选技时，交易和紧接的轮末归账仍可按次序播完。
      if (mode === "roundSkillDraft" && (trading || last?.complete)) return [];
      const cue = pendingPublicCards
        .filter((card) => card.strike !== undefined || directLevy(card.table))
        .at(-1);
      if (!clear && last && !latest && !trading && !cue && get().pendingSupplies.length > 0)
        return [];
      // 减动和吸附只跳过演出，尚未到齐的守城收益仍等末笔。
      const waiting = (mode === "reduce" || snap) && last && !last.complete ? last : null;
      const income = waiting ? incomes.filter((row) => row.complete).at(-1) : last;
      const stale =
        strike.frame !== null &&
        !strike.frame.aligned &&
        (strike.frame.loss !== null || mode === "reduce");
      if (!clear && !snap && !latest && !income && !trading && !cue && !stale) return [];
      // 横征恢复后主动查账，已确认的收付和本次反识破一起静显，续牌无需再等判词。
      if ((mode === "align" || mode === "input") && levy) {
        for (const card of [publicCards, ...pendingPublicCards]) {
          if (
            card?.table.kind === "jinnang" &&
            card.table.stage === "restored" &&
            jinnangCardOf(card.table.root.cardId).effect.kind === "levyAll"
          )
            card.reading?.abort();
        }
      }
      get().attacks.handoff(strike.pending, reason);
      // 吸附只亮本回合已确认的实扣。前一击在原截止内仍可对照，归座清空旧局。
      if (clear) {
        set({ siegeResults: [], dismantleResults: [] });
      } else {
        if (snap)
          set((s) => ({
            siegeResults: yieldStrikes(s.siegeResults, ({ turn }) => turn < mode.turn),
            dismantleResults: s.dismantleResults.filter((row) => row.turn === mode.turn),
          }));
        for (const result of results) keepSiegeResults(set, finalStrikeFrame(result));
      }
      if (mode === "input" || mode === "reduce") pendingRestore.finish();
      else pendingRestore.clear();
      strikeAbort.abort();
      // 亮牌时原牌已经出队。此刻开启减动，仍须指向同一击的公开目标，不重播入叠。
      const targetCard =
        mode === "reduce" &&
        !cue &&
        !latest &&
        strike.frame?.stage === "card" &&
        publicCards?.strike === strike.frame.strike
          ? publicCards
          : cue;
      // 守城收益与攻城终判各自留存，掷骰后跟着归账也不能复现前一张作废牌。
      const frame: StrikeFrame | null =
        clear || (snap && !mode.keepStrike) || (cue && directLevy(cue.table))
          ? null
          : targetCard?.strike &&
              (targetCard.table.stage === "waiting" ||
                confirmedFireWall(targetCard.table)?.ids.length === 0)
            ? { strike: targetCard.strike, stage: "target", loss: null, aligned: true }
            : latest
              ? { ...finalStrikeFrame(latest), aligned: true }
              : strike.frame === null
                ? null
                : { ...strike.frame, aligned: true };
      if (!clear && !snap) {
        revealTradeSkills(strike.pending, get().showSeatSkill);
        if (levy) get().showLevy(levy);
      }
      set({
        strikeAbort: new AbortController(),
        strike: {
          pending: waiting ? [waiting] : [],
          frame,
          income: clear
            ? undefined
            : waiting && strike.income?.round === waiting.round
              ? strike.income
              : income,
        },
        pendingPublicCards: pendingPublicCards.filter(
          (card) => !card.strike && !directLevy(card.table),
        ),
      });
      if (!clear && cue) get().showPublicCards({ ...cue, enter: null });
      else if (publicCards?.strike && clear) get().dismissPublicCards();
      if (clear || snap) return [];
      const payments: AlignedPayment[] = [];
      // 续选或减动时只交接未揭晓的实效，已落线的回执已由 showStrike 移出。
      if (mode === "input" || mode === "reduce") {
        for (const row of strike.pending) {
          if (row.kind !== "strikeResult") continue;
          const sound = cityAidSound(row);
          if (sound) payments.push(sound);
        }
      }
      if (
        mode === "reduce" &&
        strike.pending.some((item) => item.kind === "treasureTraded" || item.kind === "levy")
      )
        payments.push("cashTransfer");
      // 飞行中切换减动也由原结算认领，不按铜钱或收款席另发一声。
      const reward = latest?.group ?? (mode === "reduce" ? latest?.loss : null);
      if (reward && reward.rewards.length > 0) payments.push(reward);
      if (income?.complete) payments.push(income);
      return payments;
    },

    queuePublicCards(cues) {
      if (cues.length === 0) return;
      set((s) => ({ pendingPublicCards: [...s.pendingPublicCards, ...cues] }));
    },

    settlePublicCards(cues) {
      if (cues.length === 0) return;
      set((s) => {
        const remaining = s.pendingPublicCards.filter((cue) => !cues.includes(cue));
        return remaining.length === s.pendingPublicCards.length
          ? s
          : { pendingPublicCards: remaining };
      });
    },

    // 已经静读的牌叠、末段和落点继续留在原位。关掉减动后只允许新事件起动。
    freezeBoardMotion() {
      const { publicCards, marchArrival, marchReadout, seals, turnOpening } = get();
      set({
        ...(turnOpening?.display === "motion" && {
          turnOpening: { event: turnOpening.event, display: "still" },
        }),
        publicCards: publicCards && {
          ...publicCards,
          enter: null,
          aligned: true,
          pawnBeat: undefined,
        },
        seals: seals.map((seal) => ({ ...seal, aligned: true })),
        coinRains: [],
        pulses: [],
        ownFlashes: [],
        jinnangLines: [],
      });
      if (marchArrival?.stage === "arrived" && !marchArrival.aligned) {
        const aligned = { ...marchArrival, aligned: true };
        if (marchReadout === marchArrival) get().setMarchReadout(aligned);
        else set({ marchArrival: aligned });
      }
    },

    keepDismantle(cue) {
      const result = dismantleResult(cue);
      if (result) {
        spawnTimed(set, "dismantleResults", result, CITY_STRIKE.readoutMs, (s) =>
          s.dismantleResults.filter((prior) => prior.seat !== result.seat),
        );
      }
      return result;
    },

    showPublicCards(cue, snap = false) {
      // 续牌或掷骰会提前收掉返程末段，在原牌交棒时结清这一次，不延长读牌。
      pendingPawn.finish();
      const { gameId, table, enter, retire } = cue;
      const result = get().keepDismantle(cue);
      const aligned = snap || prefersReducedMotion() || cue.reading?.signal.aborted === true;
      const enterMs =
        cue.aim && enter === "root"
          ? CITY_STRIKE.card(cue.aim.nearby, cue.strike?.cardId)
          : cue.strike && enter === "response"
            ? CITY_STRIKE.responseMs
            : PUBLIC_CARDS.enterMs;
      const exitMs = PUBLIC_CARDS.exitMs;
      const shown = {
        id: nextId++,
        gameId,
        turn: cue.turn,
        table,
        enter: aligned ? null : enter,
        aligned,
        pawnBeat: aligned ? undefined : pawnBeat(cue, result),
        enterMs,
        leaving: false,
        exitMs,
        aim: cue.aim,
        verdict: cue.verdict,
        reading: cue.reading,
        strike: cue.strike,
      };
      set((s) => ({
        publicCards: shown,
        seals: withoutExplorationSeal(s),
        treasureExploration: null,
        ...(s.pendingExplorations.some((row) => row.reveal) && {
          pendingExplorations: s.pendingExplorations.filter((row) => !row.reveal),
        }),
        jinnangLines: [],
        ...(enter === "root" && { marchArrival: null, marchReadout: null }),
        pendingPublicCards: s.pendingPublicCards.filter((pending) => pending !== cue),
      }));
      // 只有已揭晓的结果开始读秒。真人换技可跨批，等选择结束再计时。
      if (!retire) return;
      const landing = !aligned && enter === "root";
      const impact = landing && cue.aim && !cue.strike ? cardImpactMs(cue.aim.nearby) : 0;
      if (impact > 0) {
        expireAfter(() => {
          if (get().publicCards === shown) set({ publicCards: { ...shown, enter: null } });
        }, impact);
      }
      if (pawnEffect(cue)?.kind === "skillSwap") return;
      // 连营没有受击城时，指示线抵达火源才揭晓空击，没有后续城损帧交接。
      const emptyFire = confirmedFireWall(table)?.ids.length === 0;
      const delay =
        emptyFire && cue.strike && !aligned
          ? (landing ? enterMs : 0) + CITY_STRIKE.line(cue.strike.nearby)
          : impact;
      expireAfter(() => get().fadePublicCards(shown.id), delay + PUBLIC_CARDS.holdMs);
    },

    fadePublicCards(id) {
      const current = get().publicCards;
      if (current?.id !== id) return;
      if (current.aligned) {
        set({ publicCards: null });
        return;
      }
      set({ publicCards: { ...current, leaving: true } });
      expireAfter(() => {
        if (get().publicCards?.id === id) set({ publicCards: null });
      }, current.exitMs);
    },

    // 新草选只能撤回更早回合的牌叠、实扣与落点。本回合的连出和当前响应仍由原演出交接。
    finishBoardBefore(turn) {
      const fx = get();
      fx.attacks.finishBefore(turn);
      const { publicCards, pendingPublicCards, strike, treasureExploration, pendingExplorations } =
        fx;
      const update: Partial<FxState> = {};
      const siegeResults = yieldStrikes(fx.siegeResults, (hit) => hit.turn < turn);
      if (siegeResults !== fx.siegeResults) update.siegeResults = siegeResults;
      if (fx.roofFlames.some((fire) => fire.turn < turn))
        update.roofFlames = fx.roofFlames.filter((fire) => fire.turn >= turn);
      if (fx.dismantleResults.some((result) => result.turn < turn))
        update.dismantleResults = fx.dismantleResults.filter((result) => result.turn >= turn);
      if (publicCards && publicCards.turn < turn) {
        publicCards.reading?.abort();
        update.publicCards = null;
        update.jinnangLines = [];
      }
      if (pendingPublicCards.some((card) => card.turn < turn))
        update.pendingPublicCards = pendingPublicCards.filter((card) => card.turn >= turn);
      if (treasureExploration && treasureExploration.turn < turn) {
        update.treasureExploration = null;
        update.seals = withoutExplorationSeal(fx);
      }
      if (pendingExplorations.some(({ event }) => event.turn < turn))
        update.pendingExplorations = pendingExplorations.filter(({ event }) => event.turn >= turn);
      const payments = strike.pending.filter(
        (row) => row.turn < turn && (row.kind === "strikeResult" || row.kind === "levy"),
      );
      const frame = strike.frame && strike.frame.strike.turn < turn ? null : strike.frame;
      if (payments.length || frame !== strike.frame) {
        const { pending } = settlePayments(strike, payments);
        update.strike = { ...strike, pending, frame };
      }
      fx.playback.alignInterception(undefined, turn - 1);
      if (fx.marchReadout && fx.marchReadout.turn < turn) update.marchReadout = null;
      if (fx.marchArrival && (fx.marchArrival.stage === "restored" || fx.marchArrival.turn < turn))
        update.marchArrival = null;
      if (Object.keys(update).length) set(update);
    },

    dismissPublicCards() {
      pendingPawn.finish();
      if (get().publicCards !== null || get().jinnangLines.length > 0)
        set({ publicCards: null, jinnangLines: [] });
    },

    stampSeal(seal) {
      const id = nextId++;
      const lingerMs = seal.char === "筑" ? FX.capitalRaiseMs : FX.sealLingerMs;
      const aligned = prefersReducedMotion();
      set((s) => ({ seals: [...s.seals, { id, lingerMs, aligned, ...seal }] }));
      expireAfter(
        () => set((s) => ({ seals: s.seals.filter((f) => f.id !== id) })),
        seal.char === "筑" ? lingerMs : FX.sealMs,
      );
    },

    showTreasureExploration(event, aligned = false) {
      if (!aligned) pendingPawn.finish();
      // 得宝先落账后发探宝判词。只撤本次探宝的得印，保留同城后续的钤印。
      const seals = withoutExplorationSeal(get());
      const seal = seals.at(-1);
      const sealId =
        !aligned &&
        event.outcome.kind === "gained" &&
        seal?.char === "得" &&
        seal.tileIndex === event.tileIndex
          ? seal.id
          : undefined;
      const id = nextId++;
      const animate = !aligned && !prefersReducedMotion();
      const reveal = animate && event.outcome.kind !== "empty";
      set({
        treasureExploration: { ...event, id, sealId, aligned },
        explorationStep: reveal ? "die" : "result",
        pendingExplorations: get().pendingExplorations.filter((item) => item.event !== event),
        seals,
        publicCards: null,
        jinnangLines: [],
      });
      const retire = () => {
        const { treasureExploration, pendingExplorations } = get();
        if (treasureExploration?.id !== id) return;
        const next = pendingExplorations[0]?.reveal;
        if (next) next();
        else set({ treasureExploration: null });
      };
      const duration = FX.treasureExplorationMs;
      const resultAt = reveal ? 2 * FX.sealSlamMs : 0;
      const readAfterPaint =
        animate && getCatchupScale() === 1 && typeof document !== "undefined" && !document.hidden;
      if (!readAfterPaint) expireAfter(retire, duration);
      const result = async () => {
        const current = get().treasureExploration;
        if (current?.id !== id) return;
        if (reveal && !current.aligned) set({ explorationStep: "result" });
        if (!readAfterPaint) return;
        // 长帧内揭晓和退场计时可能一起到期。常速先绘出判词，再用亮牌剩余时间读结果。
        if (!current.aligned && getCatchupScale() === 1) await nextFrame();
        if (get().treasureExploration?.id === id) expireAfter(retire, duration - resultAt);
      };
      if (reveal) {
        expireAfter(() => {
          const current = get().treasureExploration;
          if (current?.id === id && !current.aligned) set({ explorationStep: "points" });
        }, FX.sealSlamMs);
        expireAfter(result, resultAt);
      } else void result();
    },

    // 保留原回执的阅读时间，收束飞牌，未落下的得印不再补响。
    alignTreasureExploration(source) {
      const { treasureExploration, pendingExplorations } = get();
      if (treasureExploration === null || (treasureExploration.aligned && source === "event"))
        return;
      set({
        treasureExploration:
          source === "snapshot" ? null : { ...treasureExploration, aligned: true },
        explorationStep: "result",
        seals: withoutExplorationSeal(get()),
      });
      pendingExplorations[0]?.reveal?.();
    },

    dismissTreasureExploration() {
      if (get().treasureExploration !== null || get().pendingExplorations.length)
        set({ treasureExploration: null, pendingExplorations: [] });
    },

    showSeatSkill(cue) {
      const { seat } = cue;
      // 选择可跨批，旧牌和候选都不算交接。只让已确认的结果接替这张随机应变。
      if (cue.kind === "skillReplaced") {
        const card = get().publicCards;
        if (
          card?.table.kind === "jinnang" &&
          card.table.root.seat === seat &&
          pawnEffect(card)?.kind === "skillSwap"
        )
          set({ publicCards: { ...card, enter: null, pawnBeat: undefined, replacement: cue } });
      }
      if (cue.kind === "passiveSkill" && cue.source?.kind === "city") get().playback.passCity(cue);
      const display = (fx: SeatSkillFx) =>
        set((s) => ({ seatSkills: new Map(s.seatSkills).set(seat, fx) }));
      const current = get().seatSkills.get(seat);
      // 细水长流不排队。同一次停留只更新合计，其他技能随时接替它。
      if (current && isSalaryIncome(cue)) {
        if (isSalaryIncome(current))
          display({
            ...current,
            cash: current.cash + cue.cash,
            cashSeqs: current.cashSeqs.concat(skillCashSeqs(cue)),
          });
        return;
      }
      if (current && !isSalaryIncome(current)) {
        display({
          ...current,
          pending: [...current.pending, cue],
          cashSeqs: current.cashSeqs.concat(skillCashSeqs(cue)),
        });
        return;
      }
      // 只在本席交替技名，其他席的反馈、归账和操作都不用等。
      function show(active: SeatSkillCue, pending: readonly SeatSkillCue[]) {
        const id = nextId++;
        const source = active.kind === "passiveSkill" && active.source;
        // 失银额与渔翁得利实收可能同数，先点明本席得利，再回指失银者。
        const showingSource = !!source && source.kind !== "loss";
        const cashSeqs = [active, ...pending].flatMap(skillCashSeqs);
        display({ ...active, id, pending, showingSource, cashSeqs });
        if (source)
          expireAfter(() => {
            const shown = get().seatSkills.get(seat);
            if (shown?.id === id) display({ ...shown, showingSource: !showingSource });
          }, CITY_STRIKE.feedbackMs / 2);
        expireAfter(() => {
          const { seatSkills } = get();
          const shown = seatSkills.get(seat);
          if (shown?.id !== id) return;
          const [next, ...rest] = shown.pending;
          if (next) return show(next, rest);
          const remaining = new Map(seatSkills);
          remaining.delete(seat);
          set({ seatSkills: remaining });
        }, CITY_STRIKE.feedbackMs);
      }
      show(cue, []);
    },

    spawnPulse: (at) => spawnTimed(set, "pulses", { at }, FX.landPulseMs),
    spawnInkBlot: (at) => spawnTimed(set, "inkBlots", { at }, FX.inkBlotMs),
    spawnCoinRain: (at) =>
      spawnTimed(set, "coinRains", { at, coinScatter: supplyCoinScatter() }, FX.coinRainMs),
    spawnCoinBurst: (at, count) =>
      spawnTimed(set, "coinBursts", { at, scatter: burstCoinScatter(count) }, FX.coinBurstMs),
    spawnJinnangLine: (line) => spawnTimed(set, "jinnangLines", line, FX.jinnangLineMs),
    pushOwnFlash: (tileIndex, colorIndex) =>
      spawnTimed(set, "ownFlashes", { tileIndex, colorIndex }, FX.ownFlashMs),

    spawnCashFly(playerId, amount, from, onArrival, levy) {
      const id = nextId++;
      set((s) => ({
        cashFlies: [...s.cashFlies, { id, playerId, amount, from, onArrival, levy }],
      }));
      // 无超时自清:存活期 = CSS 飞行全程,animationend 拍走 removeCashFly
      //(时长单源 FX.cashFlyMs,内联注入动画——超时账本是第二事实源,不设)。
    },

    removeCashFly(id) {
      const fly = get().cashFlies.find((cashFly) => cashFly.id === id);
      if (fly == null) return undefined;
      set((s) => ({ cashFlies: s.cashFlies.filter((f) => f.id !== id) }));
      return fly;
    },

    setVictoryPresentation(presentation) {
      set({ victoryPresentation: presentation, pendingDuels: [] });
    },

    revealPeek(ev) {
      set({ peek: { ...ev, id: nextId++ } });
    },

    closePeek() {
      set({ peek: null });
    },

    addMarching(id) {
      // 同一棋子换了行军会话也要通知订阅者重新读取锚点。
      set(({ marching }) => ({ marching: new Set(marching).add(id) }));
    },

    removeMarching(id) {
      set((s) => {
        if (!s.marching.has(id)) return {};
        const next = new Set(s.marching);
        next.delete(id);
        return { marching: next };
      });
    },

    setMarchReadout(readout) {
      if (readout?.stage !== "arrived") {
        set({ marchReadout: readout, ...(readout !== null && { marchArrival: null }) });
        return;
      }
      const arrival =
        readout.aligned || prefersReducedMotion()
          ? { ...readout, aligned: true }
          : readout.interceptedBy || readout.capitalHalt
            ? {
                ...readout,
                stopBeat: {
                  at: performance.now(),
                  duration: readout.interceptedBy ? cardMotionMs() : MARCH.flagMs,
                },
              }
            : readout;
      set({ marchReadout: arrival, marchArrival: arrival });
      expireAfter(() => {
        if (get().marchReadout === arrival) set({ marchReadout: null });
      }, FX.marchArrivalMs);
    },

    cueAmbush(play) {
      const { marchArrival } = get();
      if (
        marchArrival?.stage !== "arrived" ||
        !marchArrival.interceptedBy ||
        !marchArrival.stopBeat
      )
        throw new Error("交枪声缺少实际拦停的动作");
      // 与 jinnang-motion.css 的 blade-block 同拍。换回合、减动或校准后不补旧声。
      const { at, duration } = marchArrival.stopBeat;
      expireAfter(
        () => {
          if (get().marchArrival === marchArrival && performance.now() < at + duration) play();
        },
        Math.round(at + duration * 0.34 - performance.now()),
      );
    },

    flashLevel(tileIndex) {
      set(({ levelChanges }) => ({
        levelChanges: new Map(levelChanges).set(tileIndex, (levelChanges.get(tileIndex) ?? 0) + 1),
      }));
    },

    showBurningPulse(tileIndex, actualDamage) {
      recordBurning(tileIndex);
      const id = nextId++;
      set((s) => ({
        burningPulses: new Map(s.burningPulses).set(tileIndex, { id, actualDamage }),
      }));
      expireAfter(() => {
        set((s) => {
          if (s.burningPulses.get(tileIndex)?.id !== id) return s;
          const burningPulses = new Map(s.burningPulses);
          burningPulses.delete(tileIndex);
          return { burningPulses };
        });
      }, FX.burningPulseMs);
    },

    resetFx() {
      cashReveals = new CashReveals();
      get().playback.reset();
      get().attacks.stop("重新同步");
      get().alignCapitals();
      for (const timer of expiryTimers) clearTimeout(timer);
      expiryTimers.clear();
      pendingPawn.clear();
      pendingRestore.clear();
      get().bankruptcyExit?.finish();
      get().strikeAbort.abort();
      set(emptyFx());
    },
  })),
);

let cashReveals = new CashReveals();

/** 在挂好本批进度和在途款后才认领实收。首帧已经可见的变卖等也在此交接。 */
export function queueCashReveals(...batch: Parameters<CashReveals["queue"]>) {
  cashReveals.queue(...batch);
  revealCash(useFxStore.getState());
}

function revealCash(state: FxState) {
  const {
    progress,
    strike: playback,
    pendingSeatChanges: changes,
    pendingSupplies: supplies,
    cashReceipts,
  } = state;
  const next = cashReveals.reveal({ progress, playback, changes, supplies }, cashReceipts);
  if (next === cashReceipts) return;
  useFxStore.setState({ cashReceipts: next });
  for (const [seat, entry] of next) {
    const prior = cashReceipts.get(seat);
    if (entry === prior) continue;
    const arrivals = new Set(entry.filter((item) => !prior?.includes(item)));
    expireAfter(() => {
      const { cashReceipts } = useFxStore.getState();
      const active = cashReceipts.get(seat);
      if (!active) return;
      const visible = active.filter((item) => !arrivals.has(item));
      if (visible.length === active.length) return;
      const rest = new Map(cashReceipts);
      if (visible.length) rest.set(seat, visible);
      else rest.delete(seat);
      useFxStore.setState({ cashReceipts: rest });
    }, CASH_FEEDBACK_MS);
  }
}

/** 主动查阅会复制末帧，归账只认首次付清的单城或整组回执。 */
function paidStrike(frame: StrikeFrame | null) {
  return frame?.stage === "paid" ? (frame.group ?? frame.loss) : null;
}

useFxStore.subscribe((state, previous) => {
  if (state.strike !== previous.strike) {
    const { frame, income } = state.strike;
    if (income && income !== previous.strike.income)
      recordSettlement("守城", income.rewards.length);
    const paid = paidStrike(frame);
    if (paid && paid !== paidStrike(previous.strike.frame))
      recordSettlement("城伤", paid.rewards.length);
  }
  if (
    state.progress !== previous.progress ||
    state.strike !== previous.strike ||
    state.pendingSeatChanges !== previous.pendingSeatChanges ||
    state.pendingSupplies !== previous.pendingSupplies
  )
    revealCash(state);
});
