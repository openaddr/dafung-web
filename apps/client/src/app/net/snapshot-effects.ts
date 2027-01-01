// 单机和联机共用事件批演出队列。局面由控制器水合或折叠后，事件批按到达序提取一次。
// 行军锚只看折叠前的棋子位置，演出坐标在提取时定格。断线时收回旧队列，恢复摘要不补播。
//
// 落后即校准(#610,ADR-0029 不变量③):产出快于播放时 fxQueue 无界堆积——判档挂
// fxQueue 出队点(present 前),混合尺(主尺=未消费批数,辅尺=批龄)分类:浅积压追帧
// (scStage 时长除法加速,演出仍在),连续 N 批超线吸附(整块跳过未播 +
// abandonAllMarches 清会话,棋子由声明式终态落位)。观感全静默,诊断面 =
// console.debug + __dafung.fxCatchup。
import type { GameEvent } from "@dafung/core/engine/game-events";
import type {
  SeatSnapshot,
  SeatReaction,
  SeatPresentationState,
} from "@dafung/core/protocol/seat-record";
import { getAudio, type PlaybackStopMode } from "@app/fx/audio";
import { alignPassedCities, marchAfter, MarchChoreography } from "@app/fx/march-choreography";
import { currentMarchBonuses } from "@app/fx/march-bonuses";
import type {
  CapitalSupply,
  DuelSignsEvent,
  MarchInspection,
  MarchReadout,
  PresentationEvent,
  SeatChange,
  TreasureExplorationEvent,
  TurnOpeningEvent,
} from "@app/fx/presentation";
import { inspectedPayments, type StrikeAlignment } from "@app/fx/settlement-reading";
import { duelTies, PublicActions } from "@app/fx/public-actions";
import { queueCashReveals, queuePendingReceipts, useFxStore } from "@app/fx/fxStore";
import { pawnEffect, type PublicCardsCue } from "@app/fx/public-cards";
import { prefersReducedMotion } from "@app/hooks/use-media-query";
import { createEngineSink } from "@app/fx/sinks";
import { anchorMarches, createExtractCursors, extractBatchEvents } from "@app/fx/event-extract";
import { abandonAllMarches, abandonMarch, hasMarchTurn, isMarching } from "@app/fx/useMarch";
import {
  dismissInFlightPresentation,
  finishPresentation,
  present,
  type BoardPlayback,
} from "@app/fx/orchestrator";
import { holdReadout, setCatchupScale } from "@app/fx/timings";
import { isSnapPinned, LagCalibrator } from "@app/fx/catchup";
import { useNetStore } from "@app/store/netStore";

/** 攻城末牌在命中后可以与同回合的自动掷骰交叠。 */
function pendingHit(hit: PresentationEvent | undefined) {
  if (hit?.kind !== "strikeResult" || hit.loss === null) return null;
  const { origin } = hit.loss;
  // 火烧连营须等逐城结论和合计奖励。单城命中后，易主和飞钱仍可伴随行军。
  if (origin !== "jinnang" && origin !== "fireBlast") return null;
  let release!: () => void;
  const ready = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { hit, ready, release };
}

/** 待播块:play() 入队的表现单元(一批 = 一块)。 */
interface QueuedChunk {
  readonly turn: number;
  readonly settlementTurn: number | undefined;
  /** 非零时队列还在播合批中的较早回合。 */
  lastTurnStart: number;
  /** 入队时刻(校准辅尺基准:批龄 = 出队时刻 − 本值)。 */
  readonly enqueuedAt: number;
  readonly events: PresentationEvent[];
  /** 仅交接尚未播放的回执，不能重新揭晓已过期的探宝。 */
  nextEvent: number;
  readonly boardPlayback: BoardPlayback;
  readonly publicCards: readonly PublicCardsCue[];
  readonly marches: MarchChoreography;
  readonly strikeSignal: AbortSignal;
  readonly impact: ReturnType<typeof pendingHit>;
}

const nowMs = (): number => performance.now();

/** 终局仍按拍揭晓回都恢复和到期燃烧。只有回到零防都城的恢复回执会清空伤害榜。 */
function keepForVictory(event: PresentationEvent): boolean {
  if (!event.strike) return true;
  if (event.kind !== "strikeResult" || event.loss === null) return false;
  return (
    event.loss.origin === "burning" ||
    (event.loss.origin === "restore" && event.loss.rankingCleared)
  );
}

export class SnapshotEffects {
  readonly publicActions = new PublicActions();

