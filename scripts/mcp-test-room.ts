import type { LoadedMap } from "@dafung/core/engine/board-loader";
import type { GameEvent } from "@dafung/core/engine/game-events";
import type { RoomSeatCredentials } from "@dafung/core/protocol/lobby-api";
import type { SeatIntent } from "@dafung/core/protocol/seat-interaction";
import { readSeatDetails } from "@dafung/core/protocol/seat-queries";
import {
  dispatchInbound,
  dismissedMsg,
  errorMsg,
  type InboundMsg,
  type PlayerSubmission,
  type ServerMsg,
  type SubmissionResultMsg,
} from "@dafung/core/protocol/wire";
import { RoomError, RoomRegistry, type CreateRoomConfig } from "@dafung/core/room/room";
import type { RoomPersistence } from "@dafung/core/room/room-persistence";
import { lobbyView } from "@dafung/core/room/seat-projection";
import { createClock } from "@sinonjs/fake-timers";
import { createMemorySocketPair, type MemoryHostEnd } from "../apps/client/src/app/net/transport";
import { HeadlessPlayer } from "./headless-player";
import type { McpSeatDecision } from "./mcp-seat-decision";
import { McpSeatWait } from "./mcp-seat-wait";
import { OnlineClient } from "./online-client";

type Reply = SubmissionResultMsg | Extract<ServerMsg, { type: "error" }>;
export type McpSeatNotice = Extract<
  GameEvent,
  { kind: "peekApplied" | "treasureTraded" | "bankruptcySettled" | "bankruptcySwept" }
>;

const EVENT_PAGE_SIZE = 32;
const RETAINED_EVENT_COUNT = 256;

interface SeatEvents {
  id: string;
  batchesRead: number;
  count: number;
  recent: GameEvent[];
}

interface SeatConnection {
  socket: OnlineClient;
  host: MemoryHostEnd;
  player: HeadlessPlayer;
  playing: boolean;
  events: SeatEvents;
  wait: McpSeatWait<McpSeatDecision, McpSeatNotice>;
  sent: InboundMsg | null;
}

export class EventCursorExpired extends RoomError {
  constructor() {
    super(409, "事件游标已过期，请省略游标调用 observe_seat，从当前座位摘要续接");
  }
}

function eventPage(
  { socket, player, events: stream }: SeatConnection,
  cursor?: string,
  untilCursor?: string,
) {
  // 批可能合并许多事件。分页和过期都以席位实际收到的事件数为单位。
  for (; stream.batchesRead < socket.batches.length; stream.batchesRead++) {
    const { events } = socket.batches[stream.batchesRead];
    stream.count += events.length;
    stream.recent.push(...events.slice(-RETAINED_EVENT_COUNT));
    if (stream.recent.length > RETAINED_EVENT_COUNT)
      stream.recent.splice(0, stream.recent.length - RETAINED_EVENT_COUNT);
  }
  const { count, recent } = stream;
  const earliest = count - recent.length;
  const encode = (offset: number) => `${player.roomId}:${player.seat}:${stream.id}:${offset}`;
  function decode(value: string): number {
    const match = /^([^:]+):(\d+):([a-f0-9-]+):(\d+)$/.exec(value);
    if (match === null) throw new RoomError(400, "事件游标格式无效");
    const [, roomId, seat, id, position] = match;
    if (roomId !== player.roomId || seat !== String(player.seat))
      throw new RoomError(400, "事件游标属于其他房间或座位");
    if (id !== stream.id) throw new EventCursorExpired();
    const offset = Number(position);
    if (!Number.isSafeInteger(offset) || offset > count)
      throw new RoomError(400, "事件游标超出本席已到达范围");
    if (offset < earliest) throw new EventCursorExpired();
    return offset;
  }

  if (cursor === undefined && untilCursor !== undefined)
    throw new RoomError(400, "untilEventCursor 需与 eventCursor 一起提供");
  const from = cursor === undefined ? Math.max(earliest, count - EVENT_PAGE_SIZE) : decode(cursor);
  const next =
    untilCursor === undefined ? Math.min(count, from + EVENT_PAGE_SIZE) : decode(untilCursor);
  if (next < from || next - from > EVENT_PAGE_SIZE)
    throw new RoomError(400, "事件重读范围必须在一页内且起点不晚于终点");
  return {
    events: recent.slice(from - earliest, next - earliest),
    eventFromCursor: encode(from),
    eventCursor: encode(next),
    hasMoreEvents: next < count,
  };
}

