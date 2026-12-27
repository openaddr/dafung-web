// 服务器崩溃恢复实测收口(#380,ADR-0007 持久化通路):落盘 → 新 registry 恢复 →
// 对局继续推进,覆盖三形态——进行中对局(双路续跑终态一致)/ 已终局(原样保留)/
// 损坏文件跳过(坏 JSON 走 persistence 层「跳过+console.warn」通道,结构损坏走
// room 层 hydrate 抛错→跳过并移除)。另用真实内存连接检查恢复后的座位下行。
// 慢例池(测试管线提速批):两条整局续跑恢复例——进行中对局恢复实测 14.8s / 已终局恢复
// 实测 8.0s(2026-10-30)——按「单例实测 ≥3s」判据入慢例池(口径见 docs/how-to/开发与测试.md
// 「把测试跑起来」),DAFUNG_SLOW=1 才跑(bun run test:slow),默认池 skip(skip 行可见);
// 其余用例常驻默认池。
import { submitAutopilot } from "./room-autopilot";
import { finishRoomCapitals, submitCapitalForSetup } from "./room-capitals";
import { describe, it, expect, spyOn } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { RoomRegistry } from "@dafung/core/room/room";
import type { RoomLogSink } from "@dafung/core/room/room";
import { SeatConnections } from "@dafung/core/room/seat-connections";
import { submissionMsg, type ServerMsg } from "@dafung/core/protocol/wire";
import { recordingSeat } from "./recording-seat";
import { FileRoomPersistence } from "../../apps/server/src/room-persistence";
import { MemoryRoomPersistence } from "@dafung/core/room/room-persistence";
import { ManualRoomClock } from "../infra/manual-room-clock";
import type { RoomRecord } from "@dafung/core/room/room-record";
import type { GameSnapshot } from "@dafung/core/engine/snapshot";
import { armLanding, armPhase, giveJinnang, setJinnangPiles } from "@dafung/core/engine/planter";
import { seatDecisionPointOf } from "@dafung/core/room/player-submissions";
import { MAP } from "../../scripts/engine-helpers";
import type { LoadedMap } from "@dafung/core/engine/board-loader";

// 慢例池开关:DAFUNG_SLOW=1(bun run test:slow)才跑,默认池 skip(skip 行可见);判据与实测耗时见文件头注。
const itSlow = it.skipIf(!process.env.DAFUNG_SLOW);

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const testMapProvider = (_id: string): LoadedMap => MAP;
const VALID_MAP_IDS = new Set(["guanzhong"]);

let dirSeq = 0;
function tmpDir(label: string): string {
  return join(import.meta.dir, "..", "..", "tmp", `recovery-${label}-${Date.now()}-${dirSeq++}`);
}

/** 开一局双人房(全真人),选都完毕进 Playing。 */
async function playingRoom(
  reg: RoomRegistry,
  hostConfig: RoomRecord["hostConfig"] = { seed: 42, target: 16000 },
): Promise<string> {
  const created = reg.createRoom({
    seatCount: 2,
    botIdx: new Set(),
    hostConfig,
  });
  const roomId = created.room.roomId;
  reg.joinSeat(roomId);
  reg.setMap(roomId, "guanzhong", created.token, VALID_MAP_IDS);
  await reg.startGame(roomId, created.token, undefined, testMapProvider);
  await finishRoomCapitals(reg, roomId);
  return roomId;
}

/** 托管全场后经注入时钟泵到终局:fireAll 推进 guard 续链/看门狗,直到 GameOver。
 *  #580 泵法:托管链 2s/步全部经 ManualRoomClock 定时,fireAll 逐拍放行,步间延续
 *  (microtask)在 sleep(2) 的宏任务间隙跑完——托管提交后驱动链在后台推进,
 *  全程零 await 整链,与生产「命令步间落地」同一通路。 */
async function pumpToGameOver(
  reg: RoomRegistry,
  roomId: string,
  clock: ManualRoomClock,
): Promise<void> {
  const e = () => reg.get(roomId)!.engine!;
  for (let i = 0; i < 4000 && e().phase !== "GameOver"; i++) {
    clock.fireAll();
    await sleep(2);
  }
  expect(e().phase).toBe("GameOver");
}

