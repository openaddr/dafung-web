import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { LoadedMap } from "@dafung/core/engine/board-loader";
import { PlayerCommandOutbox } from "@dafung/core/protocol/player-command-outbox";
import { SeatInteraction, type SeatIntent } from "@dafung/core/protocol/seat-interaction";
import {
  readMarchRoutes,
  readSeatBoard,
  readSeatDetails,
  readWarReport,
} from "@dafung/core/protocol/seat-queries";
import type { SeatSnapshot } from "@dafung/core/protocol/seat-record";
import { GameLogGap, SeatReactionClock, SeatReplica } from "@dafung/core/protocol/seat-replica";
import { SEAT_REPLACED, type ServerMsg } from "@dafung/core/protocol/wire";
import { createBuiltinMapLoader } from "../apps/server/src/map-files";
import type { OnlineClient } from "./online-client";

const loadMap = createBuiltinMapLoader(
  resolve(
    process.env.MAPS_DIR ??
      dirname(fileURLToPath(import.meta.resolve("@dafung/core/maps/index.json"))),
  ),
);

/** 局内玩家。connect 接受本席认证过的 WebSocket，查询和操作前按到达序应用下行。 */
export class HeadlessPlayer {
  private socket: OnlineClient | null = null;
  private nextFrame = 0;
  private map: LoadedMap | null = null;
  private replica: SeatReplica | null = null;
  private latestRoutes: ReturnType<typeof readMarchRoutes> = [];
  private ready = false;
  private failure: string | null = null;
  private autoPilotOn = false;
  private readonly reactionClock = new SeatReactionClock();
  private outbox = new PlayerCommandOutbox();
  private requestId = 0;
  private readonly interaction = new SeatInteraction<SeatSnapshot>((command, point) => {
    const socket = this.socket!;
    const requestId = ++this.requestId;
    const frame = this.outbox.encode(command, this.roomId, this.seat, point, requestId);
    socket.sendRaw(frame);
    this.publish();
  });

  constructor(
    readonly roomId: string,
    readonly seat: number,
  ) {}

  get connectionFailure(): string | null {
    this.applyReceived();
    return this.failure;
  }

  /** 断档只影响历史查询，操作权继续随局面更新。 */
  get logGap() {
    this.applyReceived();
    if (this.replica === null) throw new Error("座位尚未收到入座摘要");
    return this.replica.logGap;
  }

  get view() {
    this.applyReceived();
    return this.interaction.view;
  }

  get board() {
    const { snapshot } = this.view;
    if (this.map === null) throw new Error("座位尚未加载本局地图");
    return readSeatBoard(snapshot.players, this.map);
  }

  get queries() {
    const { snapshot, seat } = this.view;
    return {
      ...readSeatDetails(snapshot.players, seat),
      board: this.board,
      warReport: readWarReport(snapshot.log),
    };
  }

  /** 当前公开事件批中的路线。重连摘要恢复座位落点，行军事件由新到达的批交付。 */
  get marches() {
    this.applyReceived();
    if (this.replica === null) throw new Error("座位尚未收到入座摘要");
    return this.latestRoutes;
  }

  act(intent: SeatIntent, observedPoint?: string | null) {
    this.applyReceived();
    return this.interaction.act(intent, observedPoint);
  }

  close(): void {
    this.socket?.close();
    this.socket = null;
    this.ready = false;
    this.publish();
  }

  async connect(socket: OnlineClient, timeoutMs = 5000): Promise<void> {
    const params = new URL(socket.url).searchParams;
    if (params.get("room") !== this.roomId || params.get("seat") !== String(this.seat))
      throw new Error("认证连接与玩家所在房间或座位不符");
    // 旧端可能没收到替换通知。主动归座也不能把上次的未决指令带进来。
    if (params.has("claim") || this.socket?.replaced) this.outbox = new PlayerCommandOutbox();
    this.close();
    this.socket = socket;
    this.nextFrame = 0;
    this.failure = null;
    this.latestRoutes = [];
    this.publish();
    await this.readUntil((message) => message.type === "snapshot", "入座摘要", timeoutMs);
  }

