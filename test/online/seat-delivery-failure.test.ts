import { expect, it, mock } from "bun:test";
import { armLanding, armPhase, placePlayer, setCash } from "@dafung/core/engine/planter";
import { readConnectionAuthorization, type SeatEntry } from "@dafung/core/protocol/lobby-api";
import { submissionMsg, type ServerMsg } from "@dafung/core/protocol/wire";
import { RoomRegistry } from "@dafung/core/room/room";
import { MemoryRoomPersistence } from "@dafung/core/room/room-persistence";
import { SeatConnections } from "@dafung/core/room/seat-connections";
import { seatEndpoint } from "../../apps/server/src/seat-endpoint";
import { MAP } from "../../scripts/engine-helpers";
import { submitCapitalForSetup } from "./room-capitals";

/** 控制 Bun 的发送结果，close 回调由测试另行触发，验证连接当场失效。 */
function socket(
  connections: SeatConnections,
  roomId: string,
  seat: number,
  token: string,
  send: (message: ServerMsg) => number,
  entry: SeatEntry = { claim: crypto.randomUUID() },
  authorize: (connectionToken: string) => number = () => 1,
) {
  const attempted: ServerMsg[] = [];
  const close = mock(() => {});
  const admit = connections.authorize(roomId, seat, token, entry)!;
  const endpoint = seatEndpoint({
    data: { roomId, seat, admit, connection: null },
    readyState: WebSocket.OPEN,
    send(frame: string) {
      const message: ServerMsg = JSON.parse(frame);
      const authorization = readConnectionAuthorization(message);
      if (authorization !== null) return authorize(authorization);
      attempted.push(message);
      return send(message);
    },
    close,
  });
  const connection = admit(endpoint)!;
  return { connection, attempted, close };
}

function twoPlayerRoom() {
  const rooms = new RoomRegistry(new MemoryRoomPersistence());
  const connections = new SeatConnections(rooms);
  const { room, token } = rooms.createRoom({
    seatCount: 2,
    botIdx: new Set(),
    hostConfig: { seed: 42 },
  });
  const { roomId } = room;
  const guest = rooms.joinSeat(roomId);
  rooms.setMap(roomId, "guanzhong", token, new Set(["guanzhong"]));
  return { rooms, connections, room, roomId, token, guest };
}

it("私有授权被拒发即撤销连接，停止交付大厅信息", () => {
  const { connections, roomId, token } = twoPlayerRoom();
  const reject = mock(() => 0);
  const host = socket(
    connections,
    roomId,
    0,
    token,
    () => 1,
    { claim: crypto.randomUUID() },
    reject,
  );
  expect(reject).toHaveBeenCalledTimes(1);
  expect(host.attempted).toEqual([]);
  expect(host.connection.isCurrent()).toBe(false);
  expect(host.close).toHaveBeenCalledTimes(1);
});

it("房主的事件批被拒发即离线移交，已排队的来宾仍收到同拍事件和校准", async () => {
  const { rooms, connections, room, roomId, token, guest } = twoPlayerRoom();
  const host = socket(connections, roomId, 0, token, (msg) => (msg.type === "events" ? 0 : 1));
  const failedLobby = socket(connections, roomId, 1, guest.token, () => 0);
  expect(failedLobby.close).toHaveBeenCalledTimes(1);
  const other = socket(connections, roomId, 1, guest.token, () => -1);
  await rooms.startGame(roomId, token, connections.broadcast, () => MAP);
  const engine = room.engine!;
  await submitCapitalForSetup(
    rooms,
    roomId,
    engine.currentSetupPlayerIndex,
    engine.offeredCapitals[0],
    connections.broadcast,
  );
  connections.forceSnapshot(room);

  expect(host.attempted.at(-1)?.type).toBe("events");
  expect(host.connection.isCurrent()).toBe(false);
  expect(host.close).toHaveBeenCalledTimes(1);
  expect(host.connection.disconnect()).toBe(false);
  expect(other.connection.isCurrent()).toBe(true);
  expect(other.close).not.toHaveBeenCalled();
  expect(other.attempted.slice(-2).map((msg) => msg.type)).toEqual(["events", "snapshot"]);
  connections.forceSnapshot(room);
  expect(other.attempted.at(-1)).toMatchObject({ type: "snapshot", host: 1 });
  expect(host.attempted.map((msg) => msg.type)).toEqual(["lobby", "events"]);
  connections.dismissRoom(roomId, guest.token);
});

