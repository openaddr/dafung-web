// 单机和联机控制器沿同一座位副本、交互策略和演出通路发布局面。
import { PlayerCommandOutbox } from "@dafung/core/protocol/player-command-outbox";
import {
  SeatInteraction,
  type SeatIntent,
  type SeatIntentResult,
} from "@dafung/core/protocol/seat-interaction";
import { SeatReplica } from "@dafung/core/protocol/seat-replica";
import type { SeatBoardMap } from "@dafung/core/protocol/seat-queries";
import type { GameArchiveIdentity, GameDiagnosticCapture } from "@app/game-diagnostic-record";
import { archiveGameLog, archiveGameLogTail } from "@app/gameLogArchive";
import { recordFrameWork } from "@app/frameDiag";
import { finishGameDiagnostics, observeGameDiagnosticState } from "@app/game-diagnostics";
import { useGameStore, type GameSnapshot } from "@app/store/gameStore";
import { useFxStore } from "@app/fx/fxStore";
import { resetFxOrchestration } from "@app/fx/orchestrator";
import { marchInspectionOf, type MarchReadout } from "@app/fx/presentation";
import type { StrikeAlignment } from "@app/fx/settlement-reading";
import { SnapshotEffects } from "@app/net/snapshot-effects";
import { useNetStore } from "@app/store/netStore";
import { isMarching, restoreMarch } from "@app/fx/useMarch";
import type {
  EventBatchMsg,
  GameLogMsg,
  PlayerCommand,
  ReactionTiming,
  SeatDecision,
  ServerMsg,
  SnapshotMsg,
  SubmissionResultMsg,
} from "@dafung/core/protocol/wire";
import { reactionSeatState } from "@dafung/core/engine/reaction-window";
export interface MessageReceiptTime {
  receivedAt: number;
  receivedAtMonotonic: number;
}

type DiagnosticCommand = PlayerCommand["type"];
type DiagnosticRequest = { gameId: string; id: number; command: DiagnosticCommand };
type AuthorityLogObservation = {
  kind: "authorityLog";
  gameId: string;
  at: number;
  offset: number;
  count: number;
  source: "snapshot" | "tail";
};
type CommandObservation = DiagnosticRequest & { kind: "command"; at: number } & (
    | { stage: "blocked"; reason: string }
    | { stage: "sent" }
    | { stage: "result"; outcome: "accepted" }
    | { stage: "result"; outcome: "accepted"; logOffset: number }
    | { stage: "result"; outcome: "rejected"; reason: string }
  );

export type GameControllerDiagnosticEvent = CommandObservation | AuthorityLogObservation;

const MAX_COMMAND_REQUESTS = 128;

/** 续牌和落地选项立即可用，等玩家实际操作时才揭晓已经确认的城况与收支。 */
export function alignOnInput({ decisionOptions }: SeatDecision): boolean {
  return decisionOptions?.kind === "playJinnang" || decisionOptions?.kind === "landDecision";
}

/** 单机和联机均从座位水合副本发布局面。 */
export abstract class GameController {
  protected replica: SeatReplica | null = null;

  /** 大厅期没有对局，第一份摘要到达后才发布座位局面。 */
  get seatSnapshot(): GameSnapshot | null {
    return this.replica?.snapshot ?? null;
  }

  get mapContext(): SeatBoardMap {
    return this.map;
  }

  get mapId(): string | null {
    return this.loadedMapId;
  }

  get broadcasts() {
    return this.fx.broadcasts.store;
  }

  protected requireSeatSnapshot(): GameSnapshot {
    const snapshot = this.seatSnapshot;
    if (snapshot === null) throw new Error("尚未收到座位局面");
    return snapshot;
  }
  /** 房间分配的真人座位。联机尚未入座时为 -1。 */
  protected abstract get mySeat(): number;

  get viewSeat(): number {
    return this.mySeat;
  }

  /** 交互模块按本席的决策点提交。 */
  protected abstract submitCommand(cmd: PlayerCommand, decisionPoint: string): void;

  protected get decisionPoint(): string | null {
    return this.replica?.decision.decisionPoint ?? null;
  }

