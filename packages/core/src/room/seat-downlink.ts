import type { GameEngine, TurnPhase } from "../engine/authority";
import { encodeDownlink } from "../protocol/wire";
import { EventBatchChannel } from "./event-batch";
import type { RoomSession } from "./room";
import {
  assembleDownlinkShot,
  assembleGameLogDelta,
  INITIAL_GAME_LOG_CURSOR,
  lobbyView,
  prepareDownlinkShot,
  shouldCalibrate,
  type GameLogCursor,
  type SeatDecisionCursor,
} from "./seat-projection";

export type DownlinkKind = "events" | "snapshot" | "lobby" | "gameLog";

interface SeatTransport<Endpoint> {
  seats(room: RoomSession): ReadonlyMap<number, Endpoint> | undefined;
  isOpen(endpoint: Endpoint): boolean;
  /** 底层接受后同步确认。内存直连在调用接收方前确认，允许接收方同步提交或解散。 */
  send(endpoint: Endpoint, frame: string, kind: DownlinkKind, accepted: () => void): void;
}

interface SeatCursor {
  decisions: SeatDecisionCursor;
  log: GameLogCursor;
  meta: string | null;
}

/** 同一次下发中，只有权威行号和公开行号都相同的连接才能共用已编码的战报。 */
function prepareLogFrames(engine: GameEngine) {
  const capturedAt = Date.now();
  const frames = new Map<string, { frame: string | null; next: GameLogCursor }>();
  return (cursor: GameLogCursor) => {
    const key = `${cursor.rawOffset}/${cursor.publicOffset}`;
    const cached = frames.get(key);
    if (cached !== undefined) return cached;
    const { message, next } = assembleGameLogDelta(engine, cursor, capturedAt);
    const result = { frame: message === null ? null : encodeDownlink(message), next };
    frames.set(key, result);
    return result;
  };
}

class RoomDelivery {
  readonly batches = new EventBatchChannel();
  readonly pending: Array<() => void> = [];
  phase: TurnPhase | null = null;
  updated = false;

  deliver(): void {
    while (this.pending.length) this.pending.shift()!();
  }
}

/** 逐席下行。房间按实例合并转移，交付进度只随本次归座和底层确认前进。 */
export class SeatDownlink<Endpoint extends object> {
  private readonly rooms = new WeakMap<RoomSession, RoomDelivery>();
  private readonly cursors = new WeakMap<Endpoint, SeatCursor>();

  constructor(private readonly transport: SeatTransport<Endpoint>) {}

  onlineSeats(room: RoomSession): Set<number> {
    const online = new Set<number>();
    const seats = this.transport.seats(room);
    if (seats) {
      for (const [seat, ep] of seats) if (this.transport.isOpen(ep)) online.add(seat);
    }
    return online;
  }

  private delivery(room: RoomSession): RoomDelivery {
    let delivery = this.rooms.get(room);
    if (!delivery) {
      delivery = new RoomDelivery();
      this.rooms.set(room, delivery);
    }
    return delivery;
  }

  restore(room: RoomSession): void {
    const delivery = this.delivery(room);
    delivery.batches.seedSeen(room.engine?.gameEvents);
    delivery.phase = room.engine?.turnPhase ?? null;
  }

  /** 归座前把摘要已包含的转移交给旧连接。回调可以继续提交，也可以解散本局。 */
  drain(room: RoomSession): boolean {
    const delivery = this.rooms.get(room);
    if (!delivery) return true;
    // 归座可以发生在一帧的接收回调里。先送完各席已排好的帧，
    // 再按实际交付进度装配下一拍，直到没有待发转移或房间已释放。
    delivery.deliver();
    while (this.rooms.get(room) === delivery) {
      if (!delivery.updated) return true;
      this.flush(room, delivery);
    }
    return false;
  }

