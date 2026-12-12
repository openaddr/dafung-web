import {
  SeatConnections,
  type SeatEndpoint,
  type SeatMessageKind,
} from "@dafung/core/room/seat-connections";
import { recordingSeat } from "./recording-seat";
import { describe, it, expect } from "bun:test";
import type { ServerMsg } from "@dafung/core/protocol/wire";
import { RoomRegistry, RoomError } from "@dafung/core/room/room";
import { MemoryRoomPersistence } from "@dafung/core/room/room-persistence";
import { MAP } from "../../scripts/engine-helpers";
import { submitCapitalForSetup } from "./room-capitals";

/** 记录型端点:收到的消息逐条入列,可手动断开(open 翻 false 模拟端点失效)。 */
class RecordingEndpoint implements SeatEndpoint {
  readonly sent: string[] = [];
  private isOpen = true;
  constructor(readonly seat: number) {}
  get open(): boolean {
    return this.isOpen;
  }
  send(data: string, _kind: SeatMessageKind, accepted?: () => void): void {
    if (!this.isOpen) throw new Error("RecordingEndpoint 已断开");
    accepted?.();
    this.sent.push(data);
  }
  close(): void {
    this.isOpen = false;
  }
  /** 按类型取消息(消息契约:type 判别)。 */
  byType(type: string): unknown[] {
    return this.sent.map((d) => JSON.parse(d) as { type?: string }).filter((m) => m.type === type);
  }
}

/** 建房 + 选图 + 开局(2 座:seat0 human、seat1 bot),返回 registry 与凭证。 */
function makeStartedRoom(seed = 42) {
  const reg = new RoomRegistry(new MemoryRoomPersistence());
  const created = reg.createRoom({
    seatCount: 2,
    botIdx: new Set([1]),
    hostConfig: { seed },
  });
  const roomId = created.room.roomId;
  reg.setMap(roomId, "guanzhong", created.token, new Set(["guanzhong"]));
  return { reg, connections: new SeatConnections(reg), roomId, token: created.token };
}