  protected get autopilot() {
    return this.replica?.decision.autopilot;
  }

  protected outbox = new PlayerCommandOutbox();

  /** 受理后仍锁住原决策点。局面先推进时，新决策点无需等待旧回执。 */
  private get pending(): boolean {
    return this.outbox.waitingFor(this.decisionPoint);
  }

  protected receiveSeatEvents(msg: EventBatchMsg, at: number): void {
    this.acceptSeatEvents(msg, at);
    this.sync();
  }

  /** 迟到的应答拒绝仍记入原笔诊断，只有原窗能显示原因和重试。 */
  protected acceptSubmissionResult(msg: SubmissionResultMsg, at: number): void {
    const submission = this.outbox.acknowledge(msg);
    if (submission === null) return;
    this.observeCommandResult(msg, at);
    if (
      msg.outcome === "rejected" &&
      (submission.command !== "respondReaction" || submission.point === this.decisionPoint)
    ) {
      useGameStore.getState().pushHint(msg.reason);
    }
    this.sync();
  }

  private readonly submitIntent = (command: PlayerCommand, point: string) => {
    // 命令可能直接推进下一回合，必须在提交前交还当前演出。
    if (command.type !== "setAutoPilot") this.alignForInput();
    const reason = this.commandBlockReason(command);
    if (reason !== null) {
      this.observeBlockedCommand(command.type, reason);
      return;
    }
    this.submitCommand(command, point);
  };
  private interaction = new SeatInteraction<GameSnapshot>(this.submitIntent);

  /** 接受草选、命令或主动查阅时交接。授权到达和无效输入均不打断演出。 */
  alignForInput(): void {
    useFxStore.getState().alignCapitals();
    this.fx.dismissBankruptcyExits();
    if (this.replica?.decision.decisionOptions?.kind === "roundSkillDraft") {
      // 选技不使用余额。只交还本席本回合的棋子，补给与轮末结算按原次序归账。
      this.fx.alignMarchPosition(this.mySeat, this.replica.snapshot.turnNumber);
      return;
    }
    if (!this.canActDuringMarch) return;
    this.alignTreasureExploration();
    if (this.replica?.decision.decisionOptions?.kind === "playJinnang") {
      // 额外回合先交还棋子。上一回合的补给、成交与本次选牌无关，仍按实际抵达归账。
      this.fx.alignMarchPosition(this.mySeat);
      const { strike, pendingSupplies } = useFxStore.getState();
      const { turnNumber } = this.replica.snapshot;
      if (
        (pendingSupplies.length > 0 ||
          strike.pending.some((row) => row.kind === "treasureTraded")) &&
        strike.pending.every((row) => row.turn < turnNumber)
      )
        return;
    } else this.alignMarch(this.mySeat);
    this.alignStrikes(
      this.replica?.decision.decisionOptions?.kind === "playJinnang" ? "input" : "align",
    );
  }

  private get canActDuringMarch(): boolean {
    if (this.replica === null || this.decisionPoint === null) return false;
    return alignOnInput(this.replica.decision);
  }

  get seatView() {
    return this.interaction.view;
  }

  decisionReceiptAt(point: string) {
    return this.outbox.decisionReceiptAt(point);
  }

  /** 仅普通出牌架接管沙盘，响应窗和旁观查牌不打断演出。 */
  beginCardSelection(): void {
    if (this.replica?.decision.decisionOptions?.kind === "playJinnang")
      this.fx.finishPreviousTurn(this.replica.snapshot.turnNumber);
  }

  dispatchIntent(intent: SeatIntent, observedPoint?: string | null): SeatIntentResult {
    if (this.seatSnapshot === null) return { status: "unavailable", reason: "尚未收到座位局面" };
    const result = this.interaction.act(intent, observedPoint);
    if (result.status === "draft") {
      const selecting =
        intent.type === "selectCard" ||
        intent.type === "selectSkill" ||
        intent.type === "selectStratagem";
      if (selecting) this.beginCardSelection();
      this.alignForInput();
      if (selecting) {
        // 续牌时只撤去已对齐的城损回执，保留其他待归账的收支。
        const { strike } = useFxStore.getState();
        if (strike.frame?.aligned) useFxStore.setState({ strike: { ...strike, frame: null } });
      }
    }
    if (result.status !== "submitted") useGameStore.setState({ seatView: this.seatView });
    return result;
  }

