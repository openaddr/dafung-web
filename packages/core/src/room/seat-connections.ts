import { dispatchInbound, encodeDownlink, type PlayerSubmission } from "../protocol/wire";
import type { RoomManagementCredentials, SeatEntry } from "../protocol/lobby-api";
import { RoomError, type RoomRegistry, type RoomSession } from "./room";
import { SeatDownlink, type DownlinkKind } from "./seat-downlink";

export type SeatMessageKind =
  | DownlinkKind
  | "submissionResult"
  | "error"
  | "dismissed"
  | "replaced";

export interface SeatEndpoint {
  readonly open: boolean;
  /** 仅接受跨传输房间请求的端点签发，内存连接无需持有。 */
  readonly connectionToken?: string;
  /** 同步传输的接收方可在首帧回调里立即发送或断开。 */
  onAttached?(connection: SeatConnection): void;
  send(frame: string, kind: SeatMessageKind, accepted?: () => void): void;
  close(): void;
}

export interface SeatConnection {
  isCurrent(): boolean;
  receive(raw: string): Promise<void>;
  /** 仅当前连接断开时返回 true，并触发房间的离线处理。 */
  disconnect(): boolean;
}

interface ConnectedSeat extends SeatConnection {
  readonly endpoint: SeatEndpoint;
  readonly order: number;
}

export type SeatAdmission = (endpoint: SeatEndpoint) => SeatConnection | null;

function replace(endpoint: SeatEndpoint): void {
  if (!endpoint.open) return;
  try {
    endpoint.send(encodeDownlink({ type: "replaced" }), "replaced");
  } catch (error) {
    console.error("[room] 座位替换通知发送失败", error);
  } finally {
    endpoint.close();
  }
}

/** 一份房间注册表配一份连接管理。按房间实例隔离，连接和游标都不进入存档。 */
export class SeatConnections {
  private admissionOrder = 0;
  private readonly seats = new WeakMap<RoomSession, Map<number, ConnectedSeat>>();
  private readonly downlink = new SeatDownlink<ConnectedSeat>({
    seats: (room) => this.seats.get(room),
    isOpen: ({ endpoint }) => endpoint.open,
    send: ({ endpoint }, frame, kind, accepted) => endpoint.send(frame, kind, accepted),
  });

  constructor(
    private readonly rooms: RoomRegistry,
    private readonly onSubmit?: (
      roomId: string,
      seat: number,
      submission: PlayerSubmission,
    ) => void,
  ) {}

  readonly broadcast = (room: RoomSession): void => this.downlink.broadcast(room);
  readonly forceSnapshot = (room: RoomSession): void => this.downlink.forceSnapshot(room);
  readonly restore = (room: RoomSession): void => this.downlink.restore(room);

  onlineSeats(room: RoomSession): Set<number> {
    return this.downlink.onlineSeats(room);
  }

  /** 房间管理请求发起席由当前连接确定，调整电脑的目标席不参与鉴权。 */
  requireCurrent({ roomId, seatToken, connectionToken }: RoomManagementCredentials): void {
    const room = this.rooms.get(roomId);
    if (!room) throw new RoomError(404, "房间不存在");
    const occupied = this.seats.get(room);
    if (connectionToken && occupied) {
      for (const [seat, { endpoint }] of occupied) {
        if (
          endpoint.open &&
          endpoint.connectionToken === connectionToken &&
          this.rooms.validateSeat(roomId, seat, seatToken)
        )
          return;
      }
    }
    throw new RoomError(401, "本席连接授权无效，请重新归座");
  }

  dismissRoom(roomId: string, hostToken: string): RoomSession {
    const room = this.rooms.dismissRoom(roomId, hostToken);
    this.release(room, encodeDownlink({ type: "dismissed", roomId }));
    return room;
  }

  /** 宿主停止时摘除端点，保留房间存档。关闭回调不再产生离线记录。 */
  shutdown(room: RoomSession): void {
    this.release(room, null);
  }

  private release(room: RoomSession, notice: string | null): void {
    const occupied = this.seats.get(room);
    this.seats.delete(room);
    this.downlink.dismiss(room, notice === null ? undefined : occupied);
    if (!occupied) return;
    for (const { endpoint } of occupied.values()) {
      if (!endpoint.open) continue;
      if (notice !== null) endpoint.send(notice, "dismissed");
      endpoint.close();
    }
  }

