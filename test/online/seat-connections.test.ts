import { expect, it } from "bun:test";
import { createMemorySocketPair } from "@dafung/core/room/memory-transport";
import { submissionMsg, type ServerMsg } from "@dafung/core/protocol/wire";
import { RoomRegistry } from "@dafung/core/room/room";
import { MemoryRoomPersistence } from "@dafung/core/room/room-persistence";
import { SeatConnections } from "@dafung/core/room/seat-connections";
import { MAP } from "../../scripts/engine-helpers";

function endpoint(seat: number) {
  const { host, client } = createMemorySocketPair(seat);
  const frames: ServerMsg[] = [];
  client.onMessage((frame) => frames.push(JSON.parse(frame)));
  return { host, frames, client };
}

it("删除存档失败保留当前连接，解散成功才发通知并关闭端点", async () => {
  let writable = false;
  class Persistence extends MemoryRoomPersistence {
    override remove(roomId: string) {
      if (!writable) throw new Error("存档只读");
      super.remove(roomId);
    }
  }
  const rooms = new RoomRegistry(new Persistence());
  const seats = new SeatConnections(rooms);
  const { room, token } = rooms.createRoom({ seatCount: 2, botIdx: new Set(), hostConfig: {} });
  const { host, frames } = endpoint(0);
  const connection = seats.connect(room.roomId, 0, token, host);
  expect(() => seats.dismissRoom(room.roomId, token)).toThrow("存档只读");
  expect(connection.isCurrent()).toBe(true);
  await connection.receive("{}");
  expect(frames.at(-1)).toEqual({ type: "error", error: "对局未开始" });
  writable = true;
  seats.dismissRoom(room.roomId, token);
  expect(frames.filter((m) => m.type === "dismissed")).toEqual([
    { type: "dismissed", roomId: room.roomId },
  ]);
  expect(host.open).toBe(false);
  expect(connection.disconnect()).toBe(false);
});

it("无效凭证与旧连接关闭不影响房主，现连接断开才移交给来宾", async () => {
  const rooms = new RoomRegistry(new MemoryRoomPersistence());
  const seats = new SeatConnections(rooms);
  const { room, token } = rooms.createRoom({ seatCount: 2, botIdx: new Set(), hostConfig: {} });
  const { roomId } = room;
  const guest = rooms.joinSeat(roomId);
  seats.connect(roomId, 1, guest.token, endpoint(1).host);
  const first = endpoint(0);
  const old = seats.connect(roomId, 0, token, first.host);
  expect(() => seats.connect(roomId, 0, guest.token, endpoint(0).host)).toThrow("座位鉴权失败");
  expect(old.isCurrent()).toBe(true);
  const current = seats.connect(roomId, 0, token, endpoint(0).host);
  await old.receive(
    submissionMsg(
      {
        roomId,
        seat: 0,
        decisionPoint: "原授权",
        submissionId: "迟到托管",
        cmd: { type: "setAutoPilot", on: true },
      },
      3,
    ),
  );
  expect(first.frames.map((m) => m.type)).toEqual(["lobby", "replaced"]);
  expect(first.host.open).toBe(false);
  expect(room.submissions.entries).toEqual([]);
  expect(old.disconnect()).toBe(false);
  expect(current.isCurrent()).toBe(true);
  expect(room.hostSeat).toBe(0);
  expect(current.disconnect()).toBe(true);
  expect(room.hostSeat).toBe(1);
});

it("旧端重连通过鉴权后才换座，迟到升级和重启后重试都不得抢回", () => {
  const persistence = new MemoryRoomPersistence();
  const rooms = new RoomRegistry(persistence);
  const seats = new SeatConnections(rooms);
  const { room, token } = rooms.createRoom({ seatCount: 2, botIdx: new Set(), hostConfig: {} });
  const { roomId } = room;
  const first = crypto.randomUUID();
  const second = crypto.randomUUID();
  // 首次握手未到达服务端，原端重拨后归座。
  seats.authorize(roomId, 0, token, { resume: first })!(endpoint(0).host);
  const slow = seats.authorize(roomId, 0, token, { resume: first })!;
  const faster = seats.authorize(roomId, 0, token, { resume: first })!(endpoint(0).host)!;
  expect(slow(endpoint(0).host)).toBeNull();
  expect(faster.isCurrent()).toBe(true);
  const delayed = seats.authorize(roomId, 0, token, { resume: first })!;
  const current = seats.authorize(roomId, 0, token, { claim: second })!(endpoint(0).host)!;
  const late = endpoint(0);
  expect(delayed(late.host)).toBeNull();
  expect(late.frames).toEqual([{ type: "replaced" }]);
  expect(late.host.open).toBe(false);
  expect(current.isCurrent()).toBe(true);

  seats.shutdown(room);
  const restored = new RoomRegistry(persistence);
  const restarted = new SeatConnections(restored);
  expect(restored.restoreAll(undefined, restarted.restore)).toBe(1);
  const stale = endpoint(0);
  expect(restarted.authorize(roomId, 0, token, { resume: first })!(stale.host)).toBeNull();
  expect(stale.frames).toEqual([{ type: "replaced" }]);
  const active = endpoint(0);
  restarted.authorize(roomId, 0, token, { resume: second })!(active.host);
  expect(active.frames[0]).toMatchObject({ type: "lobby", host: 0 });
  expect(JSON.stringify(active.frames)).not.toContain(second);
});