  /** 匹配到的回执或事件和此前的每一帧都已生效。整个等待共用一个超时预算。 */
  readUntil<T extends ServerMsg>(
    matches: (message: ServerMsg) => message is T,
    description: string,
    timeoutMs?: number,
  ): Promise<T>;
  readUntil(
    matches: (message: ServerMsg) => boolean,
    description: string,
    timeoutMs?: number,
  ): Promise<ServerMsg>;
  async readUntil(
    matches: (message: ServerMsg) => boolean,
    description: string,
    timeoutMs = 5000,
  ): Promise<ServerMsg> {
    const socket = this.socket;
    if (socket === null) throw new Error("无界面玩家尚未连接");
    const end = performance.now() + timeoutMs;
    for (;;) {
      if (this.failure !== null) throw new Error(this.failure);
      const remaining = end - performance.now();
      if (remaining <= 0) throw new Error(`等待${description}超时`);
      const message = await socket.next(remaining, description);
      if (socket !== this.socket) throw new Error("读取中的座位连接已更换");
      this.applyReceived();
      if (matches(message)) return message;
    }
  }

  private applyReceived(): void {
    const socket = this.socket;
    if (socket === null) return;
    while (this.failure === null && this.nextFrame < socket.frames.length) {
      const frame = socket.frames[this.nextFrame++];
      this.receive(frame, socket.receivedAt(frame));
    }
    if (this.ready && !socket.isOpen) {
      this.ready = false;
      this.publish();
    }
  }

  private receive(message: ServerMsg, receivedAt: number): void {
    if (message.type === "snapshot") {
      if (message.roomId !== this.roomId) throw new Error("座位摘要与入座房间不符");
      if (message.mapId === null) throw new Error("座位摘要缺少地图");
      if (this.replica !== null && this.replica.snapshot.gameId !== message.gameId)
        this.outbox = new PlayerCommandOutbox();
      this.map = loadMap(message.mapId);
      if (!this.ready || this.replica === null || this.replica.snapshot.gameId !== message.gameId)
        this.replica = new SeatReplica(message);
      else {
        const added = this.replica.calibrate(message);
        if (added instanceof GameLogGap) console.error(added.message);
      }
      this.autoPilotOn = message.seats[this.seat].autoPilot;
      const reconnect = !this.ready;
      this.ready = true;
      this.reactionClock.observe(this.replica, receivedAt);
      this.publish(reconnect);
      if (reconnect && this.socket!.isOpen)
        for (const retry of this.outbox.unacknowledged) this.socket!.sendRaw(retry);
    } else if (message.type === "events" && this.ready) {
      if (this.replica === null) throw new Error("收到未校准的座位事件");
      this.replica.apply(message);
      this.latestRoutes = readMarchRoutes(message.events);
      this.reactionClock.observe(this.replica, receivedAt);
      this.publish();
    } else if (message.type === "gameLog") {
      if (this.replica === null || !this.ready) throw new Error("收到未校准的日志增量");
      const added = this.replica.appendLog(message);
      if (added instanceof GameLogGap) console.error(added.message);
      else if (added !== null) this.publish();
    } else if (message.type === "lobby") {
      this.autoPilotOn = message.seats[this.seat].autoPilot;
      this.publish();
    } else if (message.type === "submissionResult") {
      if (this.outbox.acknowledge(message)) this.publish();
    } else if (
      message.type === "replaced" ||
      (message.type === "error" && this.outbox.matchesRequest(message.requestId))
    ) {
      if (message.type === "replaced") this.outbox = new PlayerCommandOutbox();
      this.failure = message.type === "replaced" ? SEAT_REPLACED : message.error;
      this.socket!.close();
      this.ready = false;
      this.publish();
    }
  }

  private publish(reconnect = false): void {
    if (this.replica === null) return;
    const { snapshot, decision } = this.replica;
    const { decisionPoint, autopilot } = decision;
    const autopilotOn = autopilot === undefined ? this.autoPilotOn : autopilot.on;
    this.interaction.publish(
      {
        snapshot,
        seat: this.seat,
        interactive:
          this.ready &&
          decisionPoint !== null &&
          !snapshot.players[this.seat].isBot &&
          !autopilotOn &&
          !this.outbox.waitingFor(decisionPoint),
        autopilotOn,
        autopilotInteractive:
          this.ready &&
          autopilot !== undefined &&
          !this.outbox.waitingFor(autopilot.decisionPoint, "autopilot"),
        ...decision,
        reactionDeadlineAt: this.reactionClock.deadlineAt,
      },
      { reconnect, acceptedSaleMode: this.outbox.acceptedSaleMode },
    );
  }
}