  /** 各段行军和结算按到达顺序交接。同回合的攻城命中后，行军可以先走。 */
  private fxQueue: Promise<void> = Promise.resolve();
  /** 到达序入队游标:最近一次入队(或确认纯状态跳过)的批——一条 events 消息只
   *  入队一次的去重锚。 */
  private enqueuedBatchSeq = 0;
  /** 落后即校准判据(#610):出队点观察混合尺定档。 */
  private readonly calibrator = new LagCalibrator();
  /** 在播和待播块。恢复时清空，旧回调只认原块身份。落后度主尺的在队项 =
   *  本集合大小,与「到达未入队 surplus(eventBatchSeq − enqueuedBatchSeq)」
   *  合成未消费批数——纯状态批(无表现档)入队游标照推进、不进集合,不计入落后
   *  (无可播之物,不算积压)。 */
  private readonly queued = new Set<QueuedChunk>();
  private readonly alignedSupplies = new WeakSet<CapitalSupply>();
  private readonly alignedExplorations = new WeakSet<TreasureExplorationEvent>();
  private readonly alignedOpenings = new WeakSet<TurnOpeningEvent>();
  /** 表现事件已带定格锚点（ADR-0029），sink 不依赖引擎。 */
  private readonly fxSink = createEngineSink();
  private publicCardsTiming = { readUntil: 0 };
  private cueGameId: string | null = null;
  private cursors = createExtractCursors();
  /** 队列排空时记录诊断时间线的忙闲变化。 */
  private readonly onIdle: (() => void) | null;

  constructor(
    private readonly getPresentationState: () => SeatPresentationState,
    private readonly getSelfSeat: () => number | null,
    onIdle?: () => void,
    private readonly onPlaybackError?: (gameId: string, message: string) => void,
  ) {
    this.onIdle = onIdle ?? null;
  }

  /** 表现队列是否仍在播放(快照数据已落地,但骰子/行军/横幅未完)。 */
  get playing(): boolean {
    return this.queued.size > 0;
  }

  /** 出牌决策可以先于上席行军。只提前交接本次开场，托管或已越过的旧回合不补报。 */
  alignTurnOpening(turn: number, silent: boolean): void {
    // 轮中交给托管后改读回合方。保留交棒记录，避免回合旗退回还在行军的上一席。
    const { turnOpening } = useFxStore.getState();
    if (silent && turnOpening && turnOpening.display !== "muted")
      useFxStore.setState({ turnOpening: { event: turnOpening.event, display: "muted" } });
    for (const chunk of this.queued) {
      for (let i = chunk.nextEvent; i < chunk.events.length; i++) {
        const cue = chunk.events[i];
        if (cue.kind !== "turnOpening" || this.alignedOpenings.has(cue)) continue;
        this.alignedOpenings.add(cue);
        if (silent || cue.turn !== turn || isSnapPinned()) continue;
        // 授权先交棒。公开进度留给原队列，不能提前揭晓上一席的结算。
        void present([{ ...cue, progress: undefined }], this.fxSink, {
          isCurrent: () => this.queued.has(chunk),
          openingAuthorized: true,
        }).catch((error: unknown) => this.playbackFailed(chunk, cue.gameId, cue.kind, error));
      }
    }
  }

  /** 成交补牌已经可打时，同笔货款也须交割。其余交易与轮末收入仍按原顺序归账。 */
  alignTradeDraw(seat: number): void {
    const { pending } = useFxStore.getState().strike;
    if (!pending.some((row) => row.kind === "treasureTraded" && row.sellerSeat === seat)) return;
    for (const { actions } of this.publicActions.store.getState()) {
      for (const action of actions) {
        const { draw, trade } = action;
        if (draw?.origin !== "trend-trade" || draw.count === 0 || !draw.seats.includes(seat))
          continue;
        if (pending.some((row) => row.kind === "treasureTraded" && row.payment === trade?.payment))
          this.alignStrikes({ payments: inspectedPayments(action, pending) });
      }
    }
  }

  /** 限时应答或本席已开始操作。只交还当前和排队的退场，不影响结算与判胜。 */
  dismissBankruptcyExits(): void {
    for (const chunk of this.queued) {
      for (const event of chunk.events) {
        if (event.kind === "bankruptCeremony") this.fxSink.discardBankruptcy(event);
      }
    }
  }

  /** 立即对齐的实收也由本队列按原结算身份合响，摸牌沿用同一拍。 */
  alignStrikes(mode: StrikeAlignment): void {
    const fx = useFxStore.getState();
    if (
      mode === "reduce" ||
      ((mode === "align" || mode === "input") &&
        fx.strike.pending.some((row) => row.kind === "levy"))
    )
      this.publicCardsTiming.readUntil = 0;
    const sounds =
      typeof mode === "object" ? fx.inspectPayments(mode.payments) : fx.alignStrikes(mode);
    const coins: (() => void)[] = [];
    let group;
    for (const payment of sounds) {
      if (typeof payment === "string") this.fxSink.playSound(payment);
      else {
        coins.push(this.fxSink.deferStrikeCoin(payment));
        if (mode === "input" && "cities" in payment) group = payment;
      }
    }
    // 同拍交接的轮末收益与连营合计仍由归账出口合响。
    const settle = () => {
      for (const coin of coins) coin();
    };
    if (group) fx.attacks.afterHit(group, settle);
    else settle();
  }

