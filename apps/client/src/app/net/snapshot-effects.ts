// 单机和联机共用事件批演出队列。局面由控制器水合或折叠后，事件批按到达序提取一次。
// 行军锚只看折叠前的棋子位置，演出坐标在提取时定格。断线时收回旧队列，恢复摘要不补播。
//
// 落后即校准(#610,ADR-0029 不变量③):产出快于播放时 fxQueue 无界堆积——判档挂
// fxQueue 出队点(present 前),混合尺(主尺=未消费批数,辅尺=批龄)分类:浅积压追帧
// (scStage 时长除法加速,演出仍在),连续 N 批超线吸附(整块跳过未播 +
// abandonAllMarches 清会话,棋子由声明式终态落位)。观感全静默,诊断面 =
// console.debug + __dafung.fxCatchup。
import type { GameEvent } from "@dafung/core/engine/game-events";
import type { SeatReaction, SeatPresentationState } from "@dafung/core/protocol/seat-record";
import { getAudio, type PlaybackStopMode } from "@app/fx/audio";
import type { MarchInspection, MarchReadout, PresentationEvent } from "@app/fx/presentation";
import type { StrikePlayback } from "@app/fx/city-strike";
import { createCitySettlementCursor, type CitySettlementReadout } from "@app/fx/city-settlement";
import { RecentBroadcast } from "@app/fx/recent-broadcast";
import { useFxStore } from "@app/fx/fxStore";
import type { PublicCardsCue } from "@app/fx/public-cards";
import { createEngineSink } from "@app/fx/sinks";
import {
  anchorMarches,
  createExtractCursors,
  extractBatchEvents,
  lastTurnStartIndex,
} from "@app/fx/event-extract";
import { abandonAllMarches, abandonMarch, isMarching } from "@app/fx/useMarch";
import { dismissInFlightPresentation, finishPresentation, present } from "@app/fx/orchestrator";
import { setCatchupScale } from "@app/fx/timings";
import { isSnapPinned, LagCalibrator } from "@app/fx/catchup";
import { useNetStore } from "@app/store/netStore";

/** 待播块:play() 入队的表现单元(一批 = 一块),fxQueue 串行消费。 */
interface QueuedChunk {
  /** 入队时刻(校准辅尺基准:批龄 = 出队时刻 − 本值)。 */
  readonly enqueuedAt: number;
  readonly events: PresentationEvent[];
  readonly publicCards: readonly PublicCardsCue[];
  /** 本批已为查阅或操作直接落位的席位，后续批的续行照常播放。 */
  readonly alignedMarches: Set<number>;
  readonly strikeSignal: AbortSignal;
  /** 生命周期边界统一作废旧演出，出队或事件之间检查。 */
  voided: boolean;
}

const nowMs = (): number => performance.now();

export class SnapshotEffects {
  readonly broadcasts = new RecentBroadcast();

  /** 表现链串行化:快照可能连续到达,排队播放避免两次行军互踩。 */
  private fxQueue: Promise<void> = Promise.resolve();
  /** 在途表现块计数(>0 = 骰子/行军/横幅仍在播)。曾是 interactive 的演出门
   *  (L42),#611 交互锁解绑后 interactive 改绑本座位行军会话(useMarch.isMarching),
   *  本量降为全局队列观察口(controller.fxBusy,测试/诊断读数)+ onIdle 忙→闲回调。 */
  private pendingChunks = 0;
  /** 到达序入队游标:最近一次入队(或确认纯状态跳过)的批——一条 events 消息只
   *  入队一次的去重锚。 */
  private enqueuedBatchSeq = 0;
  /** 落后即校准判据(#610):出队点观察混合尺定档。 */
  private readonly calibrator = new LagCalibrator();
  /** 待播块集(边界作废标记的靶子;出队处置时移除)。落后度主尺的在队项 =
   *  本集合大小,与「到达未入队 surplus(eventBatchSeq − enqueuedBatchSeq)」
   *  合成未消费批数——纯状态批(无表现档)入队游标照推进、不进集合,不计入落后
   *  (无可播之物,不算积压)。 */
  private readonly queued = new Set<QueuedChunk>();
  /** 表现出口:全坐标化(ADR-0029/#608)后 sink 零引擎依赖,无状态可换——单例形状。 */
  private readonly fxSink = createEngineSink();
  private publicCardsTiming = { readUntil: 0 };
  private cueGameId: string | null = null;
  private cursors = createExtractCursors();
  /** 队列排空(忙→闲)回调:OnlineController 用来补一次 sync,放出被锁的 interactive。 */
  private readonly onIdle: (() => void) | null;