/** 决策、回合与公开余额供每次观察读取。较大的沙盘、资产与对局日志各有查询入口。 */
function decisionView({ snapshot, decisionOptions, ...interaction }: HeadlessPlayer["view"]) {
  return {
    ...interaction,
    // 其余候选由对应的交互视图交付。
    decisionOptions:
      decisionOptions?.kind === "landDecision" || decisionOptions?.kind === "recruitment"
        ? decisionOptions
        : undefined,
    snapshot: {
      gameId: snapshot.gameId,
      phase: snapshot.phase,
      setupPhase: snapshot.setupPhase,
      turnPhase: snapshot.turnPhase,
      turnNumber: snapshot.turnNumber,
      round: snapshot.round,
      activeIndex: snapshot.activeIndex,
      decisionOwner: snapshot.decisionOwner,
      currentSetupPlayerIndex: snapshot.currentSetupPlayerIndex,
      offeredCapitals: snapshot.offeredCapitals,
      pendingLand: snapshot.pendingLand,
      pendingDebt: snapshot.pendingDebt,
      lastLandOutcome: snapshot.lastLandOutcome,
      reaction: snapshot.pendingReaction === null ? null : snapshot.pendingReaction.view,
      targetNetWorth: snapshot.targetNetWorth,
      isOver: snapshot.isOver,
      winner: snapshot.winner,
      winReason: snapshot.winReason,
      logCount: snapshot.logCount,
      players: snapshot.players.map((player) => ({
        id: player.id,
        guohao: player.guohao,
        position: player.position,
        capitalIndex: player.capitalIndex,
        cash: player.cash,
        netWorth: player.netWorth,
        stamina: player.stamina,
        isBankrupt: player.isBankrupt,
        jinnangHandCount: player.jinnangHandCount,
      })),
    },
  };
}

/** 下行合并拍在房间变化时已排队。等该拍完成后，下一次观察即可读到副本。 */
const afterDownlink = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** 每间 MCP 测试房持有自己的注册表和时钟。座位数据只来自认证连接。 */
export class McpTestRoom {
  readonly host: RoomSeatCredentials;
  readonly clockToken = crypto.randomUUID();
  private readonly clock = createClock(0);
  private readonly now = () => this.clock.now;
  private readonly registry: RoomRegistry;
  private readonly players = new Map<number, HeadlessPlayer>();
  private readonly connections = new Map<number, SeatConnection>();
  private readonly broadcast = () => this.registry.transportBroadcast(this.host.roomId);

  constructor(persistence: RoomPersistence, config: CreateRoomConfig) {
    this.registry = new RoomRegistry(persistence, undefined, undefined, {
      clock: {
        now: this.now,
        setTimeout: this.clock.setTimeout,
        clearTimeout: (id) =>
          this.clock.clearTimeout(id as ReturnType<typeof this.clock.setTimeout>),
      },
    });
    const { room, seat, token } = this.registry.createRoom(config);
    this.host = { roomId: room.roomId, seat, seatToken: token };
    this.connect(this.host);
  }

  join(guohao?: string): RoomSeatCredentials {
    const { roomId } = this.host;
    const { seat, token } = this.registry.joinSeat(roomId, guohao);
    const credentials = { roomId, seat, seatToken: token };
    this.connect(credentials);
    return credentials;
  }

  pickMap(credentials: RoomSeatCredentials, mapId: string, mapIds: Set<string>): void {
    this.authenticate(credentials);
    this.registry.setMap(credentials.roomId, mapId, credentials.seatToken, mapIds);
    this.broadcast();
  }

  async start(credentials: RoomSeatCredentials, loadMap: (mapId: string) => LoadedMap) {
    this.authenticate(credentials);
    await this.registry.startGame(
      credentials.roomId,
      credentials.seatToken,
      this.broadcast,
      loadMap,
    );
    await Promise.all([...this.connections.values()].map((connection) => this.hydrate(connection)));
  }