  /** 本席开始选牌。按实际回合截断沙盘演出，不能只撤下当前一张，或清空含新回合的整批。 */
  finishPreviousTurn(turn: number): void {
    // 首回合没有上一手。建都和起手摸牌也在首次 turnStarted 之前，按开局流程交接。
    if (turn === 1) return;
    for (const chunk of this.queued) {
      const start = chunk.turn < turn ? chunk.events.length : chunk.lastTurnStart;
      if (start <= chunk.boardPlayback.start) continue;
      chunk.boardPlayback.start = start;
      chunk.boardPlayback.stop.abort();
      chunk.boardPlayback.stop = new AbortController();
      this.publicCardsTiming.readUntil = 0;
    }
    // 出牌阶段尚未掷骰，在途的都是先前回合。只交还棋子，补给和交易仍等铜钱抵达。
    const fx = useFxStore.getState();
    for (const id of fx.marching) abandonMarch(id, turn - 1);
    alignPassedCities(turn - 1);
    if (fx.publicCards && fx.publicCards.turn < turn) this.publicCardsTiming.readUntil = 0;
    fx.finishBoardBefore(turn);
  }

  /** 新窗无需等旧链演完。只交还已收到终判的原计和它自己的实扣。 */
  private finishCounters(): void {
    const fx = useFxStore.getState();
    const verdicts = fx.pendingPublicCards.filter((card) => card.verdict);
    const current = fx.publicCards;
    if (current?.verdict) {
      current.reading!.abort();
      this.publicCardsTiming.readUntil = 0;
      fx.dismissPublicCards();
    }
    if (!verdicts.length) return;
    for (const card of verdicts) card.reading!.abort();
    for (const group of this.publicActions.store.getState()) {
      for (const action of group.actions) {
        const { verdict } = action;
        if (!verdict || !verdicts.some((card) => card.verdict === verdict.event)) continue;
        const payments = inspectedPayments(action, useFxStore.getState().strike.pending);
        if (payments.length) this.alignStrikes({ payments });
      }
    }
    fx.settlePublicCards(
      fx.pendingPublicCards.filter((card) => verdicts.some((end) => end.reading === card.reading)),
    );
  }

  /** 上一席可能仍在行军。提前读过的判词与得印不能在队列轮到时再播。 */
  alignTreasureExploration(source: "event" | "snapshot"): void {
    const fx = useFxStore.getState();
    // 正在等上一张识破判词的探宝已过队列游标，但还没亮牌。连同已到位的连探一起交还。
    let pending = fx.pendingExplorations.at(-1)?.event;
    for (const chunk of this.queued) {
      for (
        let i = Math.max(chunk.nextEvent, chunk.boardPlayback.start);
        i < chunk.events.length;
        i++
      ) {
        const event = chunk.events[i];
        if (event.kind === "publicCards") pending = undefined;
        if (event.kind !== "treasureExploration" || this.alignedExplorations.has(event)) continue;
        pending = event;
      }
    }
    if (fx.pendingExplorations.length > 0) {
      for (const { event } of fx.pendingExplorations) this.alignedExplorations.add(event);
      useFxStore.setState({ pendingExplorations: [] });
    }
    if (source === "event" && pending && pending.outcome !== fx.treasureExploration?.outcome)
      fx.showTreasureExploration(pending, true);
    else fx.alignTreasureExploration(source);
  }

  /** 棋子可能已落位，补给铜钱仍在途中。需要核账的操作一起交还。 */
  alignMarch(seat: number, turn?: number, tradeTurn?: number): void {
    this.alignSupplies(seat, turn);
    this.alignMarchPosition(seat, turn, tradeTurn);
  }

  /** 同拍交还棋子和触区，保留已走路径的最后一条公开读数。 */
  alignMarchPosition(seat: number, turn?: number, tradeTurn?: number): void {
    const { id } = this.getPresentationState().players[seat];
    if (!isMarching(id) || (turn !== undefined && !hasMarchTurn(id, turn))) return;
    alignPassedCities(turn, seat);
    let latest: MarchReadout | null = null;
    for (const chunk of this.queued) {
      const stop = chunk.marches.align(chunk.events, seat, turn, tradeTurn);
      if (stop) latest = stop;
    }
    useFxStore
      .getState()
      .setMarchReadout(latest?.stage === "arrived" ? { ...latest, aligned: true } : latest);
    useFxStore.getState().playback.alignInterception(seat, turn);
    abandonMarch(id, turn);
  }

