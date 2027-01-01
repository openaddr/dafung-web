import { SeatConnections } from "@dafung/core/room/seat-connections";
import { WarReportReader } from "@dafung/core/protocol/seat-queries";
import { LobbyApi } from "@dafung/core/protocol/lobby-api";
import { recordingSeat } from "./recording-seat";
import { version } from "../../package.json";
import { expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  armPhase,
  giveJinnang,
  giveTreasure,
  grantProperty,
  placePlayer,
  setCash,
  setDefense,
  setJinnangPiles,
} from "@dafung/core/engine/planter";
import { TREASURES } from "@dafung/core/engine/treasures";
import type { GameLogMsg, ServerMsg, SnapshotMsg } from "@dafung/core/protocol/wire";
import { RoomRegistry } from "@dafung/core/room/room";
import { FileRoomPersistence } from "../../apps/server/src/room-persistence";
import { unownedRoute } from "../city-route";
import { makeEngine } from "../guanzhong-opening";
import { seatReplicaForTest } from "./seat-replica-fixture";
import { MAP } from "../../scripts/engine-helpers";
import { HeadlessPlayer } from "../../scripts/headless-player";
import { OnlineClient } from "../../scripts/online-client";
import { finishRoomCapitals } from "./room-capitals";
import { startSeededRoomServer } from "./production-server";

const WAIT_MS = 4_000;

it("战报随公开日志回退，等长的完整归座摘要也替换旧条目", () => {
  const report = new WarReportReader();
  const game = makeEngine(7);
  game.logEvent("system", null, "旧局", "old");
  const { log } = seatReplicaForTest(game, 0).snapshot;
  expect(report.read(log).at(-1)!.brief).toBe("旧局");
  expect(report.read(log.slice(0, -1)).at(-1)!.brief).not.toBe("旧局");
  report.read(log);
  const next = makeEngine(7);
  next.logEvent("system", null, "新局", "new");
  const replacement = seatReplicaForTest(next, 0).snapshot.log;
  expect(replacement.length).toBe(log.length);
  expect(report.read(replacement).at(-1)!.brief).toBe("新局");
});

async function seedRoom(persistence: FileRoomPersistence) {
  const registry = new RoomRegistry(persistence, undefined, undefined, {
    clock: { setTimeout: () => 1, clearTimeout: () => {} },
  });
  const { room, token } = registry.createRoom({
    seatCount: 2,
    botIdx: new Set(),
    hostConfig: { seed: 2 },
    guohao: "蜀",
  });
  const { roomId } = room;
  const tokens = [token, registry.joinSeat(roomId, "吴").token];
  registry.setMap(roomId, "guanzhong", token, new Set(["guanzhong"]));
  await registry.startGame(roomId, token, undefined, () => MAP);
  const engine = await finishRoomCapitals(registry, roomId);
  // 续局行军五步，第三步经过己城，停在无珍宝的对手城池后换席摸牌。
  const [start, , , passed, , end] = unownedRoute(engine, 6);
  placePlayer(engine, 0, start.index);
  grantProperty(engine, 0, passed.propertyId, 2);
  grantProperty(engine, 1, end.propertyId, 1);
  setDefense(engine, 0, passed.propertyId, 23);
  setCash(engine, 0, 4160);
  giveTreasure(engine, 0, [
    { ...TREASURES.find(({ id }) => id === "suanchou")!, id: "suanchou-18" },
    { ...TREASURES.find(({ id }) => id === "qingmei")!, id: "qingmei-25" },
  ]);
  giveTreasure(engine, 1, []);
  engine.gainSkill(0, "yingzi");
  engine.gainSkill(1, "yingzi");
  engine.replaceSkill(1, "yingzi", "huogong");
  giveJinnang(engine, 0, ["横征暴敛"]);
  giveJinnang(engine, 1, ["识破诡计"]);
  setJinnangPiles(engine, ["兵粮寸断", "随机应变"], []);
  expect(engine.activeIndex).toBe(0);
  armPhase(engine, { turnPhase: "AwaitingJinnang" });
  // 续局首摇在八面骰上得五，六面骰只得四。
  engine.dice.setRngState(6);
  persistence.save({ ...persistence.load(roomId)!, snapshot: engine.snapshot() });
  return { registry, roomId, tokens, start, passed, end };
}

