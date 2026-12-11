// 联机接入房间、恢复原座和加载静态地图。局内数据经座位摘要、事件和回执推进。
import type { LoadedMap } from "@dafung/core/engine/board-loader";
import { loadMapById } from "@dafung/core/engine/map-source";
import type { GameArchiveIdentity } from "@app/game-diagnostic-record";
import { finishGameDiagnostics, recordGameDiagnosticError } from "@app/game-diagnostics";
import { archiveGameLog, archiveGameLogTail } from "@app/gameLogArchive";
import { FetchMapSource } from "@app/map-sources";
import { useGameStore } from "@app/store/gameStore";
import {
  myAutoPilotOn,
  useNetStore,
  type NetConnection,
  type NetRoomFields,
} from "@app/store/netStore";
import { LobbyApi, LobbyVersionError, type RoomJoinReply } from "@app/net/lobby-api";
import { ReconnectingSocket, type ReconnectingSocketOptions } from "@app/net/reconnecting-socket";
// wire 协议编解码单源(#429):下行消息类型(ServerMsg)与上行编码从这里 import——
// 依赖方向 app → scripts(local.ts import room 先例成立),双端形状只有一份。
import type { PlayerCommand, GameLogMsg, ServerMsg, SnapshotMsg } from "@dafung/core/protocol/wire";
import type { SeatIntent, SeatIntentResult } from "@dafung/core/protocol/seat-interaction";
import { appendSeatReplicaLog } from "@dafung/core/protocol/seat-replica";
import { abandonAllMarches } from "@app/fx/useMarch";
import { setController } from "./registry";
import { PlayerCommandOutbox } from "@dafung/core/protocol/player-command-outbox";
import { GameController } from "./controller";

export type { RoomJoinReply };