  /** 回前台时以最新已确认的暂驻或落位为准，也包括还没走完的路段。 */
  latestMarch(): MarchReadout | null {
    const { marchReadout, marchArrival } = useFxStore.getState();
    let latest = marchReadout ?? (marchArrival?.stage === "arrived" ? marchArrival : null);
    for (const chunk of this.queued) {
      for (const event of chunk.events.slice(chunk.boardPlayback.start))
        latest = marchAfter(latest, event);
    }
    return latest;
  }

  /** 落地操作只交接相关席位的补给，主动查阅时交接全部。 */
  alignSupplies(seat?: number, turn?: number): void {
    const pending = useFxStore
      .getState()
      .pendingSupplies.filter(
        (supply) =>
          (seat === undefined || supply.seat === seat) &&
          (turn === undefined || supply.turn === turn),
      );
    if (pending.length === 0) return;
    for (const supply of pending) this.alignedSupplies.add(supply);
    this.fxSink.discardSupplies(pending);
  }

  /** 起签印(#188 第 1 步):本端人类座位进入 Roll 等待态时,在行军者脚下钤「签」印——
   *  服务器 ~1s 后自动起摇,骰子/行军经事件批正常播出(单机 autoRoll 同款表现,
   *  复用 sealStamped 印章通道,不新增事件类型)。纯表现,无同步语义。
   *  到达同步点定格城格(ADR-0029/#608)，sink 侧零引擎读取。 */
  qiqian(seat: number, turn: number): void {
    const state = this.getPresentationState();
    const tileIndex = state.players[seat].position;
    // 本次出牌直接转入掷骰，石印留给同回合的回旋落印。下一实际回合照常起签。
    const imperialSeal = Array.from(this.queued).some((chunk) =>
      chunk.publicCards.some((cue) => cue.turn === turn && pawnEffect(cue)?.kind === "extraTurn"),
    );
    this.fxSink.stampSeal({
      kind: "sealStamped",
      tileIndex,
      char: "签",
      sound: imperialSeal ? null : undefined,
    });
  }

  /** 断线、前后台切换和离局时对齐到达序，收回旧演出并重新观察积压。 */
  dropStalledBatch(): void {
    this.cancelQueuedPlayback();
    // 窥探只授权本次事件，归座摘要和恢复前台都不能重新打开旧手牌。
    useFxStore.getState().closePeek();
    useFxStore.getState().resetCashBaseline();
    abandonAllMarches("stalled");
    this.enqueuedBatchSeq = useNetStore.getState().eventBatchSeq;
    this.calibrator.reset();
    setCatchupScale(1);
  }

  /** 重连成功边界(#388,ADR-0020 决策 4):整房摘要水合前清空事件面——netStore 暂存批
   *  与到达计数归零,本器入队游标同步归零;断线前的一切批不再参与演出,重连后旧批也
   *  不会因 seq 撞号被跳过或被当新批消费。在途行军会话与待播块一并作废(同
   *  dropStalledBatch)。状态唯一来源 = 紧随其后的整房摘要。
   *  与 dropStalledBatch(断线边界,游标对齐作废)成对使用:closed 时对齐、open 时归零。 */
  resetEventFace(reason: "reset" | "reconnect" = "reset"): void {
    this.cancelQueuedPlayback();
    abandonAllMarches(reason);
    this.cursors.marchBonuses = null;
    this.enqueuedBatchSeq = 0;
    this.calibrator.reset();
    setCatchupScale(1);
    useNetStore.getState().resetEventFace();
  }

  /** 换图时收回旧棋盘上的演出，保留到达序和追帧判据。 */
  voidQueuedForBoardSwap(): void {
    this.cancelQueuedPlayback();
    this.cursors = createExtractCursors();
  }

  /** 旧行军可能仍在等渲染帧。恢复后的第一批直接开播，旧块不能再结算或计入积压。 */
  private detachQueue(): QueuedChunk[] {
    const queued = Array.from(this.queued);
    for (const chunk of queued) chunk.impact?.release();
    this.queued.clear();
    this.fxQueue = Promise.resolve();
    this.publicCardsTiming = { readUntil: 0 };
    if (useFxStore.getState().pendingExplorations.length > 0)
      useFxStore.setState({ pendingExplorations: [] });
    if (useFxStore.getState().pendingDuels.length > 0) useFxStore.setState({ pendingDuels: [] });
    useFxStore.getState().settlePublicCards(queued.flatMap((chunk) => chunk.publicCards));
    return queued;
  }

