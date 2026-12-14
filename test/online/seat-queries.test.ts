import { SeatConnections } from "@dafung/core/room/seat-connections";
import { LobbyApi } from "@dafung/core/protocol/lobby-api";
import { recordingSeat } from "./recording-seat";
import { version } from "../../package.json";
import { expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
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
import { MAP } from "../../scripts/engine-helpers";
import { HeadlessPlayer } from "../../scripts/headless-player";
import { OnlineClient } from "../../scripts/online-client";
import { submitCapitalForSetup } from "./room-capitals";

const WAIT_MS = 4_000;

async function seedRoom(persistence: FileRoomPersistence) {
  const registry = new RoomRegistry(persistence, undefined, undefined, {
    clock: { setTimeout: () => 1, clearTimeout: () => {} },
  });
  const { room, token } = registry.createRoom({
    seatCount: 2,
    botIdx: new Set(),
    hostConfig: { seed: 1 },
    guohao: "蜀",
  });
  const { roomId } = room;
  const tokens = [token, registry.joinSeat(roomId, "吴").token];
  registry.setMap(roomId, "guanzhong", token, new Set(["guanzhong"]));
  await registry.startGame(roomId, token, undefined, () => MAP);
  const engine = room.engine!;
  while (engine.phase === "Setup")
    await submitCapitalForSetup(
      registry,
      roomId,
      engine.currentSetupPlayerIndex,
      engine.offeredCapitals[0],
    );
  // 续局行军五步，第三步经过己城并摸一张锦囊。
  const [start, , , passed, , end] = unownedRoute(engine, 6);
  placePlayer(engine, 0, start.index);
  grantProperty(engine, 0, passed.propertyId, 2);
  setDefense(engine, 0, passed.propertyId, 23);
  setCash(engine, 0, 4160);
  giveTreasure(engine, 0, [
    { ...TREASURES.find(({ id }) => id === "suanchou")!, id: "suanchou-18" },
    { ...TREASURES.find(({ id }) => id === "qingmei")!, id: "qingmei-25" },
  ]);
  engine.gainSkill(0, "yingzi");
  engine.gainSkill(1, "yingzi");
  engine.replaceSkill(1, "yingzi", "huogong");
  giveJinnang(engine, 0, ["横征暴敛"]);
  giveJinnang(engine, 1, ["识破诡计"]);
  setJinnangPiles(engine, ["随机应变"], []);
  armPhase(engine, { phase: "Playing", turnPhase: "AwaitingJinnang", activeIndex: 0 });
  // 续局首摇在七面骰上得五，六面骰只得四。
  engine.dice.setRngState(1);
  persistence.save({ ...persistence.load(roomId)!, snapshot: engine.snapshot() });
  return { registry, roomId, tokens, start, passed, end };
}

it("两席从真实首连、行军摸牌和日志尾段读到各自视图，原座重连接回同一战报行号", async () => {
  const directory = mkdtempSync(join(tmpdir(), "dafung-seat-queries-"));
  const sockets: OnlineClient[] = [];
  let server: ReturnType<typeof Bun.spawn> | undefined;
  try {
    const rooms = join(directory, "rooms");
    const logs = join(directory, "logs");
    const extensions = join(directory, "extensions");
    mkdirSync(extensions);
    const { roomId, tokens, start, passed, end } = await seedRoom(new FileRoomPersistence(rooms));
    const port = Promise.withResolvers<number>();
    server = Bun.spawn(
      [
        process.execPath,
        "--eval",
        'const { engineServer } = await import("./apps/server/src/server.ts"); process.send(engineServer.port);',
      ],
      {
        cwd: join(import.meta.dir, "..", ".."),
        env: {
          ...process.env,
          PORT: "0",
          HOST: "127.0.0.1",
          ROOMS_DIR: rooms,
          LOGS_DIR: logs,
          EXTENSIONS_DIR: extensions,
          DECISION_TIMEOUT_MS: "0",
          RETENTION_WINDOW_MS: "0",
        },
        stdout: "ignore",
        stderr: "inherit",
        ipc: port.resolve,
      },
    );
    const listenPort = await Promise.race([
      port.promise,
      server.exited.then((code) => {
        throw new Error(`座位查询测试服务提前退出 (${code})`);
      }),
      Bun.sleep(WAIT_MS).then(() => {
        throw new Error("等待座位查询测试服务启动超时");
      }),
    ]);
    const players = [new HeadlessPlayer(roomId, 0), new HeadlessPlayer(roomId, 1)];
    const lobby = new LobbyApi(() => `http://127.0.0.1:${listenPort}`, fetch, version);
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

    const tails = await Promise.all(
      players.map((player) =>
        player.readUntil(
          (message): message is GameLogMsg =>
            message.type === "gameLog" &&
            message.lines.some((line) => line.detail.startsWith("jinnangDraw ")),
          "行军摸牌的普通日志尾段",
          WAIT_MS,
        ),
      ),
    );
    for (const [seat, socket] of first.entries()) {
      const tail = tails[seat];
      const seen = socket.frames.slice(0, socket.frames.indexOf(tail));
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
      expect(draws[0]).toMatchObject({ count: 1, reason: "cityPassed", tileIndex: passed.index });
      if (seat === 0) expect(draws[0]).toHaveProperty("cardIds", ["随机应变"]);
      else expect(draws[0]).not.toHaveProperty("cardIds");
      const deliveredLog = [...anchor.log];
      for (const message of [...afterAnchor, tail]) {
        if (message.type !== "gameLog") continue;
        expect(message.offset).toBe(deliveredLog.length);
        expect(JSON.stringify(message)).not.toContain("随机应变");
        for (const line of message.lines) deliveredLog.push(line);
      }
      expect(players[seat].view.snapshot.log).toEqual(deliveredLog);
      const drawIndex = tail.lines.findIndex(({ detail }) => detail.startsWith("jinnangDraw "));
      const { queries } = players[seat];
      expect(queries.warlords[0]).toMatchObject({
        position: end.index,
        cash: 4160,
        jinnangHandCount: 2,
      });
      expect(queries.hand).toEqual(seat === 0 ? ["横征暴敛", "随机应变"] : ["识破诡计"]);
      expect(queries.warReport).toContainEqual({
        offset: tail.offset + drawIndex,
        round: 1,
        player: "蜀",
        brief: "蜀 抽了一张锦囊(手牌 2)",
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
      const { offset, lines } = tails[seat];
      expect(snapshot.log.slice(offset, offset + lines.length)).toEqual(lines);
      expect(players[seat].queries).toEqual(beforeReconnect[seat]);
      expect(snapshot.players[0]).toMatchObject({ position: end.index, jinnangHandCount: 2 });
      expect(snapshot.players[0].jinnangHand).toEqual(seat === 0 ? ["横征暴敛", "随机应变"] : []);
      expect(snapshot.players[1].jinnangHand).toEqual(seat === 1 ? ["识破诡计"] : []);
    }
  } finally {
    for (const socket of sockets) socket.close();
    if (server?.exitCode === null) server.kill();
    await server?.exited;
    rmSync(directory, { recursive: true, force: true });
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