async function awaitingPurchase() {
  const game = twoPlayerRoom();
  const { rooms, room, roomId, token } = game;
  await rooms.startGame(roomId, token, undefined, () => MAP);
  const engine = room.engine!;
  while (engine.phase === "Setup")
    await submitCapitalForSetup(
      rooms,
      roomId,
      engine.currentSetupPlayerIndex,
      engine.offeredCapitals[0],
    );
  const seat = engine.roundAnchor;
  const city = engine.board.tiles.find(({ propertyId }) => engine.findOwner(propertyId) === null)!;
  setCash(engine, seat, MAP.catalog.get(city.propertyId)!.purchasePrice + 500);
  placePlayer(engine, seat, city.index);
  armPhase(engine, { turnPhase: "AwaitingDecision", activeIndex: seat });
  armLanding(engine, { kind: "PropertyAvailable", propertyId: city.propertyId });
  return { ...game, seat, city };
}

it("购城回执抛错后首轮重连摘要也被拒发，再归座仍可取回原回执且只扣一次", async () => {
  const { connections, room, roomId, token, guest, seat, city } = await awaitingPurchase();
  const id = crypto.randomUUID();
  const buyerToken = [token, guest.token][seat];
  const buyer = socket(
    connections,
    roomId,
    seat,
    buyerToken,
    (msg) => {
      if (msg.type === "submissionResult" && msg.outcome === "accepted")
        throw new Error("模拟已受理回执丢失");
      return 1;
    },
    { claim: id },
  );
  const before = buyer.attempted[0];
  if (before.type !== "snapshot" || before.decisionOptions?.kind !== "landDecision")
    throw new Error("缺少购城抉择");
  const request = submissionMsg({
    roomId,
    seat,
    submissionId: "购城",
    decisionPoint: before.decisionPoint!,
    cmd: { type: "buyProperty" },
  });
  await buyer.connection.receive(request);
  const saved = buyer.attempted.at(-1)!;
  expect(saved).toMatchObject({ type: "submissionResult", outcome: "accepted" });
  expect(buyer.close).toHaveBeenCalledTimes(1);
  const failed = socket(connections, roomId, seat, buyerToken, () => 0, { resume: id });
  expect(failed.attempted.map((msg) => msg.type)).toEqual(["snapshot"]);
  expect(failed.connection.isCurrent()).toBe(false);
  expect(failed.close).toHaveBeenCalledTimes(1);

  const resumed = socket(connections, roomId, seat, buyerToken, () => 1, { resume: id });
  expect(buyer.connection.disconnect()).toBe(false);
  expect(failed.connection.disconnect()).toBe(false);
  await resumed.connection.receive(request);
  expect(resumed.attempted.at(-1)).toEqual(saved);
  connections.forceSnapshot(room);
  expect(resumed.attempted.map((msg) => msg.type)).toEqual([
    "snapshot",
    "submissionResult",
    "snapshot",
  ]);
  for (const msg of resumed.attempted) {
    if (msg.type !== "snapshot") continue;
    expect(msg.decisionPoint).not.toBe(before.decisionPoint);
    expect(msg.players[seat].cash).toBe(500);
    expect(msg.players[seat].properties).toContainEqual(
      expect.objectContaining({ propertyId: city.propertyId }),
    );
  }
  connections.dismissRoom(roomId, token);
});

it("普通战报发送异常保留连接，解散前按原行号补齐未交付的尾段", async () => {
  const { connections, room, roomId, token, guest } = await awaitingPurchase();
  let rejectLog = true;
  const host = socket(connections, roomId, 0, token, (msg) => {
    if (msg.type === "gameLog" && rejectLog) throw new Error("战报发送异常");
    return 1;
  });
  const other = socket(connections, roomId, 1, guest.token, () => 1);
  connections.forceSnapshot(room);
  other.connection.disconnect();
  // 归座前同步排空来宾离线消息，让房主先收到房间信息，再尝试发送战报。
  socket(connections, roomId, 1, guest.token, () => 1);
  expect(host.connection.isCurrent()).toBe(true);
  const failed = host.attempted.at(-1)!;
  if (failed.type !== "gameLog") throw new Error("缺少离线战报");
  rejectLog = false;
  connections.dismissRoom(roomId, token);
  const logs = host.attempted.filter((msg) => msg.type === "gameLog");
  expect(logs).toHaveLength(2);
  const final = logs[1];
  expect(final.offset).toBe(failed.offset);
  expect(final.lines.slice(0, failed.lines.length)).toEqual(failed.lines);
});