  protected acceptSeatSummary(
    msg: SnapshotMsg,
    receivedAt: number,
    reconnect = false,
    knownMarch: MarchReadout | null = null,
  ): void {
    const before = this.seatSnapshot;
    const sameGame = before !== null && before.gameId === msg.gameId;
    const prePositions = sameGame ? before.players.map(({ position }) => position) : [];
    this.replica = new SeatReplica(msg);
    this.observeReactionTiming(this.replica.reactionTiming, receivedAt);
    if (reconnect || !sameGame) {
      useFxStore.getState().resetCashBaseline();
      restoreMarch(this.replica.snapshot, this.map.board, sameGame ? knownMarch : null);
    }
    this.fx.play(prePositions, null, null, sameGame ? before : null);
    this.alignForDecision(this.replica);
    this.fx.broadcasts.calibrate(this.replica.snapshot, this.map.board);
    this.checkRollSeal(sameGame && !reconnect);
  }

  protected acceptSeatEvents(msg: EventBatchMsg, receivedAt: number): void {
    if (this.replica === null) {
      // 开局批可先于首份摘要到达。摘要确立局面，暂存的批只提供演出因果。
      if (msg.events.length > 0) useNetStore.getState().pushEventBatch(msg.events);
      return;
    }
    const before = this.replica.snapshot;
    const prePositions = before.players.map(({ position }) => position);
    const previousInspection = marchInspectionOf(before);
    const foldStarted = performance.now();
    this.replica.apply(msg);
    recordFrameWork(before.gameId, "fold", foldStarted);
    this.observeReactionTiming(this.replica.reactionTiming, receivedAt);
    if (msg.events.length > 0) {
      const stageStarted = performance.now();
      useNetStore.getState().pushEventBatch(msg.events);
      this.fx.play(prePositions, previousInspection, before.pendingReaction, before);
      recordFrameWork(before.gameId, "stage", stageStarted);
    }
    this.alignForDecision(this.replica);
    this.checkRollSeal(true);
  }

  /** 事件和授权同拍交付。拦检、交易与清算需要先落位，购地和升级仍逐格行军。 */
  private alignForDecision({ snapshot, decision }: SeatReplica): void {
    if (snapshot.pendingReaction !== null) this.fx.dismissBankruptcyExits();
    if (decision.decisionPoint === null) return;
    if (snapshot.pendingReaction !== null) useFxStore.getState().alignCapitals();
    // 竞赛和决胜只需本轮原骰，开窗和应答都不打断末回合的回都、燃烧与归账。
    const view = snapshot.pendingReaction?.view;
    if (view?.kind === "pindian" && view.preview.kind !== "treasure") return;
    const inspection = marchInspectionOf(snapshot);
    if (inspection !== null) this.alignMarch(inspection.seat);
    if (
      snapshot.turnPhase === "AwaitingTreasureOwner" ||
      snapshot.turnPhase === "AwaitingBankruptcySettle"
    ) {
      // 城主可能刚结束自己的行军。先交还城主，再留访客的落格读数。
      if (snapshot.turnPhase === "AwaitingTreasureOwner") this.alignMarch(snapshot.decisionOwner);
      this.alignMarch(snapshot.activeIndex);
    }
    if (!this.autoPilotOn && !alignOnInput(decision))
      this.alignStrikes(
        decision.decisionOptions?.kind === "roundSkillDraft" ? "roundSkillDraft" : "align",
      );
  }

  /** 只对齐指定席位的棋子、触区和在途补给。 */
  alignMarch(seat: number, turn?: number): void {
    this.fx.alignMarch(seat, turn);
  }