  /** 已登记的连接从本席当前摘要开始。 */
  attach(room: RoomSession, seat: number, ep: Endpoint): void {
    this.restore(room);
    const delivery = this.delivery(room);
    const online = this.onlineSeats(room);
    const cursor: SeatCursor = {
      decisions: { decisionPoint: null, autopilotDecisionPoint: null },
      log: INITIAL_GAME_LOG_CURSOR,
      meta: null,
    };
    this.cursors.set(ep, cursor);
    const shot = assembleDownlinkShot(room, online, seat, [], true);
    const meta = encodeDownlink(lobbyView(room, online));
    if (online.size > 1) delivery.batches.schedule(() => this.flush(room, delivery));
    this.transport.send(ep, shot.snapshot, room.engine === null ? "lobby" : "snapshot", () => {
      cursor.decisions = shot.decisionCursor;
      cursor.log = shot.logCursor;
      cursor.meta = meta;
    });
  }

  broadcast(room: RoomSession): void {
    const delivery = this.delivery(room);
    delivery.batches.accumulate(room.engine?.gameEvents);
    delivery.updated = true;
    delivery.batches.schedule(() => this.flush(room, delivery));
  }

  forceSnapshot(room: RoomSession): void {
    const delivery = this.delivery(room);
    // 时钟异常的强制摘要直接取代待发内容。
    delivery.pending.length = 0;
    delivery.batches.accumulate(room.engine?.gameEvents);
    this.flush(room, delivery, true);
  }

  private flush(room: RoomSession, delivery: RoomDelivery, force = false): void {
    delivery.batches.cancelScheduled();
    const batch = delivery.batches.drain();
    const engine = room.engine;
    const calibrate = force || (delivery.updated && shouldCalibrate(engine, delivery.phase, batch));
    delivery.phase = engine?.turnPhase ?? null;
    delivery.updated = false;
    const endpoints = this.transport.seats(room);
    if (!endpoints) return;
    const online = this.onlineSeats(room);
    if (online.size === 0) return;
    const meta = encodeDownlink(lobbyView(room, online));
    const logFor = engine !== null && !calibrate ? prepareLogFrames(engine) : null;
    const assemble = prepareDownlinkShot(room, online, batch, calibrate);
    // 内存接收方能同步换座或改变局面。本拍所有席位都必须读到回调前的同一个局面。
    for (const seat of online) {
      const ep = endpoints.get(seat)!;
      const cursor = this.cursors.get(ep)!;
      const shot = assemble(seat, cursor.decisions);
      let accepted = true;
      const enqueue = (kind: DownlinkKind, frame: string, commit: () => void) => {
        delivery.pending.push(() => {
          if (!accepted || endpoints.get(seat) !== ep || !this.transport.isOpen(ep)) return;
          accepted = false;
          this.transport.send(ep, frame, kind, () => {
            commit();
            accepted = true;
          });
        });
      };
      const decisions = () => {
        cursor.decisions = shot.decisionCursor;
      };
      if (shot.events !== null) enqueue("events", shot.events, decisions);
      if (shot.snapshot !== null) {
        enqueue(engine === null ? "lobby" : "snapshot", shot.snapshot, () => {
          decisions();
          cursor.log = shot.logCursor;
          cursor.meta = meta;
        });
        continue;
      }
      if (cursor.meta !== meta)
        enqueue("lobby", meta, () => {
          cursor.meta = meta;
        });
      if (logFor !== null) {
        const { frame, next } = logFor(cursor.log);
        if (frame === null) cursor.log = next;
        else
          enqueue("gameLog", frame, () => {
            cursor.log = next;
          });
      }
    }
    delivery.deliver();
  }

  /** 解散已落盘，端点表已摘除。只交付摘要之后的公开日志尾段。 */
  dismiss(room: RoomSession, endpoints: ReadonlyMap<number, Endpoint> | undefined): void {
    const delivery = this.rooms.get(room);
    if (delivery) {
      delivery.batches.cancelScheduled();
      delivery.pending.length = 0;
    }
    this.rooms.delete(room);
    if (!endpoints || room.engine === null) return;
    const logFor = prepareLogFrames(room.engine);
    for (const ep of endpoints.values()) {
      if (!this.transport.isOpen(ep)) continue;
      const cursor = this.cursors.get(ep)!;
      const { frame, next } = logFor(cursor.log);
      if (frame !== null)
        this.transport.send(ep, frame, "gameLog", () => {
          cursor.log = next;
        });
    }
  }
}