  private cancelQueuedPlayback(soundExit: PlaybackStopMode = "immediate"): void {
    this.detachQueue();
    if (useFxStore.getState().releasedCities.length) useFxStore.setState({ releasedCities: [] });
    this.cursors.cityRewards.clear();
    this.cursors.cityIncome = null;
    this.cursors.strike = null;
    dismissInFlightPresentation();
    const fx = useFxStore.getState();
    this.fxSink.discardCashFlights();
    getAudio().stop("all", soundExit);
    fx.setVictoryPresentation(null);
  }

  /** 并行仅发生在同一回合。队首仍属旧回合时，末回合一定尚未开播。 */
  private retainVictoryTurn(turn: number): PresentationEvent[] {
    const queue = Array.from(this.queued);
    const head = queue[0];
    if (!head || (head.turn === turn && head.lastTurnStart === 0)) {
      // 一般回合的补给可以独立于行军队列飞行。
      const stale = useFxStore.getState().pendingSupplies.filter((supply) => supply.turn !== turn);
      if (stale.length > 0) this.fxSink.discardSupplies(stale);
      return [];
    }
    // 保留已提取的坐标与归账身份。为操作提前交还的行军和城况不能再挂回队列。
    const retained = queue.flatMap((chunk) => {
      if (chunk.turn !== turn) return [];
      const start = Math.max(chunk.lastTurnStart, chunk.boardPlayback.start);
      return chunk.events.slice(start).filter((event) => {
        // 平局后已用新响应窗亮过下一轮原骰，不重播上一轮。
        if (event.kind === "duelSigns" && event.contest === null) return false;
        if (chunk.marches.alignedEvent(event)) return false;
        if (
          event.kind === "supplyRain" &&
          event.sound &&
          event.sound !== "pay" &&
          event.sound.supply
        )
          return !this.alignedSupplies.has(event.sound.supply);
        return !chunk.strikeSignal.aborted || (!event.strike && event.kind !== "cityIncome");
      });
    });
    this.cancelQueuedPlayback("fade");
    abandonAllMarches("victory");
    return retained;
  }

  private stageVictory(
    gameId: string,
    presentation: PresentationEvent[],
    pendingDuels: readonly DuelSignsEvent[],
  ) {
    const firstVictory = pendingDuels.find((duel) => duel.contest === null);
    const pending = { phase: "prelude", gameId, hasDuel: firstVictory !== undefined } as const;
    const scroll = () => {
      // 先收回上一拍的余音和未触发的回调，再为画卷登记一次鼓声和落印短号。
      const audio = getAudio();
      audio.stop("presentation", "fade");
      return {
        phase: "scroll",
        gameId,
        playDrum: audio.defer("victoryDrum"),
        playTheme: audio.defer("victory"),
      } as const;
    };
    const cutoff = firstVictory ? presentation.indexOf(firstVictory) : presentation.length;
    const prelude = presentation.slice(0, cutoff);
    useFxStore.setState({ victoryPresentation: pending, pendingDuels });
    return { pending, scroll, prelude, duels: presentation.slice(cutoff) };
  }