describe("公共座位连接下行", () => {
  it("鉴权失败拒绝入座，成功即收大厅首帧", () => {
    const { connections, roomId, token } = makeStartedRoom();
    expect(() => connections.connect(roomId, 0, "bad-token", new RecordingEndpoint(0))).toThrow(
      RoomError,
    );
    const ep = new RecordingEndpoint(0);
    connections.connect(roomId, 0, token, ep);
    expect(ep.sent.length).toBe(1);
    const msg = JSON.parse(ep.sent[0]) as { type: string; roomId: string; started: boolean };
    expect(msg.type).toBe("lobby"); // 未开局房间:首连摘要退化为 lobbyView(与 server.ts open 同形)
    expect(msg.roomId).toBe(roomId);
  });

  it("单拍下行次序:事件批消息先行(因果在前)、整房摘要随后;引用未换新的重复通知不重收", async () => {
    const { reg, connections, roomId, token } = makeStartedRoom();
    const ep = new RecordingEndpoint(0);
    connections.connect(roomId, 0, token, ep);
    ep.sent.length = 0; // 清掉首连摘要,只看对局下行
    await reg.startGame(roomId, token, connections.broadcast, () => MAP);
    // flush 是 setTimeout(0) 合并拍:开局链(startGame 内 driveBots 全 bot 驱动)合为一拍
    await new Promise((r) => setTimeout(r, 10));
    const types = ep.sent.map((d) => (JSON.parse(d) as { type: string }).type);
    // 至少一拍;每拍内 events 在 snapshot 前
    expect(types.length).toBeGreaterThanOrEqual(2);
    expect(types[0]).toBe("events");
    expect(types[1]).toBe("snapshot");
    const snap = ep.byType("snapshot")[0] as { started: boolean; seats: unknown[] };
    expect(snap.started).toBe(true);
    expect(snap.seats.length).toBe(2);
  });

  it("同拍内存回调里另一席重新归座，新连接只收当前摘要", async () => {
    const reg = new RoomRegistry(new MemoryRoomPersistence());
    const { room, token } = reg.createRoom({
      seatCount: 2,
      botIdx: new Set(),
      hostConfig: { seed: 42 },
    });
    const { roomId } = room;
    const guest = reg.joinSeat(roomId);
    const connections = new SeatConnections(reg);
    const replacement = new RecordingEndpoint(1);
    connections.connect(
      roomId,
      0,
      token,
      recordingSeat(0, (frame) => {
        if (JSON.parse(frame).type === "events")
          connections.connect(roomId, 1, guest.token, replacement);
      }),
    );
    connections.connect(roomId, 1, guest.token, new RecordingEndpoint(1));
    reg.setMap(roomId, "guanzhong", token, new Set(["guanzhong"]));
    const broadcast = connections.broadcast;
    await reg.startGame(roomId, token, broadcast, () => MAP);
    const engine = room.engine!;
    await submitCapitalForSetup(
      reg,
      roomId,
      engine.currentSetupPlayerIndex,
      engine.offeredCapitals[0],
      broadcast,
    );
    connections.forceSnapshot(reg.get(roomId)!);
    expect(replacement.sent.map((frame) => JSON.parse(frame).type)).toEqual(["snapshot"]);
    connections.dismissRoom(roomId, token);
  });

  it("内存回调内时钟异常强制校准后，不能再用原拍摘要覆盖终局", async () => {
    const { reg, connections, roomId, token } = makeStartedRoom();
    const snapshots: string[] = [];
    let aborted = false;
    connections.connect(
      roomId,
      0,
      token,
      recordingSeat(0, (frame) => {
        const message = JSON.parse(frame) as ServerMsg;
        if (message.type === "snapshot") snapshots.push(message.phase);
        if (message.type === "events" && !aborted) {
          aborted = true;
          reg.abortGame(roomId, "时钟异常", connections.forceSnapshot);
        }
      }),
    );
    await reg.startGame(roomId, token, connections.broadcast, () => MAP);
    connections.forceSnapshot(reg.get(roomId)!);
    expect(snapshots).toEqual(["GameOver"]);
    connections.dismissRoom(roomId, token);
  });

  it("归座前排空引起新转移，当前摘要已包含的事件不再补发", async () => {
    const { reg, connections, roomId, token } = makeStartedRoom();
    const broadcast = connections.broadcast;
    const replacement = new RecordingEndpoint(0);
    connections.connect(
      roomId,
      0,
      token,
      recordingSeat(0, (frame) => {
        const message = JSON.parse(frame) as ServerMsg;
        if (
          message.type === "events" &&
          message.events.some((event) => event.kind === "capitalSelected")
        ) {
          reg.abortGame(roomId, "作废", broadcast);
        }
      }),
    );
    await reg.startGame(roomId, token, broadcast, () => MAP);
    connections.connect(roomId, 0, token, replacement);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(replacement.sent.map((frame) => JSON.parse(frame))).toMatchObject([
      { type: "snapshot", phase: "GameOver" },
    ]);
    connections.dismissRoom(roomId, token);
  });

  it("合并节奏:同一 tick 内多次 onUpdate 只排一拍 flush(setTimeout(0))", async () => {
    const { reg, connections, roomId, token } = makeStartedRoom();
    const ep = new RecordingEndpoint(0);
    connections.connect(roomId, 0, token, ep);
    ep.sent.length = 0;
    // 未开局房间反复广播:无引擎批、无转移,不产生事件消息,也不重排定时器
    connections.broadcast(reg.get(roomId)!);
    connections.broadcast(reg.get(roomId)!);
    await new Promise((r) => setTimeout(r, 10));
    expect(ep.byType("events").length).toBe(0);
  });

  it("端点断开后不再下发;dismissRoom 清传输面残表(在途定时器一并撤)", async () => {
    const { reg, connections, roomId, token } = makeStartedRoom();
    const ep = new RecordingEndpoint(0);
    const current = connections.connect(roomId, 0, token, ep);
    ep.close();
    await reg.startGame(roomId, token, connections.broadcast, () => MAP);
    const before = ep.sent.length;
    await new Promise((r) => setTimeout(r, 10));
    expect(ep.sent.length).toBe(before); // 断开端点零下发(open 门控)
    current.disconnect();
    connections.dismissRoom(roomId, token); // 残表清理路径不抛即达(断言面:房间可解散)
    expect(reg.get(roomId)).toBeUndefined();
  });
});