  /** 鉴权和建立连接之间允许宿主升级协议。失败或房间已换实例时不触碰原有连接。 */
  authorize(
    roomId: string,
    seat: number,
    token: string | null,
    entry: SeatEntry,
  ): SeatAdmission | null {
    if (!this.rooms.validateSeat(roomId, seat, token)) return null;
    const room = this.rooms.get(roomId)!;
    const original = room.seats[seat].reconnectId;
    const id = "claim" in entry ? entry.claim : entry.resume;
    const order = ++this.admissionOrder;
    const canAttach = (endpoint: SeatEndpoint) => {
      if (!endpoint.open) return false;
      if (this.rooms.get(roomId) !== room) {
        endpoint.close();
        return false;
      }
      // 首次握手可能没到达。仅从未归座时，重试也可以建立第一条连接。
      const active = this.seats.get(room)?.get(seat);
      const identity = room.seats[seat].reconnectId;
      if (
        (active && active.order >= order) ||
        ("claim" in entry ? identity !== original : identity !== null && identity !== id)
      ) {
        replace(endpoint);
        return false;
      }
      return true;
    };
    return (endpoint) => {
      if (!canAttach(endpoint)) return null;
      // 排空中的内存回调可以让另一端抢先归座，登记前再核对一次。
      if (!this.downlink.drain(room)) {
        endpoint.close();
        return null;
      }
      if (!canAttach(endpoint)) return null;
      return this.attach(room, seat, id, endpoint, order);
    };
  }

  connect(roomId: string, seat: number, token: string, endpoint: SeatEndpoint): SeatConnection {
    const admit = this.authorize(roomId, seat, token, { claim: crypto.randomUUID() });
    if (admit === null) throw new RoomError(401, "座位鉴权失败");
    const connection = admit(endpoint);
    if (connection === null) throw new RoomError(409, "座位连接已失效");
    return connection;
  }

  private attach(
    room: RoomSession,
    seat: number,
    reconnectId: string,
    endpoint: SeatEndpoint,
    order: number,
  ): SeatConnection {
    const { roomId } = room;
    const isCurrent = () =>
      this.rooms.get(roomId) === room && this.seats.get(room)?.get(seat) === connection;
    const connection: ConnectedSeat = {
      endpoint,
      order,
      isCurrent,
      disconnect: () => {
        if (!isCurrent()) return false;
        this.seats.get(room)!.delete(seat);
        void this.rooms.markSeatOffline(roomId, seat, this.onlineSeats(room), this.broadcast);
        return true;
      },
      receive: async (raw) => {
        if (!isCurrent() || !endpoint.open) return;
        const result = await dispatchInbound(
          raw,
          {
            submit: (submission) => {
              this.onSubmit?.(roomId, seat, submission);
              return this.rooms.submitFromSeat(roomId, seat, submission, this.broadcast);
            },
          },
          {
            unknownShapeText: room.engine === null ? "对局未开始" : undefined,
            sendCommandResult: (frame) => {
              if (isCurrent() && endpoint.open) endpoint.send(frame, "submissionResult");
            },
          },
        );
        if (result.ok || !endpoint.open || !isCurrent()) return;
        endpoint.send(
          encodeDownlink({
            type: "error",
            error: result.message,
            requestId: result.reason === "rejected" ? result.requestId : undefined,
          }),
          "error",
        );
      },
    };
    let previous: ConnectedSeat | undefined;
    try {
      this.rooms.attachSeat(roomId, seat, reconnectId, this.broadcast);
      let occupied = this.seats.get(room);
      if (!occupied) {
        occupied = new Map();
        this.seats.set(room, occupied);
      }
      previous = occupied.get(seat);
      occupied.set(seat, connection);
      endpoint.onAttached?.(connection);
      this.downlink.attach(room, seat, connection);
      return connection;
    } catch (error) {
      connection.disconnect();
      endpoint.close();
      throw error;
    } finally {
      // 通知可以同步触发取回、校准或解散，此时新端必须已建立交付进度。
      if (previous) replace(previous.endpoint);
    }
  }
}