it("两席从真实首连、换席摸牌和日志尾段读到各自视图，原座重连接回同一战报行号", async () => {
  const server = await startSeededRoomServer(({ roomsDir }) =>
    seedRoom(new FileRoomPersistence(roomsDir)),
  );
  const sockets: OnlineClient[] = [];
  try {
    const { roomId, tokens, start, passed, end } = server.fixture;
    const players = [new HeadlessPlayer(roomId, 0), new HeadlessPlayer(roomId, 1)];
    const lobby = new LobbyApi(() => server.base, fetch, version);
    const connect = async (seat: number) => {
      const socket = await OnlineClient.connect(
        lobby.wsUrl({ roomId, seatToken: tokens[seat] }, seat),
        { openTimeoutMs: WAIT_MS },
      );
      sockets.push(socket);
      await players[seat].connect(socket, WAIT_MS);
      return socket;
    };

    const first = await Promise.all(players.map(({ seat }) => connect(seat)));
    expect(first[0].snapshot!.players.map((row) => row.jinnangHand)).toEqual([["横征暴敛"], []]);
    expect(first[1].snapshot!.players.map((row) => row.jinnangHand)).toEqual([[], ["识破诡计"]]);
    expect(players.map(({ queries }) => queries.hand)).toEqual([["横征暴敛"], ["识破诡计"]]);
    const initialWarlords = players[0].queries.warlords;
    expect(players[1].queries.warlords).toEqual(initialWarlords);
    // Bun 的部分匹配可能改写嵌套数组元素，先复制查询结果以隔离座位副本。
    expect(structuredClone(initialWarlords[0])).toMatchObject({
      guohao: "蜀",
      cash: 4160,
      position: start.index,
      jinnangHandCount: 1,
      properties: expect.arrayContaining([
        expect.objectContaining({ propertyId: passed.propertyId, level: 2, defense: 23 }),
      ]),
      heldSkills: [{ skillId: "yingzi", lastFiredRound: null }],
      treasures: [
        expect.objectContaining({ id: "suanchou-18" }),
        expect.objectContaining({ id: "qingmei-25" }),
      ],
    });
    expect(initialWarlords[1].heldSkills).toEqual([{ skillId: "huogong", lastFiredRound: null }]);
    for (const row of initialWarlords) expect(row).not.toHaveProperty("jinnangHand");
    expect(players[0].act({ type: "pass" })).toEqual({ status: "submitted" });

    const updates = await Promise.all(
      players.map((player) =>
        player.readUntil(
          (message): message is SnapshotMsg =>
            message.type === "snapshot" && message.activeIndex === 1,
          "换席摸牌后的座位摘要",
          WAIT_MS,
        ),
      ),
    );
    const histories = players.map((player) => player.view.snapshot.log);
    for (const [seat, socket] of first.entries()) {
      const updated = updates[seat];
      const seen = socket.frames.slice(0, socket.frames.indexOf(updated));
      const anchor = seen
        .filter((message): message is SnapshotMsg => message.type === "snapshot")
        .at(-1)!;
      const afterAnchor = seen.slice(seen.indexOf(anchor) + 1);
      const draws = afterAnchor.flatMap((message) =>
        message.type === "events"
          ? message.events.filter((event) => event.kind === "jinnangDrawn")
          : [],
      );
      expect(draws).toHaveLength(1);
      expect(draws[0]).toMatchObject({ count: 2, seat: 1 });
      if (seat === 1) expect(draws[0]).toHaveProperty("cardIds", ["随机应变", "兵粮寸断"]);
      else expect(draws[0]).not.toHaveProperty("cardIds");
      const deliveredLog = [];
      for (const message of seen) {
        if (message.type === "snapshot") {
          deliveredLog.push(...message.log);
          expect(message.logCount).toBe(deliveredLog.length);
        }
        if (message.type === "gameLog") {
          expect(message.offset).toBe(deliveredLog.length);
          expect(JSON.stringify(message)).not.toContain("随机应变");
          deliveredLog.push(...message.lines);
        }
      }
      expect(deliveredLog.at(-1)?.detail).toBe("jinnangPass player=p0");
      expect(updated.logCount).toBe(deliveredLog.length + updated.log.length);
      expect(updated.logOffset).toBe(deliveredLog.length);
      expect(updated.pendingDebt).toBeNull();
      expect(updated.turnPhase).toBe("AwaitingJinnang");
      expect(JSON.stringify(updated.log)).not.toContain("随机应变");
      expect(histories[seat]).toEqual([...deliveredLog, ...updated.log]);
      const drawIndex = histories[seat].findIndex(
        ({ detail }, i) => i >= deliveredLog.length && detail.startsWith("jinnangDraw "),
      );
      const { queries } = players[seat];
      expect(queries.warlords[0]).toMatchObject({
        position: end.index,
        cash: 4160,
        jinnangHandCount: 1,
      });
      expect(queries.warlords[1].jinnangHandCount).toBe(3);
      expect(queries.hand).toEqual(
        seat === 0 ? ["横征暴敛"] : ["识破诡计", "随机应变", "兵粮寸断"],
      );
      expect(queries.warReport).toContainEqual({
        offset: drawIndex,
        round: 1,
        player: "吴",
        brief: "吴 抽了一张锦囊(手牌 2)",
      });
    }

    const beforeReconnect = players.map(({ queries }) => queries);
    await Promise.all(
      first.map((socket) => {
        socket.close();
        return socket.waitClosed(WAIT_MS);
      }),
    );
    const reconnected = await Promise.all(players.map(({ seat }) => connect(seat)));
    for (const [seat, socket] of reconnected.entries()) {
      const snapshot = socket.snapshot!;
      expect(snapshot.logOffset).toBe(0);
      expect(snapshot.log.slice(0, histories[seat].length)).toEqual(histories[seat]);
      expect(players[seat].queries).toEqual(beforeReconnect[seat]);
      expect(snapshot.players[0]).toMatchObject({ position: end.index, jinnangHandCount: 1 });
      expect(snapshot.players[0].jinnangHand).toEqual(seat === 0 ? ["横征暴敛"] : []);
      expect(snapshot.players[1].jinnangHand).toEqual(
        seat === 1 ? ["识破诡计", "随机应变", "兵粮寸断"] : [],
      );
    }
  } finally {
    for (const socket of sockets) socket.close();
    await server.close();
  }
}, 10_000);