  /** 续牌和应答时静读摘要。掷骰已清摘要时，留住事件带来的完整读数。 */
  alignTreasureExploration(): void {
    const { lastExploration, pendingReaction } = this.requireSeatSnapshot();
    const source = lastExploration === null && pendingReaction === null ? "event" : "snapshot";
    this.fx.alignTreasureExploration(source);
  }

  /** 操作、查阅和减动共用城况与归账的交接点。 */
  alignStrikes(mode: StrikeAlignment = "align"): void {
    this.fx.alignStrikes(mode);
  }

  /** 对齐全桌的棋子和在途补给。 */
  alignMarches(): void {
    this.requireSeatSnapshot().players.forEach(({ id }, seat) => {
      if (isMarching(id)) this.alignMarch(seat);
    });
    this.fx.alignSupplies();
  }

  /** 托管生效态:子类从房间座位下行状态回读,供 UI 显示「托管中」。 */
  get autoPilotOn(): boolean {
    return false;
  }
  setAutoPilot(on: boolean, observedPoint?: string): void {
    const result = this.dispatchIntent({ type: "setAutoPilot", on }, observedPoint);
    if (result.status === "unavailable") useGameStore.getState().pushHint(result.reason);
  }

  /** 子类须先调用基类，保留退出前的交互现场。 */
  destroy(): void {
    this.unsubMarching?.();
    this.finishMatch();
    this.diagnosticListeners.clear();
  }

  /** 仅在离局或对局编号更换时清场。同局归座保留未决提交与有效草选。 */
  protected finishMatch(): void {
    finishGameDiagnostics(this, () => this.fx.resetEventFace());
    resetFxOrchestration();
    this.fx.broadcasts.clear();
    this.outbox = new PlayerCommandOutbox();
    this.authorityLogAnchor = null;
    this.forgetCommandRequests();
  }

  /** 解散尾段日志交付完毕后，再释放本席私有局面和草选。 */
  protected releaseSeat(): void {
    this.replica = null;
    this.interaction = new SeatInteraction<GameSnapshot>(this.submitIntent);
    this.reactionDeadline = null;
  }

  /** 离开或恢复前台时，客户端从当前局面继续演出。 */
  discardPresentation(): void {
    this.fx.dropStalledBatch();
  }

  resumeBoard(): void {
    const march = this.fx.latestMarch();
    this.discardPresentation();
    restoreMarch(this.requireSeatSnapshot(), this.map.board, march);
    // WebView 挂起时倒计时回调可能尚未执行。把当前时限内的操作权和落点一起交给首帧。
    this.sync();
  }

  get diagnosticInteraction(): Pick<
    GameDiagnosticCapture["client"],
    "seat" | "pending" | "fxBusy" | "autopilotOn"
  > {
    return {
      seat: this.mySeat,
      pending: this.pending,
      fxBusy: this.fxBusy,
      autopilotOn: this.autoPilotOn,
    };
  }

  /** 子类从诊断错误文本中剔除对应传输的凭证。 */
  redactDiagnosticCredentials(message: string): string {
    return message;
  }

  private readonly diagnosticListeners = new Set<(event: GameControllerDiagnosticEvent) => void>();
  private readonly commandRequests = new Map<number, DiagnosticRequest>();
  private nextRequestId = 0;
  private authorityLogAnchor: AuthorityLogObservation | null = null;

  subscribeDiagnostics(listener: (event: GameControllerDiagnosticEvent) => void): () => void {
    this.diagnosticListeners.add(listener);
    const anchor = this.authorityLogAnchor;
    if (anchor && anchor.gameId === this.seatSnapshot?.gameId) listener(anchor);
    return () => this.diagnosticListeners.delete(listener);
  }