  /** 直译最新事件批，以更新前的位置确定本批行军的起点。 */
  play(
    prePositions: ReadonlyArray<number | null>,
    previousInspection: MarchInspection | null = null,
    previousReaction: Pick<SeatReaction, "seq" | "view"> | null = null,
    previousSeat: SeatSnapshot | null = null,
  ): void {
    const net = useNetStore.getState();
    if (net.lastEvents == null || net.eventBatchSeq === this.enqueuedBatchSeq) return;
    this.enqueuedBatchSeq = net.eventBatchSeq;
    const state = this.getPresentationState();
    const { gameId } = state;
    if (this.cueGameId !== gameId) {
      this.cueGameId = gameId;
      this.cursors = createExtractCursors();
    }
    const events: GameEvent[] = net.lastEvents;
    // 归座可能落在任一抉择。只从批前的同回合记录接回尚未用于掷骰的加成。
    if (
      previousSeat !== null &&
      previousSeat.turnNumber === events[0]?.turn &&
      this.cursors.marchBonuses?.turn !== previousSeat.turnNumber
    ) {
      const sources = currentMarchBonuses(previousSeat, "pending");
      if (sources.length > 0)
        this.cursors.marchBonuses = { turn: previousSeat.turnNumber, sources };
    }
    const victory = events.find((event) => event.kind === "gameOver");
    if (victory?.reason === "aborted") {
      this.cancelQueuedPlayback();
      finishPresentation();
      abandonAllMarches("aborted");
      this.publicActions.accept(state, events);
      return;
    }
    // 亮牌或回都补给可能仍在排队。开窗或判胜到达即撤下旧提示，结算声照常随画面交接。
    if (victory || events.some(({ kind }) => kind === "reactionOpened"))
      useFxStore.getState().cancelCardSounds();
    // 提取与行军锚定同步完成(anchorMarches 须先于 React 渲染终态,否则棋子闪现终点
    // 再被拽回);行军 keyframes 随表现事件直传 sink(不变量①提取即定格,播放零引擎
    // 读取)——后续座位局面变化也不影响在途序列,合并批多段行军各播各段。
    const selfSeat = this.getSelfSeat();
    const priorView = previousReaction?.view;
    const extracted = extractBatchEvents(
      {
        gameId,
        board: state.board,
        players: state.players,
        previousPlayers: previousSeat?.players,
        previousTurn: previousSeat,
      },
      events,
      prePositions,
      selfSeat,
      this.cursors,
      previousInspection,
      previousReaction,
      useFxStore.getState().strike.pending,
      priorView?.kind === "pindian" && priorView.preview.kind !== "treasure"
        ? duelTies(
            this.publicActions.store.getState(),
            events[0].turn,
            priorView.preview.kind === "contest" ? priorView.preview.name : null,
          )
        : [],
    );
    // 终局只是同一实际回合的下一批。保留已入队的行军和归账，画卷挂载时再封场。
    const backlog = this.queued.size + 1;
    const received = victory ? extracted.slice(this.cursors.lastTurnStart) : extracted;
    const presentation = victory
      ? this.retainVictoryTurn(victory.turn).concat(received).filter(keepForVictory)
      : received;
    const strikeSignal = useFxStore.getState().strikeAbort.signal;
    const receipts = queuePendingReceipts(presentation, previousSeat === null);
    // 普通批原样入队，终局只关联本批末回合的攻城，不能带入旧批或漏掉被裁的回执。
    const results = victory
      ? received.filter((row) => row.kind === "strikeResult")
      : receipts.strikes;
    const changes: SeatChange[] = [];
    const previousActions = this.publicActions.store.getState();
    this.publicActions.accept(state, events, results, {
      cues: extracted,
      starts: this.cursors.cueStarts,
      trades: this.cursors.trades,
      skillIncomes: this.cursors.skillIncomes,
      changes,
      previous: previousSeat,
    });
    // 合批时按实扣同步校准未查看牌位。入手提示和纸声由播放器交接。
    const { handDraws } = useFxStore.getState();
    if (victory) handDraws.clear();
    else if (selfSeat !== null && !prefersReducedMotion()) handDraws.prepare(selfSeat, changes);
    // 公开行动按整批下标写回进度后，再查实际入队的首拍。
    useFxStore.getState().playback.queue(presentation, changes, this.playing);
    if (previousSeat)
      queueCashReveals(
        previousActions,
        this.publicActions.store.getState(),
        state.players,
        previousSeat.targetNetWorth,
      );
    if (victory === undefined && presentation.length === 0) return;
    const { explorations, duels } = receipts;
    const first = presentation[0];
    const finale = victory ? this.stageVictory(gameId, presentation, duels) : null;
    const previous = Array.from(this.queued).at(-1);
    // 只与紧邻的同席同回合掷骰交叠，不能越过尚在排队的亮牌、应答或结算。
    const overlap =
      finale === null &&
      previous &&
      !previous.strikeSignal.aborted &&
      previous.impact &&
      first?.kind === "diceRolled" &&
      first.march?.turn === previous.impact.hit.turn &&
      first.march.seat === previous.impact.hit.strike.seat
        ? previous.impact
        : null;
    const chunk: QueuedChunk = {
      turn: events.at(-1)!.turn,
      settlementTurn: events.find(
        (event) =>
          (event.kind === "trendContestChanged" && event.contest?.phase === "finished") ||
          (event.kind === "reactionOpened" &&
            event.view.kind === "pindian" &&
            event.view.preview.kind !== "treasure"),
      )?.turn,
      lastTurnStart: this.cursors.lastTurnStart,
      enqueuedAt: nowMs(),
      events: presentation,
      nextEvent: 0,
      boardPlayback: { start: 0, stop: new AbortController() },
      marches: new MarchChoreography(this.fxSink),
      strikeSignal,
      impact: pendingHit(presentation.at(-1)),
      publicCards: finale === null ? receipts.publicCards : [],
    };
    this.queued.add(chunk);
    const fx = useFxStore.getState();
    fx.queuePublicCards(chunk.publicCards);
    const lastWindow = events
      .filter((e) => e.kind === "reactionOpened" || (e.kind === "reactionAnswered" && e.spentCards))
      .at(-1);
    if (lastWindow?.kind === "reactionOpened") this.finishCounters();
    // 后一轮原骰已随活窗亮出，之前的平局留在签下，不让演出盖住应答。
    if (finale === null && duels.length && lastWindow?.kind !== "reactionOpened")
      useFxStore.setState({ pendingDuels: fx.pendingDuels.concat(duels) });
    const settle = () => {
      if (!this.queued.delete(chunk)) return;
      // 提前交还的攻城可能跳过了命中拍。
      chunk.impact?.release();
      const fx = useFxStore.getState();
      fx.settlePublicCards(chunk.publicCards);
      if (duels.length && fx.pendingDuels.length)
        useFxStore.setState({
          pendingDuels: fx.pendingDuels.filter((row) => !duels.includes(row)),
        });
      // 只清退本批原行，连探中延后揭晓的回执已换成带 reveal 的新行。
      if (explorations.length && fx.pendingExplorations.length)
        useFxStore.setState({
          pendingExplorations: fx.pendingExplorations.filter((row) => !explorations.includes(row)),
        });
      if (finale !== null && fx.victoryPresentation === finale.pending)
        fx.setVictoryPresentation(finale.scroll());
      if (!this.playing) {
        // 新的出牌授权可先于下一批出队交棒，不能沿用队尾的追帧倍率。
        setCatchupScale(1);
        useFxStore.getState().playback.drain();
        this.onIdle?.();
      }
    };
    const prior = this.fxQueue;
    this.fxQueue = (overlap ? overlap.ready : prior)
      .then(async () => {
        if (finale === null) {
          await this.dequeueChunk(chunk, overlap ? prior : undefined);
        } else if (this.queued.has(chunk)) {
          const lag = this.calibrator.observe({
            gapBatches: backlog,
            waitMs: nowMs() - chunk.enqueuedAt,
          });
          if (isSnapPinned() || lag.tier === "snap") {
            this.cancelQueuedPlayback();
            abandonAllMarches("snap");
            return;
          }
          // 前序按权威末笔合计归账，返回即接判胜，不等待数字滚动。
          setCatchupScale(lag.runtimeScale);
          const isCurrent = () =>
            this.queued.has(chunk) && useFxStore.getState().victoryPresentation === finale.pending;
          // 拒售后判胜可以单独到达。上一批刚亮出的本回合拦停仍沿用原读牌时刻。
          const card = useFxStore.getState().publicCards?.table;
          if (card?.stage === "stopped" && card.turn === chunk.turn) {
            const beat = holdReadout(this.publicCardsTiming.readUntil - nowMs(), strikeSignal);
            if (beat) await beat;
            if (!isCurrent()) return;
          }
          const options = {
            isCurrent,
            forVictory: true,
            // 前序和决胜是同一批筛选后的连续两段，第二段从前序结束处接着计数。
            onEvent: () => {
              chunk.nextEvent++;
            },
            marches: chunk.marches,
            alignedSupplies: this.alignedSupplies,
            strikeSignal,
            alignedExplorations: this.alignedExplorations,
          };
          await present(finale.prelude, this.fxSink, options);
          if (!isCurrent()) return;
          this.fxSink.discardCashFlights();
          if (finale.pending.hasDuel) {
            getAudio().stop("presentation", "fade");
            await present(finale.duels, this.fxSink, options);
          }
        }
      })
      .then(settle, (error: unknown) => {
        const action = chunk.nextEvent === 0 ? "准备" : chunk.events[chunk.nextEvent - 1].kind;
        this.playbackFailed(chunk, gameId, action, error);
      });
    // 行军锚定可同步触发局面发布，先登记同批探宝。
    anchorMarches(presentation, this.fxSink);
  }