it("单机座位从摘要接续普通拍和解散尾段，公开行号连续", async () => {
  const directory = mkdtempSync(join(tmpdir(), "dafung-seat-log-memory-"));
  try {
    const { registry, roomId, tokens } = await seedRoom(new FileRoomPersistence(directory));
    const frames: ServerMsg[] = [];
    const logArrived = Promise.withResolvers<GameLogMsg>();
    const connections = new SeatConnections(registry);
    connections.connect(
      roomId,
      0,
      tokens[0],
      recordingSeat(0, (frame) => {
        const message = JSON.parse(frame) as ServerMsg;
        frames.push(message);
        if (message.type === "gameLog") logArrived.resolve(message);
      }),
    );
    const anchor = frames[0];
    if (anchor.type !== "snapshot" || anchor.decisionPoint === null)
      throw new Error("单机座位缺少出牌摘要");
    const result = await registry.submitFromSeat(
      roomId,
      0,
      {
        roomId,
        seat: 0,
        decisionPoint: anchor.decisionPoint,
        submissionId: "单机今不用",
        cmd: { type: "useJinnang", cardId: null },
      },
      connections.broadcast,
    );
    expect(result.outcome).toBe("accepted");
    const tail = await Promise.race([
      logArrived.promise,
      Bun.sleep(WAIT_MS).then(() => {
        throw new Error("单机座位未收到普通日志尾段");
      }),
    ]);
    expect(tail.offset).toBe(anchor.logCount);
    expect(tail.lines).toContainEqual(expect.objectContaining({ brief: "蜀 锦囊今不用" }));
    connections.dismissRoom(roomId, tokens[0]);
    expect(frames.at(-1)).toEqual({ type: "dismissed", roomId });
    expect(frames.at(-2)).toMatchObject({
      type: "gameLog",
      offset: tail.offset + tail.lines.length,
      lines: [expect.objectContaining({ category: "room", detail: '{"type":"dismiss"}' })],
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