  /** 诊断用单调时钟，归档用接收时的日历时间。增量只记录副本实际接纳的部分。 */
  protected recordSeatLog(
    identity: GameArchiveIdentity,
    entry: SnapshotMsg | Pick<GameLogMsg, "offset" | "lines"> | null,
    { receivedAt, receivedAtMonotonic: at }: MessageReceiptTime,
  ): void {
    if (entry === null) return;
    const snapshot = "log" in entry;
    const lines = snapshot ? entry.log : entry.lines;
    const offset = snapshot ? 0 : entry.offset;
    const event: AuthorityLogObservation = {
      kind: "authorityLog",
      gameId: identity.gameId,
      at,
      source: snapshot ? "snapshot" : "tail",
      offset,
      count: lines.length,
    };
    if (snapshot) this.authorityLogAnchor = event;
    this.publishDiagnostic(event);
    const writing = snapshot
      ? archiveGameLog(identity, lines, receivedAt)
      : archiveGameLogTail(identity, offset, lines, receivedAt);
    void writing.catch((error: unknown) => {
      console.error(
        `[logArchive] ${identity.mode === "solo" ? "单机" : "联机"}日志归档失败:`,
        error,
      );
    });
    if (!snapshot) this.sync();
  }

  private diagnosticRequest(command: DiagnosticCommand): DiagnosticRequest {
    return { gameId: this.requireSeatSnapshot().gameId, command, id: ++this.nextRequestId };
  }

  protected observeBlockedCommand(command: DiagnosticCommand, reason: string): void {
    const request = this.diagnosticRequest(command);
    this.publishDiagnostic({
      kind: "command",
      stage: "blocked",
      at: performance.now(),
      ...request,
      reason,
    });
  }

  protected sendSeatCommand(
    command: PlayerCommand,
    decisionPoint: string,
    roomId: string,
    socket: { send(data: string): void },
  ): void {
    const request = this.diagnosticRequest(command.type);
    const at = performance.now();
    socket.send(this.outbox.encode(command, roomId, this.mySeat, decisionPoint, request.id));
    if (this.commandRequests.size === MAX_COMMAND_REQUESTS) {
      this.commandRequests.delete(this.commandRequests.keys().next().value!);
    }
    this.commandRequests.set(request.id, request);
    this.publishDiagnostic({ kind: "command", stage: "sent", at, ...request });
    this.sync();
  }

  /** 原座重发时保留待确认提交的诊断配对，其余记录随连接结束。 */
  protected forgetCommandRequests(...keepIds: number[]): void {
    for (const id of this.commandRequests.keys())
      if (!keepIds.includes(id)) this.commandRequests.delete(id);
  }

  protected observeCommandResult(
    msg: Extract<ServerMsg, { type: "error" | "submissionResult" }>,
    at: number,
  ): void {
    const { requestId } = msg;
    if (requestId === undefined) return;
    const request = this.commandRequests.get(requestId);
    if (request === undefined) return;
    this.commandRequests.delete(requestId);
    const event = { kind: "command", stage: "result", at, ...request } as const;
    if (msg.type === "error") {
      this.publishDiagnostic({
        ...event,
        outcome: "rejected",
        reason: this.redactDiagnosticCredentials(msg.error),
      });
      return;
    }
    const { outcome } = msg;
    if (outcome === "accepted") {
      this.publishDiagnostic({
        ...event,
        outcome,
        ...("logOffset" in msg && { logOffset: msg.logOffset }),
      });
      return;
    }
    this.publishDiagnostic({
      ...event,
      outcome,
      reason: this.redactDiagnosticCredentials(msg.reason),
    });
  }

  private publishDiagnostic(event: GameControllerDiagnosticEvent): void {
    for (const listener of this.diagnosticListeners) listener(event);
  }

  /** 事件批表现消费器。两种模式共用本座身份和串行播放通路。 */
  protected readonly fx = new SnapshotEffects(
    () => {
      const { gameId, players } = this.requireSeatSnapshot();
      return { board: this.map.board, gameId, players };
    },
    () => this.mySeat,
    // 全局队列排空只改变诊断时间线的忙闲读数，操作权由本席行军会话交接。
    () => observeGameDiagnosticState(this),
  );
  /** 上一拍是否处于「我的 Roll 等待态」(起签印的转入沿检测基准)。 */
  private prevMyRollWait = false;
  /** 行军会话集订阅退订器(watchMarching 装订,destroy 退订;探针豁免订阅 → null)。 */
  private unsubMarching: (() => void) | null = null;

  constructor(
    protected map: SeatBoardMap,
    protected loadedMapId: string | null = null,
  ) {
    this.watchMarching();
  }