  constructor(
    private readonly getPresentationState: () => SeatPresentationState,
    private readonly getSelfSeat: () => number | null,
    onIdle?: () => void,
  ) {
    this.onIdle = onIdle ?? null;
  }

  /** 表现队列是否仍在播放(快照数据已落地,但骰子/行军/横幅未完)。 */
  get playing(): boolean {
    return this.pendingChunks > 0;
  }

  /** 同拍交还棋子和触区，保留已走路径的最后一条公开读数。 */
  alignMarch(seat: number): void {
    // 棋子可能已落位，补给铜钱仍在途中。先结清该席，再放开操作。
    this.alignSupplies(seat);
    const { id } = this.getPresentationState().players[seat];
    if (!isMarching(id)) return;
    let latest: MarchReadout | null = null;
    for (const chunk of this.queued) {
      if (chunk.voided) continue;
      chunk.alignedMarches.add(seat);
      for (const event of chunk.events) {
        if (event.kind === "marchReadout" && event.readout.seat === seat) latest = event.readout;
      }
    }
    useFxStore
      .getState()
      .setMarchReadout(latest?.stage === "arrived" ? { ...latest, aligned: true } : latest);
    abandonMarch(id);
  }

  /** 落地操作只交接相关席位的补给，主动查阅时交接全部。 */
  alignSupplies(seat?: number): void {
    const pending = useFxStore
      .getState()
      .pendingSupplies.filter((supply) => seat === undefined || supply.seat === seat);
    if (pending.length === 0) return;
    for (const chunk of this.queued) {
      for (const { seat } of pending) chunk.alignedMarches.add(seat);
    }
    this.fxSink.discardSupplies(pending);
  }

  /** 起签印(#188 第 1 步):本端人类座位进入 Roll 等待态时,在行军者脚下钤「签」印——
   *  服务器 ~1s 后自动起摇,骰子/行军经事件批正常播出(单机 autoRoll 同款表现,
   *  复用 sealStamped 印章通道,不新增事件类型)。纯表现,无同步语义。
   *  到达同步点换算坐标(ADR-0029/#608):此刻读取本座局面换算 x/y 进 sink,sink 侧
   *  零引擎读取。 */
  qiqian(seat: number): void {
    const state = this.getPresentationState();
    const tileIndex = state.players[seat].position;
    this.fxSink.stampSeal({
      kind: "sealStamped",
      tileIndex,
      ...state.board.positionOf(tileIndex),
      char: "签",
    });
  }

  /** 断线、前后台切换和离局时对齐到达序，收回旧演出并重新观察积压。 */
  dropStalledBatch(): void {
    this.cancelQueuedPlayback();
    abandonAllMarches();
    this.enqueuedBatchSeq = useNetStore.getState().eventBatchSeq;
    this.calibrator.reset();
    setCatchupScale(1);
  }