  private playbackFailed(chunk: QueuedChunk, gameId: string, action: string, error: unknown) {
    console.error("[SnapshotEffects] 表现播放异常:", error);
    // 恢复或换局已交还旧批，迟到的异常不能碰新棋盘。当前批失败时必须一并
    // 交还提前锚定的棋子和待揭晓的收支，否则队列虽空，棋子却永久停在起点。
    if (!this.queued.has(chunk)) return;
    this.snapQueue();
    this.onPlaybackError?.(gameId, `演出中断 · ${action} · ${String(error)}`);
    this.onIdle?.();
  }

  /** 出队点判档(#610 落地挂点,present 前):瞬空钉住(#1254)一律走吸附档;其余按
   *  落后即校准三档——吸附档整块跳过 + 清会话(棋子直切引擎终态——快照已 hydrate 批终
   *  位置,声明式渲染接管);追帧档经 scStage 时长除法加速播(演出仍在,只是更快);
   *  steady 照常。吸附只收回已到达的积压，后续新批照常入队。 */
  private async dequeueChunk(chunk: QueuedChunk, settlement?: Promise<void>): Promise<void> {
    if (!this.queued.has(chunk)) return;
    // 瞬空钉直接走吸附档,不进入产品落后度判据;只弃未播演出、棋子直切声明式终态。
    // 实体与写入口见 catchup.setSnapPin,默认关闭,使用边界见 ADR-0065。
    if (isSnapPinned()) return this.snapQueue();
    const net = useNetStore.getState();
    const decision = this.calibrator.observe({
      gapBatches: net.eventBatchSeq - this.enqueuedBatchSeq + this.queued.size,
      waitMs: nowMs() - chunk.enqueuedAt,
    });
    setCatchupScale(decision.runtimeScale);
    if (decision.tier === "snap") return this.snapQueue();
    await present(chunk.events, this.fxSink, {
      isCurrent: () => this.queued.has(chunk),
      queuedCapitals: true,
      boardPlayback: chunk.boardPlayback,
      settlementTurn: chunk.settlementTurn,
      priorStrike: settlement,
      onEvent: (index) => {
        chunk.nextEvent = index + 1;
        if (index === chunk.lastTurnStart) chunk.lastTurnStart = 0;
        if (chunk.events[index] === chunk.impact?.hit) chunk.impact.release();
      },
      marches: chunk.marches,
      alignedSupplies: this.alignedSupplies,
      alignedExplorations: this.alignedExplorations,
      alignedOpenings: this.alignedOpenings,
      strikeSignal: chunk.strikeSignal,
      queuedAfter: (matches) => {
        let after = false;
        for (const next of this.queued) {
          if (next === chunk) after = true;
          else if (after && next.events.some(matches)) return true;
        }
        return false;
      },
      publicCardsTiming: this.publicCardsTiming,
    });
  }