  /** 只有本席启程或落定才会改变操作权。若正在折叠新一批，随该批的权限一起发布。 */
  protected watchMarching(): void {
    this.unsubMarching = useFxStore.subscribe(
      (s) => s.marching,
      (marching, previous) => {
        const snapshot = this.seatSnapshot;
        if (snapshot === null || snapshot !== useGameStore.getState().snapshot) return;
        const id = snapshot.players[this.mySeat].id;
        if (marching.has(id) !== previous.has(id)) this.sync();
      },
    );
  }

  /** 供测试和诊断观察整条演出队列是否仍在播放。 */
  get fxBusy(): boolean {
    return this.fx.playing;
  }

  /** 演出锁(公式读数 seam):本座位相关演出未落定——我的行军会话仍在途(#609
   *  会话语义;播完/追帧放完/吸附作废删会话即落定,#611 改绑,ADR-0029 §4)。
   *  全局队列积压不再进门(他座棋子照飞、决策卷轴照弹);独立 getter 供公式单测
   *  注入,生产读 useMarch 的会话查询口。座位 -1 = 未入座(联机入座前瞬态,
   *  非缺数据)。首帧后本座必须在座位表内。 */
  protected get fxPlaying(): boolean {
    const seat = this.mySeat;
    const snapshot = this.seatSnapshot;
    if (seat < 0 || snapshot === null) return false;
    const player = snapshot.players[seat];
    if (player === undefined) throw new Error(`本座位 ${seat} 不在摘要座位表`);
    return isMarching(player.id);
  }

  /** 本席当前决策点的提交尚未结束，或本席行军仍未落定。 */
  protected get selfPresenting(): boolean {
    return this.pending || this.fxPlaying;
  }

  /** 普通抉择属于决策座位。响应窗另按本席是否受询判定，可在他人回合应答。 */
  get interactive(): boolean {
    return this.commandBlockReason() === null;
  }

  private manualControlBlockReason(): string | null {
    if (this.pending) return "正在处理上一次操作";
    if (this.autoPilotOn) return "正在托管";
    return null;
  }

  protected commandBlockReason(command?: PlayerCommand): string | null {
    if (command?.type === "setAutoPilot") {
      if (this.autopilot === undefined) return "现在不能切换托管";
      return this.outbox.waitingFor(this.autopilot.decisionPoint, "autopilot")
        ? "等待确认托管设置"
        : null;
    }
    const snapshot = this.seatSnapshot;
    if (snapshot === null) return "尚未收到座位局面";
    if (command?.type === "pickCapital" || (command === undefined && snapshot.phase === "Setup")) {
      if (
        this.replica?.decision.decisionOptions?.kind !== "pickCapital" ||
        this.decisionPoint === null
      )
        return "还没轮到你选择都城";
      return this.manualControlBlockReason();
    }
    if (snapshot.phase !== "Playing") return "对局未处于进行阶段";
    if (snapshot.turnPhase === "AwaitingReaction") {
      const pr = snapshot.pendingReaction;
      if (pr === null) return "当前没有应答窗口";
      if (this.mySeat < 0) return "尚未入座";
      const blocked = this.manualControlBlockReason();
      if (blocked !== null) return blocked;
      const state = reactionSeatState(pr, this.mySeat);
      if (state === "unasked") return "这次不需要你应答";
      if (state === "answered") return "你已应答";
      if (this.reactionDeadline && performance.now() >= this.reactionDeadline.deadlineAt)
        return "应答已截止";
      return this.decisionPoint === null ? "现在无法应答" : null;
    }
    if (snapshot.turnPhase === "AwaitingRoundSkillDraft") {
      const blocked = this.manualControlBlockReason();
      if (blocked !== null) return blocked;
      if (
        this.decisionPoint === null ||
        this.replica?.decision.decisionOptions?.kind !== "roundSkillDraft"
      )
        return "你现在不需要选择技能";
      if (
        command !== undefined &&
        (command.type !== "chooseRoundSkill" || command.seat !== this.mySeat)
      )
        return "你只能确认自己本轮选择的技能";
      return null;
    }
    if (snapshot.decisionOwner !== this.mySeat) return "还没轮到你操作";
    const player = snapshot.players[this.mySeat];
    if (player === undefined) throw new Error(`本座位 ${this.mySeat} 不在摘要座位表`);
    if (player.isBot) return "现在由电脑决定";
    const blocked = this.manualControlBlockReason();
    if (blocked !== null) return blocked;
    if (this.fxPlaying && !this.canActDuringMarch) return "你还在行军";
    return null;
  }