  async reconnect(credentials: RoomSeatCredentials, onAttached?: () => void): Promise<void> {
    const connection = this.connect(credentials);
    onAttached?.();
    if (connection.socket.snapshot !== null) await this.hydrate(connection);
  }

  private connect(credentials: RoomSeatCredentials): SeatConnection {
    this.authenticate(credentials);
    const { roomId, seat, seatToken } = credentials;
    const pair = createMemorySocketPair(seat);
    const url = new URL("ws://localhost/ws");
    url.search = new URLSearchParams({ room: roomId, seat: String(seat) }).toString();
    const socket = OnlineClient.attach(url.href, pair.client, this.now);
    const player = this.players.get(seat) ?? new HeadlessPlayer(roomId, seat);
    const connection: SeatConnection = {
      socket,
      host: pair.host,
      player,
      playing: false,
      events: { id: crypto.randomUUID(), batchesRead: 0, count: 0, recent: [] },
      wait: new McpSeatWait(),
      sent: null,
    };
    const previous = this.connections.get(seat);
    pair.host.onClientClose(() => {
      if (this.connections.get(seat) !== connection) return;
      this.connections.delete(seat);
      this.registry.disconnectSeat(roomId, seat);
      void this.registry.markSeatOffline(
        roomId,
        seat,
        new Set(this.connections.keys()),
        this.broadcast,
      );
    });
    pair.host.onClientMessage((raw) => {
      connection.sent = JSON.parse(raw) as InboundMsg;
      const send = (frame: string) => {
        if (pair.host.open) pair.host.send(frame);
      };
      void dispatchInbound(
        raw,
        {
          submit: (submission) =>
            this.registry.submitFromSeat(roomId, seat, submission, this.broadcast),
        },
        { sendCommandResult: send },
      ).then((result) => {
        if (!result.ok)
          send(
            errorMsg(result.message, result.reason === "rejected" ? result.requestId : undefined),
          );
      });
    });
    this.registry.connectSeat(roomId, seat, seatToken, pair.host);
    this.players.set(seat, player);
    this.connections.set(seat, connection);
    previous?.socket.close();
    this.broadcast();
    return connection;
  }

  disconnect(credentials: RoomSeatCredentials): void {
    this.connectedSeat(credentials).socket.close();
  }

  /** 绑定本次入座的连接。重连会关闭旧端点，弱引用允许旧端点随房间释放。 */
  captureSeatDisconnect(credentials: RoomSeatCredentials): () => void {
    const socket = new WeakRef(this.connectedSeat(credentials).socket);
    return () => socket.deref()?.close();
  }

  seatWait(credentials: RoomSeatCredentials): McpSeatWait<McpSeatDecision, McpSeatNotice> {
    return this.connectedSeat(credentials).wait;
  }

  observe(credentials: RoomSeatCredentials, eventCursor?: string, untilEventCursor?: string) {
    const connection = this.connectedSeat(credentials);
    const session = this.registry.get(credentials.roomId);
    if (session === undefined) throw new Error("已认证座位缺少房间");
    const room = lobbyView(session, new Set(this.connections.keys()));
    const nowMs = this.now();
    const view = room.started ? decisionView(this.playingSeat(connection).view) : null;
    return { room, nowMs, view, ...eventPage(connection, eventCursor, untilEventCursor) };
  }

  readBoard(credentials: RoomSeatCredentials, tileIndices?: readonly number[]) {
    const { board } = this.playingSeat(this.connectedSeat(credentials));
    if (tileIndices === undefined) return { board };
    const requested = new Set(tileIndices);
    for (const tileIndex of requested) {
      if (
        !Number.isSafeInteger(tileIndex) ||
        tileIndex < 0 ||
        board.cities[tileIndex] === undefined
      )
        throw new RoomError(400, `当前沙盘没有城格 ${tileIndex}`);
    }
    return {
      board: { ...board, cities: board.cities.filter(({ tile }) => requested.has(tile.index)) },
    };
  }