  /** 副本已经折叠至队尾。收回全部旧批，静留最后一次公开行动与收支。 */
  private snapQueue(): void {
    const pending = useFxStore.getState().pendingPublicCards;
    const backlog = this.detachQueue();
    const turn = backlog.at(-1)!.turn;
    setCatchupScale(1);
    this.fxSink.discardCashFlights();
    getAudio().stop("presentation", "fade");
    abandonAllMarches("snap");
    const fx = useFxStore.getState();
    let march: MarchReadout | null = null;
    // 没有新行动时沿用已落定的识破链；掷骰和寻宝显式收牌。
    let cards: PublicCardsCue | null | undefined;
    let keepStrike = false;
    let fireTurn =
      fx.strike.frame?.strike.turn === turn ? fx.strike.frame.strike.fireSource?.turn : undefined;
    let upgrade = false;
    for (const chunk of backlog) {
      for (let index = chunk.boardPlayback.start; index < chunk.events.length; index++) {
        const event = chunk.events[index];
        // 已倒旗的城沿用原截止，只为这次直接揭晓的无主城留下静态旧印。
        if (event.kind === "bankruptCeremony" && index >= chunk.nextEvent)
          fx.showReleasedCities(event);
        march = marchAfter(march, event);
        if (event.kind === "publicCards" && event.turn === turn && pending.includes(event)) {
          cards = event;
          if (event.enter === "root") {
            keepStrike = false;
            fireTurn = undefined;
          }
        }
        if (event.kind === "diceRolled" || event.kind === "treasureExploration") {
          cards = null;
          keepStrike =
            event.kind === "diceRolled" && fireTurn !== undefined && event.march?.turn === fireTurn;
          fireTurn = undefined;
        }
        if (event.kind === "strikeResult" && event.turn === turn) {
          keepStrike = true;
          fireTurn = event.strike.fireSource?.turn;
          upgrade = event.loss?.origin === "upgrade";
        }
        if (event.kind === "roundOpened" && upgrade) keepStrike = false;
      }
    }
    if (fx.victoryPresentation?.phase === "prelude") fx.setVictoryPresentation(null);
    const prior = fx.publicCards?.table;
    const keepVerdict =
      cards === undefined &&
      fx.publicCards?.turn === turn &&
      prior?.kind === "jinnang" &&
      (prior.stage === "voided" || prior.stage === "failed" || prior.stage === "restored");
    if (keepVerdict && fx.publicCards?.strike) keepStrike = true;
    dismissInFlightPresentation({ turn, keepStrike, keepVerdict });
    // 先按真实进度交清在途回执，再截断余额补间。追平不能抹掉本次才揭晓的关键收付。
    fx.resetCashBaseline(turn);
    if (march !== null)
      fx.setMarchReadout(march.stage === "arrived" ? { ...march, aligned: true } : march);
    // 拆桥后立即开新窗，已确认的弃牌只在原席揭晓。已读过的牌不重算截止。
    for (const cue of pending) if (cue.turn === turn && cue !== cards) fx.keepDismantle(cue);
    // 只静留已经判定的末组牌。仍在等答的牌序由 visiblePublicCards 直接读取活窗。
    if (cards?.retire) fx.showPublicCards({ ...cards, enter: null }, true);
  }
}