  /** 起签转入沿检测(#188 第 1 步):本地人类座位进入「Roll 等待态」(看门狗/
   *  服务器 ~1s 自动起摇)→ 钤「签」印(仅转入沿:上一拍不在态)。托管中座位由
   *  bot 代打(Roll 不经等待态)不播;联机 Roll 等待态经事件折叠到达(#388),
   *  单机经房间编排下行拍——帧来源两样,公式一份(#433 上收)。 */
  private checkRollSeal(continuing: boolean): void {
    const snapshot = this.requireSeatSnapshot();
    const myRollWait =
      snapshot.phase === "Playing" &&
      snapshot.turnPhase === "Roll" &&
      snapshot.decisionOwner === this.mySeat &&
      !snapshot.players[this.mySeat].isBot &&
      !this.autoPilotOn;
    if (continuing && myRollWait && !this.prevMyRollWait) this.fx.qiqian(this.mySeat);
    this.prevMyRollWait = myRollWait;
  }

  private reactionDeadline: { gameId: string; seq: number; deadlineAt: number } | null = null;

  /** 到达时投影为本机单调时刻。同局同窗的后续消息（包括重连摘要）只能收紧时限。 */
  private observeReactionTiming(
    timing: ReactionTiming | null | undefined,
    receivedAt: number,
  ): void {
    const { gameId, pendingReaction } = this.requireSeatSnapshot();
    if (timing == null || timing.seq !== pendingReaction?.seq) return;
    const current = this.reactionDeadline;
    const deadlineAt = receivedAt + timing.remainingMs;
    this.reactionDeadline = {
      gameId,
      seq: timing.seq,
      deadlineAt:
        current?.gameId === gameId && current.seq === timing.seq
          ? Math.min(current.deadlineAt, deadlineAt)
          : deadlineAt,
    };
  }

  /** 一次发布同一拍的局面、操作权和本座位行军状态。 */
  sync({ reconnect = false } = {}): void {
    const replica = this.replica;
    if (replica === null) {
      useGameStore.setState({
        snapshot: null,
        seatView: null,
        viewSeat: this.mySeat,
        reactionDeadlineAt: null,
        interactive: false,
        selfPresenting: false,
      });
      return;
    }
    const { snapshot, decision } = replica;
    const deadline = this.reactionDeadline;
    if (
      snapshot.turnPhase !== "AwaitingReaction" ||
      deadline === null ||
      deadline.gameId !== snapshot.gameId ||
      deadline.seq !== snapshot.pendingReaction?.seq
    )
      this.reactionDeadline = null;
    const publishStarted = performance.now();
    const seatView = this.interaction.publish(
      {
        ...decision,
        snapshot,
        seat: this.mySeat,
        autopilotOn: this.autoPilotOn,
        autopilotInteractive:
          this.commandBlockReason({ type: "setAutoPilot", on: !this.autoPilotOn }) === null,
        interactive: this.interactive,
        reactionDeadlineAt: this.reactionDeadline?.deadlineAt ?? null,
      },
      { reconnect, acceptedSaleMode: this.outbox.acceptedSaleMode },
    );
    useGameStore.setState({
      snapshot: seatView.snapshot,
      seatView,
      reactionDeadlineAt: this.reactionDeadline?.deadlineAt ?? null,
      viewSeat: this.mySeat,
      interactive: seatView.interactive,
      selfPresenting: this.selfPresenting,
    });
    observeGameDiagnosticState(this);
    recordFrameWork(snapshot.gameId, "publish", publishStarted);
  }
}