  readSeatDetails(credentials: RoomSeatCredentials, targetSeat?: number) {
    const { snapshot, seat } = this.playingSeat(this.connectedSeat(credentials)).view;
    const details = readSeatDetails(snapshot.players, seat);
    if (targetSeat === undefined) return details;
    const target = details.warlords[targetSeat];
    if (!Number.isSafeInteger(targetSeat) || targetSeat < 0 || target === undefined)
      throw new RoomError(400, `当前对局没有座位 ${targetSeat}`);
    return { warlords: [target], hand: targetSeat === seat ? details.hand : [] };
  }

  readLog(
    credentials: RoomSeatCredentials,
    offset: number,
    limit: number,
    format: "brief" | "structured",
  ) {
    const { snapshot } = this.playingSeat(this.connectedSeat(credentials)).view;
    const { gameId, log, logCount } = snapshot;
    if (offset > logCount) throw new RoomError(400, `日志行号 ${offset} 超出末尾游标 ${logCount}`);
    const nextOffset = Math.min(offset + limit, logCount);
    const entries = log.slice(offset, nextOffset).map((line, index) => {
      const { round, turn, player, category, brief, amount, ts, detail } = line;
      const entry = { offset: offset + index, round, turn, player, category, brief, amount };
      return format === "brief" ? entry : { ...entry, ts, detail };
    });
    return { gameId, offset, nextOffset, logCount, hasMore: nextOffset < logCount, entries };
  }

  async act(credentials: RoomSeatCredentials, intent: SeatIntent, observedPoint?: string | null) {
    const connection = this.connectedSeat(credentials);
    const player = this.playingSeat(connection);
    const previous = connection.sent;
    const outcome = player.act(intent, observedPoint);
    if (outcome.status !== "submitted") return outcome;
    const sent = connection.sent;
    if (sent === null || sent === previous || sent.requestId === undefined)
      throw new Error("座位意图缺少已发送的提交");
    const receipt = await this.readReply(connection, sent.submission.submissionId, sent.requestId);
    return { ...outcome, receipt, submission: sent.submission };
  }

  async submit(credentials: RoomSeatCredentials, submission: PlayerSubmission) {
    const connection = this.connectedSeat(credentials);
    this.playingSeat(connection);
    connection.socket.sendSubmission(submission);
    return this.readReply(connection, submission.submissionId);
  }

  async advance(clockToken: string, ms: number): Promise<number> {
    if (clockToken !== this.clockToken) throw new RoomError(403, "测试房时钟鉴权失败");
    if (!Number.isSafeInteger(this.clock.now + ms)) throw new RoomError(400, "测试房时钟超出范围");
    await this.clock.tickAsync(ms);
    await afterDownlink();
    return this.clock.now;
  }

  dismiss(credentials: RoomSeatCredentials): void {
    this.authenticate(credentials);
    const roomId = this.registry.dismissRoom(credentials.roomId, credentials.seatToken);
    for (const { host } of this.connections.values()) host.send(dismissedMsg(roomId));
    this.close();
  }

  close(): void {
    this.clock.reset();
    for (const { host } of this.connections.values()) host.close();
    this.connections.clear();
    this.players.clear();
  }

  private authenticate({ roomId, seat, seatToken }: RoomSeatCredentials): void {
    if (!this.registry.validateSeat(roomId, seat, seatToken))
      throw new RoomError(401, "座位鉴权失败");
  }

  private connectedSeat(credentials: RoomSeatCredentials): SeatConnection {
    this.authenticate(credentials);
    const connection = this.connections.get(credentials.seat);
    if (connection === undefined) throw new RoomError(409, "座位连接已关闭，请使用原凭证重连");
    return connection;
  }

  private async hydrate(connection: SeatConnection): Promise<void> {
    await connection.player.connect(connection.socket);
    connection.playing = true;
  }

  private playingSeat(connection: SeatConnection): HeadlessPlayer {
    if (!connection.playing) throw new RoomError(409, "对局未开始");
    return connection.player;
  }

  private async readReply(connection: SeatConnection, submissionId: string, requestId?: number) {
    const response = await connection.socket.waitFor<Reply>(
      (frame) =>
        (frame.type === "submissionResult" &&
          frame.submissionId === submissionId &&
          frame.requestId === requestId) ||
        (frame.type === "error" && frame.requestId === requestId),
      "玩家提交回执",
      5_000,
    );
    if (response.type === "error") throw new Error(response.error);
    await afterDownlink();
    return response;
  }
}
