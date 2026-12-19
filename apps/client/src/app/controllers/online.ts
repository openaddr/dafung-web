// 联机接入房间、恢复原座和加载静态地图。局内数据经座位摘要、事件和回执推进。
import type { LoadedMap } from "@dafung/core/engine/board-loader";
import { loadMapById, type MapSource } from "@dafung/core/engine/map-source";
import type { GameArchiveIdentity } from "@app/game-diagnostic-record";
import { recordGameDiagnosticError } from "@app/game-diagnostics";
import { archiveGameLog, archiveGameLogTail } from "@app/gameLogArchive";
import { getMapSource } from "@app/map-sources";
import { useGameStore } from "@app/store/gameStore";
import {
  myAutoPilotOn,
  useNetStore,
  type NetConnection,
  type NetRoomFields,
} from "@app/store/netStore";
import { LobbyApi, LobbyVersionError, type RoomJoinReply } from "@app/net/lobby-api";
import {
  matchesSeatRoom,
  readConnectionAuthorization,
  type RoomManagementCredentials,
} from "@dafung/core/protocol/lobby-api";
import { ReconnectingSocket, type ReconnectingSocketOptions } from "@app/net/reconnecting-socket";
// wire 协议编解码单源(#429):下行消息类型(ServerMsg)与上行编码从这里 import——
// 依赖方向 app → scripts(local.ts import room 先例成立),双端形状只有一份。
import {
  SEAT_REPLACED,
  type PlayerCommand,
  type GameLogMsg,
  type ServerMsg,
  type SnapshotMsg,
} from "@dafung/core/protocol/wire";
import type { SeatIntent, SeatIntentResult } from "@dafung/core/protocol/seat-interaction";
import { appendSeatReplicaLog } from "@dafung/core/protocol/seat-replica";
import type { MarchReadout } from "@app/fx/presentation";
import { abandonAllMarches } from "@app/fx/useMarch";
import { PlayerCommandOutbox } from "@dafung/core/protocol/player-command-outbox";
import { GameController } from "./controller";

export type { RoomJoinReply };

interface GameLogPrefix {
  identity: GameArchiveIdentity;
  failure: { message: string; retry: () => void } | null;
}

interface ReceivedMessage<T extends ServerMsg = ServerMsg> {
  msg: T;
  receivedAt: number;
  receivedAtMonotonic: number;
}

interface MapLoad {
  mapId: string;
  snapshot: ReceivedMessage<SnapshotMsg> | null;
  following: ReceivedMessage[];
}

export class OnlineController extends GameController {
  private readonly api: LobbyApi;
  private sock: ReconnectingSocket | null = null;
  /** 实例权威状态,netStore.connection 只是供 UI 订阅的投影。 */
  private connectionStatus: NetConnection = "idle";
  private disconnectedMarch: MarchReadout | null = null;
  /** destroy 是实例生命终点;异步回包不能把已离开的会话重新入座。 */
  private readonly lifetime = new AbortController();
  private roomId: string | null = null;
  private seatToken: string | null = null;
  #connectionToken: string | null = null;
  /** 首次入座或确认被替换后，下一次手动拨号才可主动归座。 */
  private reconnectId: string | null = null;
  /** 战报与归档共用座位副本中的公开日志前缀。 */
  private gameLog: GameLogPrefix | null = null;
  get publicLogFailure() {
    return this.gameLog === null ? null : this.gameLog.failure;
  }
  seat = -1;
  protected override get mySeat(): number {
    return this.seat;
  }
  /** 当前连接最新的取图请求。快照先到时，后续下行跟随快照等待地图，保留到达次序。 */
  private mapLoad: MapLoad | null = null;
  constructor(
    map: LoadedMap,
    mapId?: string | null,
    private readonly socketOptions: Omit<ReconnectingSocketOptions, "url"> = {},
    private readonly mapSource: MapSource = getMapSource(),
  ) {
    super(map, mapId ?? null);
    // LobbyApi 自取 server-base 单源(#279):地址在调用时读取,大厅改址即时生效
    this.api = new LobbyApi();
    this.sync();
  }

