import type { LoadedMap } from "@dafung/core/engine/board-loader";
import type { RoomSeatCredentials } from "@dafung/core/protocol/lobby-api";
import type { SeatIntent } from "@dafung/core/protocol/seat-interaction";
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
import { OnlineClient } from "./online-client";

type Reply = SubmissionResultMsg | Extract<ServerMsg, { type: "error" }>;

interface SeatConnection {
  socket: OnlineClient;
  host: MemoryHostEnd;
  player: HeadlessPlayer;
  playing: boolean;
  eventCursor: number;
  sent: InboundMsg | null;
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

  async reconnect(credentials: RoomSeatCredentials): Promise<void> {
    const connection = this.connect(credentials);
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
      eventCursor: 0,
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

  observe(credentials: RoomSeatCredentials, details: boolean) {
    const connection = this.connectedSeat(credentials);
    const session = this.registry.get(credentials.roomId);
    if (session === undefined) throw new Error("已认证座位缺少房间");
    const room = lobbyView(session, new Set(this.connections.keys()));
    const nowMs = this.now();
    if (!room.started) return { room, nowMs, view: null, events: [] };
    const player = this.playingSeat(connection);
    const view = player.view;
    const { events: _events, ...snapshot } = view.snapshot;
    const batches = connection.socket.batches;
    const events = batches.slice(connection.eventCursor).flatMap((batch) => batch.events);
    const queries = details ? { details: player.queries } : {};
    connection.eventCursor = batches.length;
    return { room, nowMs, view: { ...view, snapshot }, events, ...queries };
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