  /** 重连成功边界(#388,ADR-0020 决策 4):整房摘要水合前清空事件面——netStore 暂存批
   *  与到达计数归零,本器入队游标同步归零;断线前的一切批不再参与演出,重连后旧批也
   *  不会因 seq 撞号被跳过或被当新批消费。在途行军会话与待播块一并作废(同
   *  dropStalledBatch)。状态唯一来源 = 紧随其后的整房摘要。
   *  与 dropStalledBatch(断线边界,游标对齐作废)成对使用:closed 时对齐、open 时归零。 */
  resetEventFace(): void {
    this.cancelQueuedPlayback();
    abandonAllMarches();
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

  private cancelQueuedPlayback(soundExit: PlaybackStopMode = "immediate"): void {
    const queued = Array.from(this.queued);
    for (const chunk of queued) chunk.voided = true;
    this.publicCardsTiming = { readUntil: 0 };
    this.cursors.cityRewards.clear();
    this.cursors.cityIncome = null;
    this.cursors.strike = null;
    this.cursors.citySettlement = createCitySettlementCursor();
    dismissInFlightPresentation();
    const fx = useFxStore.getState();
    fx.settlePublicCards(queued.flatMap((chunk) => chunk.publicCards));
    this.fxSink.discardCashFlights();
    getAudio().stop("all", soundExit);
    fx.setVictoryPresentation(null);
  }

  private stageVictory(gameId: string, presentation: PresentationEvent[]) {
    const pendingDuels = presentation.flatMap((ev) =>
      ev.kind === "duelSigns" && ev.forVictory !== undefined ? [ev] : [],
    );
    const pending = { phase: "prelude", gameId, hasDuel: pendingDuels.length > 0 } as const;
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
    const cutoff = pending.hasDuel ? presentation.indexOf(pendingDuels[0]) : presentation.length;
    const prelude = presentation.slice(0, cutoff);
    useFxStore.setState({ victoryPresentation: pending, pendingDuels });
    return { pending, scroll, prelude, duels: presentation.slice(cutoff) };
  }

  /** 直译最新事件批，以更新前的位置确定本批行军的起点。 */
  play(
    prePositions: ReadonlyArray<number | null>,
    previousInspection: MarchInspection | null = null,
    previousReaction: Pick<SeatReaction, "seq" | "view"> | null = null,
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
    const gameOver = events.find((event) => event.kind === "gameOver");
    const victory = gameOver?.reason === "aborted" ? undefined : gameOver;
    // 同批跨回合的终局演出，从最后实际开始的回合截取。
    const lastTurnStart = victory ? lastTurnStartIndex(events) : -1;
    const liveEvents = lastTurnStart > 0 ? events.slice(lastTurnStart) : events;
    // 提取与行军锚定同步完成(anchorMarches 须先于 React 渲染终态,否则棋子闪现终点
    // 再被拽回);行军 keyframes 随表现事件直传 sink(不变量①提取即定格,播放零引擎
    // 读取)——后续座位局面变化也不影响在途序列,合并批多段行军各播各段。
    const inspection = previousInspection ?? this.cursors.marchInspection;
    const presentation = extractBatchEvents(
      state,
      liveEvents,
      prePositions,
      this.getSelfSeat(),
      this.cursors,
      previousInspection,
      previousReaction,
      useFxStore
        .getState()
        .strike.pending.filter(
          (row) => row.kind === "treasureTraded" || row.kind === "sellerChange",
        ),
    );
    // 快速放行和当场拦停都先撤掉旧批的在途前缀与暂驻提示。余段随后从暂驻城预锚。
    if (
      inspection &&
      presentation.some(
        (event) =>
          event.kind === "marchReadout" &&
          event.readout.seat === inspection.seat &&
          event.readout.turn === inspection.turn,
      )
    )
      this.alignMarch(inspection.seat);
    // 终局到达后旧批会作废。已分批交付、尚未展示的本轮末笔接到判胜前。
    const backlog = this.queued.size + 1;
    if (gameOver) {
      const income = useFxStore
        .getState()
        .strike.pending.find(
          (row) => row.kind === "cityIncome" && row.complete && row.round === victory?.round,
        );
      if (income?.kind === "cityIncome" && lastTurnStart < 0) presentation.unshift(income);
      this.cancelQueuedPlayback(victory === undefined ? "immediate" : "fade");
      finishPresentation();
      abandonAllMarches();
    }
    const strikeSignal = useFxStore.getState().strikeAbort.signal;
    const supplies = presentation.flatMap((event) =>
      event.kind === "supplyRain" && event.sound && event.sound !== "pay" && event.sound.supply
        ? [event.sound.supply]
        : [],
    );
    if (supplies.length > 0 && gameOver?.reason !== "aborted") {
      useFxStore.setState(({ pendingSupplies }) => ({
        pendingSupplies: [...pendingSupplies, ...supplies],
      }));
    }
    const pending: StrikePlayback["pending"][number][] = [];
    if (gameOver?.reason !== "aborted") {
      for (const row of presentation) {
        if (row.kind === "cityIncome") pending.push(row);
        if (row.kind === "strikeResult" && (!gameOver || row.loss?.origin === "burning"))
          pending.push(row);
        if (row.kind === "cashDelta" && row.sound && row.sound !== "pay" && row.sound.sellerCash)
          pending.push(...row.sound.sellerCash);
      }
    }
    if (pending.length > 0) {
      useFxStore.setState(({ strike }) => ({
        strike: { ...strike, pending: [...strike.pending, ...pending] },
      }));
    }
    const results = pending.filter((row) => row.kind === "strikeResult");
    this.broadcasts.accept(
      state,
      events,
      lastTurnStart > 0
        ? results.map((row) => ({ ...row, eventIndex: row.eventIndex + lastTurnStart }))
        : results,
    );
    if (gameOver?.reason === "aborted" || (victory === undefined && presentation.length === 0))
      return;
    const finale = victory === undefined ? null : this.stageVictory(gameId, presentation);
    const chunk: QueuedChunk = {
      enqueuedAt: nowMs(),
      events: presentation,
      alignedMarches: new Set(),
      strikeSignal,
      publicCards:
        finale === null ? presentation.filter((event) => event.kind === "publicCards") : [],
      voided: false,
    };
    this.queued.add(chunk);
    this.pendingChunks++;
    const fx = useFxStore.getState();
    fx.queuePublicCards(chunk.publicCards);
    const settle = (completed: boolean) => {
      this.queued.delete(chunk);
      this.pendingChunks--;
      const fx = useFxStore.getState();
      fx.settlePublicCards(chunk.publicCards);
      if (finale !== null && fx.victoryPresentation === finale.pending)
        fx.setVictoryPresentation(completed && !chunk.voided ? finale.scroll() : null);
      if (this.pendingChunks === 0 && !chunk.voided) this.onIdle?.();
    };
    this.fxQueue = this.fxQueue
      .then(async () => {
        if (finale === null) {
          await this.dequeueChunk(chunk);
        } else if (!chunk.voided) {
          const lag = this.calibrator.observe({
            gapBatches: backlog,
            waitMs: nowMs() - chunk.enqueuedAt,
          });
          if (isSnapPinned() || lag.tier === "snap") {
            this.cancelQueuedPlayback();
            abandonAllMarches();
            return;
          }
          // 前序按权威末笔合计归账，返回即接判胜，不等待数字滚动。
          setCatchupScale(lag.runtimeScale);
          const isCurrent = () =>
            !chunk.voided && useFxStore.getState().victoryPresentation === finale.pending;
          const options = {
            isCurrent,
            forVictory: true,
            alignedMarches: chunk.alignedMarches,
            strikeSignal,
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
      .then(
        () => settle(true),
        (err) => {
          // 表现层异常必须暴露(零兜底):响亮记错并照常收队——任由拒绝传播会毒化队列
          // (后续所有批次不再播放、interactive 永锁),静默吞掉更是掩 bug。
          settle(false);
          console.error("[SnapshotEffects] 表现播放异常:", err);
        },
      );
    // 行军锚定可同步触发局面发布，先登记同批探宝。
    anchorMarches(presentation, this.fxSink);
  }

  /** 出队点判档(#610 落地挂点,present 前):瞬空钉住(#1254)一律走吸附档;其余按
   *  落后即校准三档——吸附档整块跳过 + 清会话(棋子直切引擎终态——快照已 hydrate 批终
   *  位置,声明式渲染接管);追帧档经 scStage 时长除法加速播(演出仍在,只是更快);
   *  steady 照常。吸附只收回已到达的积压，后续新批照常入队。 */
  private async dequeueChunk(chunk: QueuedChunk): Promise<void> {
    if (chunk.voided) return; // 边界作废:出队检查即弃(会话已由边界统一收回)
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
      isCurrent: () => !chunk.voided,
      alignedMarches: chunk.alignedMarches,
      strikeSignal: chunk.strikeSignal,
      queuedAfter: (matches) => {
        for (const next of this.queued) {
          if (next !== chunk && !next.voided && next.events.some(matches)) return true;
        }
        return false;
      },
      publicCardsTiming: this.publicCardsTiming,
    });
  }

  /** 副本已经折叠至队尾。收回全部旧批，静留最后一次公开行动与收支。 */
  private snapQueue(): void {
    const backlog = Array.from(this.queued).filter((chunk) => !chunk.voided);
    for (const chunk of backlog) chunk.voided = true;
    this.queued.clear();
    this.publicCardsTiming = { readUntil: 0 };
    setCatchupScale(1);
    this.fxSink.discardCashFlights();
    getAudio().stop("presentation", "fade");
    abandonAllMarches();
    const fx = useFxStore.getState();
    let march: MarchReadout | null = null;
    // 没有新行动时沿用已落定的识破链；掷骰和寻宝显式收牌。
    let cards: PublicCardsCue | null | undefined;
    let settlement: CitySettlementReadout | null = null;
    let keepStrike = false;
    for (const chunk of backlog) {
      for (const event of chunk.events) {
        if (event.kind === "publicCards") {
          cards = event;
          if (event.enter === "root") {
            march = null;
            keepStrike = false;
          }
        }
        if (event.kind === "diceRolled" || event.kind === "treasureExploration") {
          cards = null;
          march = null;
          keepStrike = false;
        }
        if (event.kind === "strikeResult") keepStrike = true;
        if (event.kind === "marchReadout") march = event.readout;
        if (event.kind === "citySettlement") settlement = event.readout;
      }
    }
    fx.settlePublicCards(backlog.flatMap((chunk) => chunk.publicCards));
    const prior = fx.publicCards?.table;
    const keepVerdict =
      cards === undefined &&
      prior?.kind === "jinnang" &&
      (prior.stage === "voided" || prior.stage === "failed" || prior.stage === "restored");
    if (keepVerdict && fx.publicCards?.strike) keepStrike = true;
    dismissInFlightPresentation({ keepStrike, keepVerdict });
    fx.setCitySettlement(settlement);
    if (march !== null)
      fx.setMarchReadout(march.stage === "arrived" ? { ...march, aligned: true } : march);
    // 只静留已经判定的末组牌。仍在等答的牌序由 visiblePublicCards 直接读取活窗。
    if (cards?.retire) fx.showPublicCards({ ...cards, enter: null });
  }
}