  override redactDiagnosticCredentials(message: string): string {
    if (this.seatToken !== null) message = message.replaceAll(this.seatToken, "[凭证已隐去]");
    if (this.reconnectId !== null) message = message.replaceAll(this.reconnectId, "[凭证已隐去]");
    if (this.#connectionToken !== null)
      message = message.replaceAll(this.#connectionToken, "[凭证已隐去]");
    return message;
  }
  /** 当前连接已用权威摘要(未开局时为 lobby)完成校准。 */
  get sessionReady(): boolean {
    return this.connectionStatus === "open";
  }

  override dispatchIntent(intent: SeatIntent, observedPoint?: string | null): SeatIntentResult {
    if (!this.sessionReady) return { status: "unavailable", reason: "连接未就绪" };
    return super.dispatchIntent(intent, observedPoint);
  }

  protected override commandBlockReason(command?: PlayerCommand): string | null {
    return this.sessionReady ? super.commandBlockReason(command) : "连接未就绪";
  }

  private setConnectionStatus(status: NetConnection): void {
    this.connectionStatus = status;
    useNetStore.getState().setConnection(status);
  }

  /** 先发布本席已校准的可操作状态，再撤下连接遮罩。 */
  private completeCalibration(recovering: boolean): void {
    this.sock!.markCalibrated();
    this.connectionStatus = "open";
    this.sync({ reconnect: recovering });
    useNetStore.getState().setConnection("open");
  }

  private syncPending(): void {
    this.pending = this.outbox.waitingFor(this.decisionPoint);
  }
  /** 我的座位托管中(netStore seats 广播回读,公式单源 myAutoPilotOn)。 */
  get autoPilotOn(): boolean {
    return this.autopilot === undefined ? myAutoPilotOn(useNetStore.getState()) : this.autopilot.on;
  }

  // 命令经当前座位连接提交，按回执与最新决策点更新操作状态。
  protected override submitCommand(cmd: PlayerCommand, decisionPoint: string): void {
    const reason = this.commandBlockReason(cmd);
    if (reason !== null) {
      this.observeBlockedCommand(cmd.type, reason);
      return;
    }
    const sock = this.sock;
    if (!sock?.isOpen) {
      this.observeBlockedCommand(cmd.type, "连接未就绪");
      useGameStore.getState().pushHint("连接未就绪");
      return;
    }
    const roomId = this.roomId;
    if (roomId === null) throw new Error("已连接的玩家缺少房间号");
    if (cmd.type !== "setAutoPilot") this.pending = true;
    this.sendObservedCommand(cmd.type, (id) => {
      sock.send(this.outbox.encode(cmd, roomId, this.seat, decisionPoint, id));
    });
    this.sync(); // 刷新 interactive(pending 期间锁操作)
  }

  // ─── REST(建房/加入/选图/开局;协议与旧 network-client 一致)──
  /** 建房并连接。返回房间信息(供大厅屏渲染)。guohao=房主预设国号(R3-D1 #99,与 joinRoom 同语义)。 */
  async createRoom(opts: {
    seats: number;
    target?: number;
    guohao?: string;
  }): Promise<RoomJoinReply> {
    this.requireLiveSession();
    const reply = await this.api.createRoom(opts, this.lifetime.signal);
    this.requireLiveSession();
    this.adoptRoom(reply);
    return reply;
  }

  /** 按房间码加入并连接。guohao=预设国号(重名时开局由服务器加方位前缀)。 */
  async joinRoom(roomId: string, guohao?: string): Promise<RoomJoinReply> {
    this.requireLiveSession();
    const reply = await this.api.joinRoom(roomId, guohao, this.lifetime.signal);
    this.requireLiveSession();
    this.adoptRoom(reply);
    return reply;
  }

  private managementCredentials(): RoomManagementCredentials {
    if (!this.roomId || !this.seatToken) throw new Error("未入座");
    if (!this.sessionReady || !this.sock?.isOpen || this.#connectionToken === null)
      throw new Error("本席连接未就绪");
    return {
      roomId: this.roomId,
      seatToken: this.seatToken,
      connectionToken: this.#connectionToken,
    };
  }

  /** 房主选图:只发请求;本地换图由 lobby 广播单路径驱动(房主/非房主同路)。 */
  async pickMap(mapId: string): Promise<void> {
    await this.api.pickMap(this.managementCredentials(), mapId);
  }

  async setBotSeat(seat: number, bot: boolean): Promise<void> {
    await this.api.setBotSeat(this.managementCredentials(), seat, bot);
  }

  /** 房主开局:引擎在服务器侧构造,本端只等首帧 snapshot 广播。 */
  async startGame(): Promise<void> {
    await this.api.startGame(this.managementCredentials());
  }

  async dismissRoom(): Promise<void> {
    await this.api.dismissRoom(this.managementCredentials());
  }

  /** 从已收窄的入座回包取凭证并建立 WS;房间字段灌 netStore(大厅屏初渲染)。 */
  private adoptRoom(reply: RoomJoinReply): void {
    this.outbox = new PlayerCommandOutbox();
    this.replica = null;
    this.gameLog = null;
    this.roomId = reply.roomId;
    this.seat = reply.seat;
    this.seatToken = reply.seatToken;
    this.#connectionToken = null;
    this.reconnectId = null;
    this.applyRoomFields(reply);
    useNetStore.getState().setMySeat(this.seat);
    this.connect();
  }

  private requireLiveSession(): void {
    this.lifetime.signal.throwIfAborted();
  }

  /** REST 回包 / 广播里的房间字段 → netStore(lobby 与 snapshot 消息字段同构)。 */
  private applyRoomFields(r: NetRoomFields): void {
    useNetStore.getState().setRoom({
      roomId: r.roomId,
      host: r.host,
      started: r.started,
      mapId: r.mapId,
      customTarget: r.customTarget,
      seats: r.seats,
    });
  }

  // ─── WS 连接(建连与退避重连细节封装在 ReconnectingSocket,这里只接状态与消息)──
  private suspendSession(): void {
    // 只在有效连接断开时记一次。退避和再次拨号期间，旧演出已经撤下。
    if (this.sessionReady) this.disconnectedMarch = this.fx.latestMarch();
    this.forgetCommandRequests(...this.outbox.requestIds);
    this.fx.dropStalledBatch();
  }

  /** 在首次拨号前确定重连身份，即使漏收首帧也可以安全重试。 */
  private connect(): void {
    this.requireLiveSession();
    if (!this.roomId || this.seat < 0 || !this.seatToken) return;
    this.mapLoad = null;
    // 先断开身份,再终止旧 socket/退避链:已捕获的旧订阅也无法再写当前状态。
    const previous = this.sock;
    this.sock = null;
    previous?.close();
    this.suspendSession();
    this.setConnectionStatus("connecting");
    this.sync();
    const credentials = { roomId: this.roomId, seatToken: this.seatToken };
    const id = this.reconnectId === null ? crypto.randomUUID() : this.reconnectId;
    const retry = this.api.wsUrl(credentials, this.seat, { resume: id });
    const initial =
      this.reconnectId === null ? this.api.wsUrl(credentials, this.seat, { claim: id }) : retry;
    this.reconnectId = id;
    const sock = new ReconnectingSocket({
      ...this.socketOptions,
      url: { initial, retry },
    });
    this.sock = sock;
    sock.onStatus((s) => {
      if (this.sock !== sock) return;
      // 换连接后清除旧授权、地图请求和待播消息。SeatDownlink 从最新摘要恢复交付。
      this.#connectionToken = null;
      this.mapLoad = null;
      if (s === "open") {
        this.fx.resetEventFace();
      } else {
        this.suspendSession();
      }
      this.setConnectionStatus(s === "open" ? "calibrating" : s);
      this.sync();
    });
    // #494:重连进度透传 netStore(ConnectionBanner 显示「第 n/N 次」;open 清零归
    // setConnection 单点,见 netStore)。
    sock.onProgress((p) => {
      if (this.sock !== sock) return;
      useNetStore.getState().setReconnect(p);
    });
    sock.onError((isLatestAttempt) => {
      if (this.sock !== sock) return;
      if (this.sessionReady) {
        useNetStore.getState().pushHint("连接异常");
        return;
      }
      // WebSocket 升级拒绝的响应体无法从 WebView 读取。版本错误由健康接口确认。
      void this.api.checkVersion(this.lifetime.signal).catch((error: unknown) => {
        if (error instanceof LobbyVersionError && isLatestAttempt() && !this.sessionReady)
          this.failCalibration(error.message);
      });
    });
    sock.onMessage((data) => {
      if (this.sock !== sock) return;
      const receivedAtMonotonic = performance.now();
      const receivedAt = Date.now();
      const msg = JSON.parse(data) as ServerMsg;
      try {
        const authorization = readConnectionAuthorization(msg);
        if (authorization !== null) {
          if (this.#connectionToken !== null) throw new Error("重复的连接授权");
          this.#connectionToken = authorization;
          return;
        }
      } catch (error) {
        this.failCalibration((error as Error).message);
        return;
      }
      if (this.#connectionToken === null && msg.type !== "replaced" && msg.type !== "error") {
        this.failCalibration("未收到本席连接授权");
        return;
      }
      if (
        (msg.type === "lobby" || msg.type === "snapshot") &&
        !matchesSeatRoom(msg, this.roomId, this.seat)
      ) {
        this.failCalibration("服务器房间信息不完整或与本席不符");
        return;
      }
      this.onMessage(msg, receivedAt, receivedAtMonotonic);
    });
    sock.connect();
  }

  /** 原座恢复:仅重启失败/断线链;忙碌中的重复操作不创建第二条链。 */
  reconnect(): void {
    if (
      this.connectionStatus !== "closed" &&
      this.connectionStatus !== "gaveUp" &&
      this.connectionStatus !== "failed"
    )
      return;
    this.connect();
  }

  private onMessage(
    msg: ServerMsg,
    receivedAt: number,
    receivedAtMonotonic = performance.now(),
  ): void {
    if (msg.type === "replaced") {
      this.reconnectId = null;
      this.outbox = new PlayerCommandOutbox();
      this.failCalibration(`${SEAT_REPLACED}。点「重新连接」取回座位`);
      return;
    }
    if (msg.type === "submissionResult") {
      if (!this.outbox.acknowledge(msg)) return;
      this.observeCommandResult(msg, receivedAtMonotonic);
      if (msg.outcome === "rejected") useGameStore.getState().pushHint(msg.reason);
      this.syncPending();
      this.sync();
      return;
    }
    const load = this.mapLoad;
    if (load?.snapshot && msg.type !== "dismissed" && msg.type !== "error") {
      load.following.push({ msg, receivedAt, receivedAtMonotonic });
      return;
    }
    if (msg.type === "lobby") {
      // lobby/snapshot 两种消息都带完整 NetRoomFields(ServerMsg 已声明),直接透传
      const previousAutoPilot = this.autoPilotOn;
      this.applyRoomFields(msg);
      // 房主换图可回到已加载的图，此时撤销在途请求即可。
      if (msg.mapId && msg.mapId !== this.loadedMapId) void this.rebuildForMap(msg.mapId);
      else this.mapLoad = null;
      // started 元数据不是对局摘要;未开局 lobby 本身就是完整房间校准。
      if (!msg.started && this.connectionStatus === "calibrating") {
        this.completeCalibration(false);
      } else if (this.autoPilotOn !== previousAutoPilot) this.sync();
      return;
    }
    if (msg.type === "snapshot") {
      if (!msg.started || msg.mapId === null) {
        this.failCalibration("服务器对局摘要缺少开局或地图信息");
        return;
      }
      if (msg.mapId !== this.loadedMapId) {
        const snapshot = { msg, receivedAt, receivedAtMonotonic };
        if (load?.mapId === msg.mapId) load.snapshot = snapshot;
        else void this.rebuildForMap(msg.mapId, snapshot);
        this.setConnectionStatus("calibrating");
        this.sync();
        return;
      }
      this.mapLoad = null;
      const firstSummary = this.seatSnapshot === null;
      if (!firstSummary && this.seatSnapshot?.gameId !== msg.gameId) {
        this.finishMatch();
        useGameStore.getState().pushHint("房间已换局，原局操作已失效", "info");
      }
      this.applyRoomFields(msg);
      const recovering = this.connectionStatus === "calibrating";
      this.acceptSeatSummary(msg, receivedAtMonotonic, recovering, this.disconnectedMarch);
      this.disconnectedMarch = null;
      const retries = recovering ? this.outbox.unacknowledged : [];
      this.syncPending();
      this.anchorGameLog(msg, receivedAt, receivedAtMonotonic);
      this.completeCalibration(recovering);
      if (retries.length > 0) {
        if (this.sock === null) throw new Error("重连摘要缺少原座连接");
        for (const retry of retries) this.sock.send(retry);
      }
      if (firstSummary) useGameStore.getState().setScreen("game");
      return;
    }
    if (msg.type === "gameLog") {
      this.appendGameLog(msg, receivedAt, receivedAtMonotonic);
      return;
    }
    if (msg.type === "events") {
      // 等待重连摘要的旧批不进入本次校准。
      if (!this.sessionReady) return;
      this.acceptSeatEvents(msg, receivedAtMonotonic);
      this.syncPending();
      this.sync();
      return;
    }
    if (msg.type === "dismissed") {
      const snapshot = this.seatSnapshot;
      if (snapshot !== null) recordGameDiagnosticError(this, snapshot.gameId, "房主已解散房间");
      this.destroy();
      useNetStore.getState().reset();
      useNetStore.getState().setDismissed();
      useGameStore.getState().reset("lobby");
      return;
    }
    if (this.outbox.matchesRequest(msg.requestId)) {
      // 通用错误未确认裁决结果；保留原提交与诊断配对，重连摘要后查询原结果。
      this.failCalibration(msg.error);
      return;
    }
    this.observeCommandResult(msg, receivedAtMonotonic);
    // 恢复时收到明确拒绝即终止本次尝试;普通局内命令错误仍沿提示通路。
    if (!this.sessionReady) {
      this.failCalibration(msg.error);
      return;
    }
    useGameStore.getState().pushHint(msg.error);
  }

  private failCalibration(reason: string): void {
    // 断开后诊断仍会读取失败原因，先用本次连接的凭证脱敏。
    const failure = this.redactDiagnosticCredentials(reason);
    const sock = this.sock;
    this.sock = null;
    this.#connectionToken = null;
    sock?.close();
    this.mapLoad = null;
    this.suspendSession();
    this.syncPending();
    this.connectionStatus = "failed";
    useNetStore.getState().setConnectionFailure(failure);
    this.sync();
  }

  private anchorGameLog(msg: SnapshotMsg, receivedAt: number, receivedAtMonotonic: number): void {
    const identity: GameArchiveIdentity = { gameId: msg.gameId, mode: "online", mapId: msg.mapId };
    this.gameLog = {
      identity,
      failure: null,
    };
    this.observeAuthorityLog({
      gameId: msg.gameId,
      at: receivedAtMonotonic,
      source: "snapshot",
      offset: 0,
      count: msg.log.length,
    });
    void archiveGameLog(identity, msg.log, receivedAt).catch(this.reportArchiveFailure);
  }

  private appendGameLog(msg: GameLogMsg, receivedAt: number, receivedAtMonotonic: number): void {
    const prefix = this.gameLog;
    const replica = this.replica;
    if (
      !this.sessionReady ||
      replica === null ||
      prefix === null ||
      prefix.identity.gameId !== msg.gameId
    ) {
      this.reportLogError("收到未校准或非本局的日志增量");
      return;
    }
    if (prefix.failure !== null) return;
    let added: ReturnType<typeof appendSeatReplicaLog>;
    try {
      added = appendSeatReplicaLog(replica, msg);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.reportLogError(message);
      // 日志断档不阻断本席操作。播报与战报共用一次原座校准，旧页重试不能重拨新连接。
      prefix.failure = {
        message: "公开日志断档，重试将重新连接本席",
        retry: () => {
          if (this.gameLog === prefix && this.sessionReady) this.connect();
        },
      };
      this.sync();
      return;
    }
    if (added === null) return;
    const { offset, lines } = added;
    this.observeAuthorityLog({
      gameId: msg.gameId,
      at: receivedAtMonotonic,
      source: "tail",
      offset,
      count: lines.length,
    });
    void archiveGameLogTail(prefix.identity, offset, lines, receivedAt).catch(
      this.reportArchiveFailure,
    );
    this.sync();
  }

  private reportLogError(message: string): void {
    const snapshot = this.seatSnapshot;
    if (snapshot !== null) recordGameDiagnosticError(this, snapshot.gameId, message);
    console.error(`[logArchive] ${message}`);
  }

  private reportArchiveFailure(error: unknown): void {
    console.error("[logArchive] 联机日志归档失败:", error);
  }

  /** 地图就位后恢复座位摘要，再按原顺序处理随后到达的下行。 */
  private async rebuildForMap(
    mapId: string,
    snapshot: ReceivedMessage<SnapshotMsg> | null = null,
  ): Promise<void> {
    const load: MapLoad = { mapId, snapshot, following: [] };
    this.mapLoad = load;
    let map: LoadedMap;
    try {
      map = await loadMapById(this.mapSource, mapId);
    } catch (err) {
      if (this.mapLoad !== load) return;
      this.mapLoad = null;
      const reason = `加载地图失败:${(err as Error).message}`;
      if (load.snapshot) this.failCalibration(reason);
      else useNetStore.getState().pushHint(reason);
      return;
    }
    if (this.mapLoad !== load) return;
    this.mapLoad = null;
    // 换图收回旧几何上的在途演出，保持事件到达序连续。
    abandonAllMarches();
    this.fx.voidQueuedForBoardSwap();
    this.loadedMapId = mapId;
    this.map = map;
    if (load.snapshot === null) {
      this.replica = null;
      this.sync();
      return;
    }
    for (const frame of [load.snapshot, ...load.following]) {
      this.onMessage(frame.msg, frame.receivedAt, frame.receivedAtMonotonic);
    }
  }

  destroy(): void {
    if (this.lifetime.signal.aborted) return;
    this.lifetime.abort(new Error("联机会话已结束"));
    this.disconnectedMarch = null;
    this.#connectionToken = null;
    this.mapLoad = null;
    super.destroy(); // 基类退订行军会话订阅(#611)
    // socket.close 内部先置 closedByUs 再关:onclose 不触发重连,退避定时器一并清
    const sock = this.sock;
    this.sock = null;
    sock?.close();
    this.gameLog = null;
    this.seatToken = null;
    this.reconnectId = null;
    this.releaseSeat();
    this.setConnectionStatus("idle");
  }
}