interface GameLogPrefix {
  identity: GameArchiveIdentity;
  missing: boolean;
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
  /** destroy 是实例生命终点;异步回包不能把已离开的会话重新入座。 */
  private readonly lifetime = new AbortController();
  private roomId: string | null = null;
  private seatToken: string | null = null;
  /** 战报与归档共用座位副本中的公开日志前缀。 */
  private gameLog: GameLogPrefix | null = null;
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
  ) {
    super(map, mapId ?? null);
    // LobbyApi 自取 server-base 单源(#279):地址在调用时读取,大厅改址即时生效
    this.api = new LobbyApi();
    this.sync();
  }

  override redactDiagnosticCredentials(message: string): string {
    return this.seatToken === null ? message : message.replaceAll(this.seatToken, "[凭证已隐去]");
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

  private clearPending(): void {
    this.pending = this.outbox.waitingFor(this.decisionPoint);
    useNetStore.getState().setPending(this.pending);
  }
  /** 我的座位托管中(netStore seats 广播回读,公式单源 myAutoPilotOn)。 */
  get autoPilotOn(): boolean {
    return this.autopilot === undefined ? myAutoPilotOn(useNetStore.getState()) : this.autopilot.on;
  }

  // ─── 命令入口:发 WS,状态由服务器广播 snapshot 驱动 ───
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
    if (cmd.type !== "setAutoPilot") {
      this.pending = true;
      useNetStore.getState().setPending(true);
    }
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

  /** 房主选图:只发请求;本地换图由 lobby 广播单路径驱动(房主/非房主同路)。 */
  async pickMap(mapId: string): Promise<void> {
    if (!this.roomId || !this.seatToken) throw new Error("未入座");
    await this.api.pickMap({ roomId: this.roomId, seatToken: this.seatToken }, mapId);
  }

  async setBotSeat(seat: number, bot: boolean): Promise<void> {
    if (!this.roomId || !this.seatToken) throw new Error("未入座");
    await this.api.setBotSeat({ roomId: this.roomId, seatToken: this.seatToken }, seat, bot);
  }

  /** 房主开局:引擎在服务器侧构造,本端只等首帧 snapshot 广播。 */
  async startGame(): Promise<void> {
    if (!this.roomId || !this.seatToken) throw new Error("未入座");
    await this.api.startGame({ roomId: this.roomId, seatToken: this.seatToken });
  }

  /** 从已收窄的入座回包取凭证并建立 WS;房间字段灌 netStore(大厅屏初渲染)。 */
  private adoptRoom(reply: RoomJoinReply): void {
    this.outbox = new PlayerCommandOutbox();
    this.replica = null;
    this.gameLog = null;
    this.roomId = reply.roomId;
    this.seat = reply.seat;
    this.seatToken = reply.seatToken;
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
      mapId: r.mapId ?? null,
      seats: r.seats ?? [],
    });
  }

  // ─── WS 连接(建连与退避重连细节封装在 ReconnectingSocket,这里只接状态与消息)──
  /** 建立带自动重连的 WS(重连沿用原 seatToken 重升级——ADR-0002:token 夺回座位,
   *  重连成功后首帧 snapshot 照常 hydrate,与正常入座同路径)。 */
  private connect(): void {
    this.requireLiveSession();
    if (!this.roomId || this.seat < 0 || !this.seatToken) return;
    this.mapLoad = null;
    // 先断开身份,再终止旧 socket/退避链:已捕获的旧订阅也无法再写当前状态。
    const previous = this.sock;
    this.sock = null;
    previous?.close();
    this.forgetCommandRequests(...this.outbox.requestIds);
    this.fx.dropStalledBatch();
    this.setConnectionStatus("connecting");
    this.sync();
    const sock = new ReconnectingSocket({
      ...this.socketOptions,
      url: this.api.wsUrl({ roomId: this.roomId, seatToken: this.seatToken }, this.seat),
    });
    this.sock = sock;
    sock.onStatus((s) => {
      if (this.sock !== sock) return;
      // 连接纪元变更后，旧地图请求与随车下行同时失效。
      this.mapLoad = null;
      // 底层状态映射为控制器恢复状态后投影到 netStore,connected 由 store 派生。
      // 断线边界(s!=="open")废弃在途事件批(#385):断线前收到但未随快照
      // 消费的暂存批不在重连后补播;重连成功(#388 重连语义=整房摘要+清批)则把事件面
      // 整体归零(暂存批+到达计数+演出消费游标)——重连前的旧批不被当新批消费,状态
      // 唯一来源 = 紧随其后的整房摘要(ADR-0020 决策 4;服务器重启旧批重发的归口在
      // server.ts 恢复登记,见 seenBatches 恢复基线)。
      if (s === "open") {
        this.fx.resetEventFace();
      } else {
        this.forgetCommandRequests(...this.outbox.requestIds);
        this.fx.dropStalledBatch();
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
    sock.onError(() => {
      if (this.sock !== sock) return;
      if (this.sessionReady) {
        useNetStore.getState().pushHint("连接异常");
        return;
      }
      // WebSocket 升级拒绝的响应体无法从 WebView 读取。版本错误由健康接口确认。
      void this.api.checkVersion(this.lifetime.signal).catch((error: unknown) => {
        if (error instanceof LobbyVersionError && this.sock === sock && !this.sessionReady)
          this.failCalibration(error.message);
      });
    });
    sock.onMessage((data) => {
      if (this.sock !== sock) return;
      const receivedAtMonotonic = performance.now();
      const receivedAt = Date.now();
      this.onMessage(JSON.parse(data) as ServerMsg, receivedAt, receivedAtMonotonic);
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
    if (msg.type === "submissionResult") {
      if (!this.outbox.acknowledge(msg)) return;
      this.observeCommandResult(msg, receivedAtMonotonic);
      if (msg.outcome === "rejected") useGameStore.getState().pushHint(msg.reason);
      this.clearPending();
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
        this.setConnectionStatus("open");
        this.sync();
      } else if (this.autoPilotOn !== previousAutoPilot) this.sync();
      return;
    }
    if (msg.type === "snapshot") {
      if (msg.mapId === null) throw new Error("联机对局摘要缺少地图");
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
        finishGameDiagnostics(this, () => this.discardPresentation());
        this.forgetCommandRequests(...this.outbox.requestIds);
      }
      this.applyRoomFields(msg);
      const recovering = this.connectionStatus === "calibrating";
      this.acceptSeatSummary(msg, receivedAtMonotonic, recovering);
      const retries = recovering ? this.outbox.unacknowledged : [];
      this.clearPending();
      // 先发布校准后的座位视图，再撤掉连接遮罩。
      this.connectionStatus = "open";
      this.sync({ reconnect: recovering });
      useNetStore.getState().setConnection("open");
      this.anchorGameLog(msg, receivedAt, receivedAtMonotonic);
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
      this.clearPending();
      this.sync();
      return;
    }
    if (msg.type === "dismissed") {
      const snapshot = this.seatSnapshot;
      if (snapshot !== null) recordGameDiagnosticError(this, snapshot.gameId, "房主已解散房间");
      this.destroy();
      useNetStore.getState().setDismissed();
      useGameStore.getState().pushHint("房主已解散房间");
      // 回大厅屏展示解散面板(对照旧 dismissed → 800ms 后回连接屏)
      useGameStore.getState().setScreen("lobby");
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
    const sock = this.sock;
    this.sock = null;
    sock?.close();
    this.mapLoad = null;
    this.forgetCommandRequests(...this.outbox.requestIds);
    this.fx.dropStalledBatch();
    this.clearPending();
    this.connectionStatus = "failed";
    useNetStore.getState().setConnectionFailure(reason);
    this.sync();
  }

  private anchorGameLog(msg: SnapshotMsg, receivedAt: number, receivedAtMonotonic: number): void {
    const identity: GameArchiveIdentity = { gameId: msg.gameId, mode: "online", mapId: msg.mapId };
    this.gameLog = {
      identity,
      missing: false,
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
    if (prefix.missing) return;
    let added: ReturnType<typeof appendSeatReplicaLog>;
    try {
      added = appendSeatReplicaLog(replica, msg);
    } catch (error) {
      prefix.missing = true;
      this.reportLogError((error as Error).message);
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
    let data: import("@dafung/core/engine/board-loader").MapData;
    try {
      ({ map, data } = await this.loadMapBundle(mapId));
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
    setController(this, data);
    if (load.snapshot === null) {
      this.replica = null;
      this.sync();
      return;
    }
    for (const frame of [load.snapshot, ...load.following]) {
      this.onMessage(frame.msg, frame.receivedAt, frame.receivedAtMonotonic);
    }
  }

  /** 换图取材(清单回查 + 地图加载):rebuildForMap 的取图步,单独成方法 = 测试注入缝
   *  (bun 单测覆写本方法即可驱动 rebuildForMap,不触网)。 */
  private async loadMapBundle(
    mapId: string,
  ): Promise<{ map: LoadedMap; data: import("@dafung/core/engine/board-loader").MapData }> {
    const source = new FetchMapSource();
    const data = await source.loadMapData(mapId);
    const map = await loadMapById(source, mapId);
    return { map, data };
  }

  destroy(): void {
    if (this.lifetime.signal.aborted) return;
    this.lifetime.abort(new Error("联机会话已结束"));
    this.mapLoad = null;
    super.destroy(); // 基类退订行军会话订阅(#611)
    // socket.close 内部先置 closedByUs 再关:onclose 不触发重连,退避定时器一并清
    const sock = this.sock;
    this.sock = null;
    sock?.close();
    this.gameLog = null;
    this.outbox = new PlayerCommandOutbox();
    this.clearPending();
    this.setConnectionStatus("idle");
  }
}