function pendingResume(onUpdate: (seats: SeatConnections, roomId: string, token: string) => void) {
  const rooms = new RoomRegistry(new MemoryRoomPersistence());
  const seats = new SeatConnections(rooms);
  const { room, token } = rooms.createRoom({ seatCount: 2, botIdx: new Set(), hostConfig: {} });
  const { roomId } = room;
  const id = crypto.randomUUID();
  const old = endpoint(0);
  seats.authorize(roomId, 0, token, { claim: id })!(old.host);
  const resume = seats.authorize(roomId, 0, token, { resume: id })!;
  old.client.onMessage((raw) => {
    if (JSON.parse(raw).type === "lobby") onUpdate(seats, roomId, token);
  });
  rooms.joinSeat(roomId);
  seats.broadcast(room);
  const late = endpoint(0);
  expect(resume(late.host)).toBeNull();
  expect(late.host.open).toBe(false);
  return { seats, room, token, late };
}

it("自动重连排空大厅更新时玩家主动取回，迟到的重连只能收到替换通知", () => {
  const current = endpoint(0);
  const { seats, room, token, late } = pendingResume((seats, roomId, token) => {
    seats.connect(roomId, 0, token, current.host);
  });
  expect(late.frames).toEqual([{ type: "replaced" }]);
  seats.forceSnapshot(room);
  expect(current.frames.map((frame) => frame.type)).toEqual(["lobby", "lobby"]);
  seats.dismissRoom(room.roomId, token);
});

it("自动重连排空大厅更新时房间已解散，尚未归座的端点关闭且不收首帧", () => {
  const { late } = pendingResume((seats, roomId, token) => seats.dismissRoom(roomId, token));
  expect(late.frames).toEqual([]);
});

it("旧端收到替换通知就强制校准并解散，新端已从首帧接续到战报尾段", async () => {
  const rooms = new RoomRegistry(new MemoryRoomPersistence());
  const seats = new SeatConnections(rooms);
  const { room, token } = rooms.createRoom({
    seatCount: 2,
    botIdx: new Set(),
    hostConfig: { seed: 1 },
  });
  const { roomId } = room;
  rooms.joinSeat(roomId);
  rooms.setMap(roomId, "guanzhong", token, new Set(["guanzhong"]));
  await rooms.startGame(roomId, token, undefined, () => MAP);
  const old = endpoint(0);
  seats.connect(roomId, 0, token, old.host);
  old.client.onMessage((raw) => {
    if (JSON.parse(raw).type === "replaced") {
      seats.forceSnapshot(room);
      seats.dismissRoom(roomId, token);
    }
  });
  const next = endpoint(0);
  const connection = seats.connect(roomId, 0, token, next.host);
  expect(next.frames.map((m) => m.type)).toEqual(["snapshot", "snapshot", "gameLog", "dismissed"]);
  expect(connection.isCurrent()).toBe(false);
  expect(next.host.open).toBe(false);
  expect(old.host.open).toBe(false);
});

it("换连接发生在选都落盘和回执之间，仅新连接重发可取回原结果", async () => {
  const rooms = new RoomRegistry(new MemoryRoomPersistence());
  const seats = new SeatConnections(rooms);
  const { room, token } = rooms.createRoom({
    seatCount: 2,
    botIdx: new Set(),
    hostConfig: { seed: 1 },
  });
  const { roomId } = room;
  const tokens = [token, rooms.joinSeat(roomId).token];
  rooms.setMap(roomId, "guanzhong", token, new Set(["guanzhong"]));
  await rooms.startGame(roomId, token, undefined, () => MAP);
  const seat = room.engine!.currentSetupPlayerIndex;
  const first = endpoint(seat);
  const old = seats.connect(roomId, seat, tokens[seat], first.host);
  const snapshot = first.frames[0];
  if (snapshot?.type !== "snapshot" || snapshot.decisionPoint === null)
    throw new Error("首帧没有本席的选都授权");
  const submission = {
    roomId,
    seat,
    decisionPoint: snapshot.decisionPoint,
    submissionId: "建都",
    cmd: { type: "pickCapital", tileIndex: snapshot.offeredCapitals[0] } as const,
  };
  const pending = old.receive(submissionMsg(submission, 1));
  const next = endpoint(seat);
  const current = seats.connect(roomId, seat, tokens[seat], next.host);
  await pending;
  expect(next.frames.map((frame) => frame.type)).toEqual(["snapshot"]);
  expect([...first.frames, ...next.frames].some((m) => m.type === "submissionResult")).toBe(false);
  await current.receive(submissionMsg(submission, 2));
  expect(next.frames.at(-1)).toMatchObject({
    type: "submissionResult",
    submissionId: "建都",
    requestId: 2,
    outcome: "accepted",
  });
  seats.dismissRoom(roomId, token);
  expect(next.frames.slice(-2).map((frame) => frame.type)).toEqual(["gameLog", "dismissed"]);
});