/** 终态对照投影:gameId(每次构造随机)与日志时间戳(墙钟)是两次运行必然不同的
 *  字段,归零后比较——其余逐字段必须一致。 */
function comparable(snap: GameSnapshot): string {
  return JSON.stringify({
    ...snap,
    gameId: "",
    log: snap.log.map((l) => ({ ...l, ts: 0 })),
  });
}

describe("RoomRegistry · 崩溃恢复", () => {
  itSlow(
    "进行中对局:落盘 → 新 registry 恢复保真 → 双路续跑到终局,终态一致",
    async () => {
      const dir1 = tmpDir("mid");
      let dir2: string | null = null;
      try {
        const clock1 = new ManualRoomClock();
        const reg1 = new RoomRegistry(new FileRoomPersistence(dir1), undefined, undefined, {
          clock: clock1,
        });
        const roomId = await playingRoom(reg1);
        const e1 = () => reg1.get(roomId)!.engine!;
        // 推进半局:托管当前决策归属座位,链在另一真人的决策点停——真实「进行中」存档点
        const firstOwner = e1().decisionOwner;
        await submitAutopilot(reg1, roomId, firstOwner, true);
        const other = 1 - firstOwner;
        expect(e1().phase).toBe("Playing");
        expect(e1().isOver).toBe(false);

        // 「进程崩溃」:此刻落盘记录拷入新目录,新 registry 恢复
        const rec = new FileRoomPersistence(dir1).load(roomId)!;
        dir2 = tmpDir("restored");
        const persistence2 = new FileRoomPersistence(dir2);
        persistence2.save(rec);
        const clock2 = new ManualRoomClock();
        const reg2 = new RoomRegistry(persistence2, undefined, undefined, {
          clock: clock2,
        });
        expect(reg2.restoreAll(testMapProvider)).toBe(1);
        const restored = reg2.get(roomId)!;
        expect(restored.engine).not.toBeNull();
        // 恢复保真:恢复引擎快照 === 崩溃时落盘快照(逐字段,含 rngState/日志)
        expect(JSON.stringify(restored.engine!.snapshot())).toBe(JSON.stringify(e1().snapshot()));

        // 双路续跑:A=原进程继续,B=恢复进程继续——同一存档点出发,终态一致
        await submitAutopilot(reg1, roomId, other, true);
        await submitAutopilot(reg2, roomId, other, true);
        await pumpToGameOver(reg1, roomId, clock1);
        await pumpToGameOver(reg2, roomId, clock2);
        expect(comparable(restored.engine!.snapshot())).toBe(comparable(e1().snapshot()));
        // 终局行(ADR-0014)两侧都在
        expect(e1().log.some((l) => l.category === "final")).toBe(true);
        expect(restored.engine!.log.some((l) => l.category === "final")).toBe(true);
      } finally {
        rmSync(dir1, { recursive: true, force: true });
        if (dir2) rmSync(dir2, { recursive: true, force: true });
      }
    },
    120_000,
  );

  itSlow(
    "已终局:恢复后相位/快照原样保留",
    async () => {
      const dir = tmpDir("final");
      try {
        const clock = new ManualRoomClock();
        const reg1 = new RoomRegistry(new FileRoomPersistence(dir), undefined, undefined, {
          clock,
        });
        const roomId = await playingRoom(reg1);
        await submitAutopilot(reg1, roomId, 0, true);
        await submitAutopilot(reg1, roomId, 1, true);
        await pumpToGameOver(reg1, roomId, clock);
        const finalSnap = reg1.get(roomId)!.engine!.snapshot();

        const reg2 = new RoomRegistry(new FileRoomPersistence(dir));
        expect(reg2.restoreAll(testMapProvider)).toBe(1);
        const restored = reg2.get(roomId)!;
        expect(restored.engine!.phase).toBe("GameOver");
        expect(restored.engine!.isOver).toBe(true);
        expect(JSON.stringify(restored.engine!.snapshot())).toBe(JSON.stringify(finalSnap));
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    120_000,
  );

  it("开局和房间状态先保存，托管保存失败后可在重启房间续写日志", async () => {
    const dir = tmpDir("room-log");
    const clock = new ManualRoomClock();
    const persistence = new FileRoomPersistence(dir);
    let archived: GameSnapshot["log"] = [];
    const snapshotsAtArchive: (GameSnapshot["log"] | undefined)[] = [];
    const archive: RoomLogSink = ({ roomId, engine }) => {
      if (engine === null) throw new Error("大厅不归档对局日志");
      archived = [...engine.log];
      snapshotsAtArchive.push(persistence.load(roomId)?.snapshot?.log);
    };
    try {
      const registry = new RoomRegistry(persistence, undefined, archive, { clock });
      const roomId = await playingRoom(registry);
      await registry.markSeatOffline(roomId, 0, new Set([1]));
      const savedLog = archived;
      const fail = spyOn(persistence, "save").mockImplementationOnce(() => {
        throw new Error("房间保存中断");
      });
      try {
        await expect(submitAutopilot(registry, roomId, 1, true)).rejects.toThrow("房间保存中断");
      } finally {
        fail.mockRestore();
      }
      const rebooted = new RoomRegistry(persistence, undefined, archive, { clock });
      expect(rebooted.restoreAll(testMapProvider)).toBe(1);
      const restored = rebooted.get(roomId)!;
      expect(restored.hostSeat).toBe(1);
      expect(restored.autoPilot.has(1)).toBe(false);
      expect(archived).toEqual(savedLog);
      expect(archived).toEqual(restored.engine!.log);
      expect(snapshotsAtArchive[0]?.some((line) => line.category === "room")).toBe(true);
      await submitAutopilot(rebooted, roomId, 1, true);
      expect(archived.slice(savedLog.length)).toContainEqual(
        expect.objectContaining({
          category: "room",
          detail: JSON.stringify({ type: "autopilot", seat: 1, on: true, by: "self" }),
        }),
      );
      expect(snapshotsAtArchive.at(-1)).toEqual(archived);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("解散删除失败时保留房间存档和日志，重试只归档一次解散行", async () => {
    const dir = tmpDir("dismiss-log");
    const persistence = new FileRoomPersistence(dir);
    let archived: GameSnapshot["log"] = [];
    const registry = new RoomRegistry(
      persistence,
      undefined,
      ({ engine }) => {
        archived = [...engine!.log];
      },
      { clock: new ManualRoomClock() },
    );
    try {
      const roomId = await playingRoom(registry);
      const host = registry.get(roomId)!.seats[0].token!;
      const before = archived;
      const pending = join(dir, `${roomId}.json.pending`);
      mkdirSync(pending);
      expect(() => registry.dismissRoom(roomId, host)).toThrow();
      expect(archived).toEqual(before);
      expect(persistence.exists(roomId)).toBe(true);
      expect(registry.get(roomId)?.engine?.log).toEqual(before);
      rmSync(pending, { recursive: true });
      registry.dismissRoom(roomId, host);
      expect(persistence.exists(roomId)).toBe(false);
      expect(archived.slice(before.length)).toEqual([
        expect.objectContaining({ category: "room", detail: '{"type":"dismiss"}' }),
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("两名电脑选都之间解散房间，下一步不会重新写出已删除的存档", async () => {
    const clock = new ManualRoomClock();
    const persistence = new MemoryRoomPersistence();
    const registry = new RoomRegistry(persistence, undefined, undefined, { clock, botStepMs: 1 });
    const { room, token } = registry.createRoom({
      seatCount: 3,
      botIdx: new Set([1, 2]),
      hostConfig: { seed: 5 },
      guohao: "魏",
    });
    registry.setMap(room.roomId, "guanzhong", token, VALID_MAP_IDS);
    const started = registry.startGame(room.roomId, token, undefined, testMapProvider);
    expect(room.engine!.currentDraftIndex).toBe(1);
    expect(clock.size).toBe(1);
    registry.dismissRoom(room.roomId, token);
    clock.fireAll();
    await Promise.resolve();
    expect(persistence.exists(room.roomId)).toBe(false);
    await started;
  });

  it("恢复真人提交后的交接点会继续原生 bot 出牌，原座重发取得原回执", async () => {
    const persistence = new MemoryRoomPersistence();
    const registry = new RoomRegistry(persistence, undefined, undefined, {
      clock: new ManualRoomClock(),
    });
    const { room, token } = registry.createRoom({
      seatCount: 2,
      botIdx: new Set([1]),
      hostConfig: { seed: 1 }, // 真人与下一席 bot 在同一轮交接。
    });
    const { roomId } = room;
    registry.setMap(roomId, "guanzhong", token, VALID_MAP_IDS);
    await registry.startGame(roomId, token, undefined, testMapProvider);
    const engine = room.engine!;
    while (engine.phase === "Setup") {
      await submitCapitalForSetup(registry, roomId, 0, engine.offeredCapitals[0]);
    }
    const city = engine.board.tiles.find(
      ({ propertyId }) => propertyId != null && engine.findOwner(propertyId) === null,
    );
    if (city?.propertyId == null) throw new Error("测试地图缺少无主城");
    armPhase(engine, { activeIndex: 0, turnPhase: "AwaitingDecision" });
    armLanding(engine, { kind: "PropertyAvailable", propertyId: city.propertyId });
    giveJinnang(engine, 0, []);
    giveJinnang(engine, 1, ["横征暴敛"]);
    setJinnangPiles(engine, [], []);

    const decisionPoint = seatDecisionPointOf(room, 0);
    if (decisionPoint === null) throw new Error("真人座位缺少落格授权");
    const submission = {
      roomId,
      seat: 0,
      decisionPoint,
      submissionId: "真人放弃购城",
      cmd: { type: "endDecision" },
    } as const;
    const atHandoff = new MemoryRoomPersistence();
    const accepted = await registry.submitFromSeat(roomId, 0, submission, () => {
      if (atHandoff.exists(roomId)) return;
      const saved = persistence.load(roomId);
      if (saved === null) throw new Error("向原生 bot 交接前未保存真人提交");
      atHandoff.save(structuredClone(saved));
    });
    expect(accepted.outcome).toBe("accepted");
    expect(atHandoff.load(roomId)).toMatchObject({
      autoPilot: [],
      snapshot: { activeIndex: 1, turnPhase: "AwaitingJinnang" },
    });

    const clock = new ManualRoomClock();
    const rebooted = new RoomRegistry(atHandoff, undefined, undefined, { clock, botStepMs: 1 });
    expect(rebooted.restoreAll(testMapProvider)).toBe(1);
    const restored = rebooted.get(roomId)!.engine!;
    expect(restored.turnPhase).toBe("AwaitingJinnang");
    clock.fireAll();
    expect(restored.turnPhase).toBe("Roll");
    expect(restored.jinnangDiscard).toEqual(["横征暴敛"]);
    expect(rebooted.validateSeat(roomId, 0, token)).toBe(true);
    expect(await rebooted.submitFromSeat(roomId, 0, submission)).toEqual(accepted);
  });

  it("地图默认目标改变时，保留冲突存档并继续恢复房主自定目标的房间", async () => {
    const dir = tmpDir("target-change");
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const persistence = new FileRoomPersistence(dir);
      const original = new RoomRegistry(persistence);
      const fromMap = await playingRoom(original, { seed: 42 });
      const custom = await playingRoom(original, { seed: 42, target: 40000 });
      const file = join(dir, `${fromMap}.json`);
      const before = readFileSync(file);

      const restored = new RoomRegistry(persistence);
      expect(restored.restoreAll(() => ({ ...MAP, targetNetWorth: MAP.targetNetWorth + 1 }))).toBe(
        1,
      );
      expect(restored.get(fromMap)).toBeUndefined();
      expect(restored.get(custom)!.engine!.targetNetWorth).toBe(40000);
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining(fromMap),
        expect.stringContaining("targetNetWorth"),
      );
      expect(readFileSync(file)).toEqual(before);
      expect(new RoomRegistry(persistence).restoreAll(testMapProvider)).toBe(2);
    } finally {
      warn.mockRestore();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("文件名与房间码不符时，告警并保留原文件，不会重复恢复同一房间", () => {
    const dir = tmpDir("mismatched-room");
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const persistence = new FileRoomPersistence(dir);
      const { room } = new RoomRegistry(persistence).createRoom({
        seatCount: 2,
        botIdx: new Set(),
        hostConfig: {},
      });
      writeFileSync(join(dir, "copy.json"), JSON.stringify(persistence.load(room.roomId)));
      const registry = new RoomRegistry(persistence);
      expect(registry.restoreAll(testMapProvider)).toBe(1);
      expect(registry.get(room.roomId)).toBeDefined();
      expect(persistence.exists("copy")).toBe(true);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("copy.json"));
    } finally {
      warn.mockRestore();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("损坏文件跳过:坏 JSON 走 persistence 跳过通道;结构损坏跳过并移除;好房间照常恢复", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    const dir = tmpDir("corrupt");
    try {
      const persistence = new FileRoomPersistence(dir);
      const reg1 = new RoomRegistry(persistence);
      const created = reg1.createRoom({ seatCount: 2, botIdx: new Set([1]), hostConfig: {} });
      const goodId = created.room.roomId;
      // 形态①:整文件坏 JSON(load 跳过并告警，文件保留)
      writeFileSync(join(dir, "invalid.json"), "{ not json", "utf-8");
      expect(persistence.load("invalid")).toBeNull();
      // 形态②:JSON 合法但快照存在而缺 mapId(room 层 hydrate 抛 → 跳过并移除)
      persistence.save({
        roomId: "BROK",
        seatCount: 2,
        seats: [
          { kind: "human", token: "t", guohao: null, reconnectId: null },
          { kind: "bot", token: null, guohao: null, reconnectId: null },
        ],
        hostSeat: 0,
        autoPilot: [],
        hostConfig: {},
        mapId: null,
        snapshot: {},
      } as unknown as RoomRecord);
      const badIdentity = persistence.load(goodId)!;
      badIdentity.seats[0].reconnectId = "";
      persistence.save({ ...badIdentity, roomId: "bad-id" });
      expect(persistence.listIds().sort()).toEqual(["BROK", "bad-id", "invalid", goodId].sort());

      const reg2 = new RoomRegistry(persistence);
      expect(reg2.restoreAll(testMapProvider)).toBe(1); // 只恢复好房间
      expect(reg2.get(goodId)).toBeDefined();
      expect(reg2.get("BROK")).toBeUndefined(); // 结构损坏:跳过
      expect(persistence.exists("BROK")).toBe(false); // 且移除记录文件
      expect(persistence.exists("bad-id")).toBe(false);
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining("bad-id"),
        expect.stringContaining("归座身份损坏"),
      );
      expect(persistence.exists("invalid")).toBe(true); // 坏文件原样保留(不静默吞)
      expect(warn.mock.calls.length).toBeGreaterThanOrEqual(2); // 两条损坏通道都告警过
    } finally {
      warn.mockRestore();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("恢复后归座不重播开局事件，今不用提交后重复通知也只交付一次", async () => {
    const persistence = new MemoryRoomPersistence();
    const registry = () =>
      new RoomRegistry(persistence, undefined, undefined, { clock: new ManualRoomClock() });
    const original = registry();
    const roomId = await playingRoom(original);
    const { seats, engine } = original.get(roomId)!;
    const seat = engine!.decisionOwner;

    const restored = registry();
    const connections = new SeatConnections(restored);
    expect(restored.restoreAll(testMapProvider, connections.restore, connections.broadcast)).toBe(
      1,
    );
    const room = restored.get(roomId)!;
    const frames: ServerMsg[] = [];
    const connection = connections.connect(
      roomId,
      seat,
      seats[seat].token!,
      recordingSeat(seat, (frame) => frames.push(JSON.parse(frame))),
    );
    const summary = frames[0];
    if (summary.type !== "snapshot" || summary.decisionPoint === null)
      throw new Error("恢复后未收到本席决策点");
    expect(summary.turnPhase).toBe("AwaitingJinnang");
    connections.broadcast(room);
    await connection.receive(
      submissionMsg({
        roomId,
        seat,
        decisionPoint: summary.decisionPoint,
        submissionId: "恢复后今不用",
        cmd: { type: "useJinnang", cardId: null },
      }),
    );
    connections.broadcast(room);
    await sleep(0);
    expect(frames.find((frame) => frame.type === "submissionResult")).toMatchObject({
      outcome: "accepted",
    });
    expect(frames.filter((frame) => frame.type === "events")).toMatchObject([
      {
        events: [{ kind: "jinnangPhaseResumed", seat, turnPhase: "Roll" }],
        decisionPoint: null,
      },
    ]);
    connections.shutdown(room);
  });
});
