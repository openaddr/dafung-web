// 服务器崩溃恢复实测收口(#380,ADR-0007 持久化通路):落盘 → 新 registry 恢复 →
// 对局继续推进,覆盖三形态——进行中对局(双路续跑终态一致)/ 已终局(原样保留)/
// 损坏文件跳过(坏 JSON 走 persistence 层「跳过+console.warn」通道,结构损坏走
// room 层 hydrate 抛错→跳过并移除)。另有 #388 恢复播种(seenBatches/settledTurnPhase)
// 与恢复路径的咬合测试。全程 FileRoomPersistence 真落盘(worktree tmp/ 下,用后即清),
// 定时一律注入 ManualRoomClock,零真实等待。
// 慢例池(测试管线提速批):两条整局续跑恢复例——进行中对局恢复实测 14.8s / 已终局恢复
// 实测 8.0s(2026-10-30)——按「单例实测 ≥3s」判据入慢例池(口径见 docs/how-to/开发与测试.md
// 「把测试跑起来」),DAFUNG_SLOW=1 才跑(bun run test:slow),默认池 skip(skip 行可见);
// 其余两例轻,常驻默认池。
import { submitAutopilot } from "./room-autopilot";
import { submitCapitalForSetup } from "./room-capitals";
import { describe, it, expect, spyOn } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { RoomRegistry } from "@dafung/core/room/room";
import type { RoomLogSink, RoomSession } from "@dafung/core/room/room";
import { FileRoomPersistence } from "../../apps/server/src/room-persistence";
import { MemoryRoomPersistence } from "@dafung/core/room/room-persistence";
import { ManualRoomClock } from "../infra/manual-room-clock";
import type { RoomRecord } from "@dafung/core/room/room-record";
import type { GameEvent } from "@dafung/core/engine/game-events";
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
async function playingRoom(reg: RoomRegistry): Promise<string> {
  const created = reg.createRoom({
    seatCount: 2,
    botIdx: new Set(),
    hostConfig: { seed: 42, target: 16000 }, // 压低达标线:跑到终局族回到旧局长量级(见 room.test.ts playingRoom)
  });
  const roomId = created.room.roomId;
  reg.joinSeat(roomId);
  reg.setMap(roomId, "guanzhong", created.token, VALID_MAP_IDS);
  await reg.startGame(roomId, created.token, undefined, testMapProvider);
  const e = () => reg.get(roomId)!.engine!;
  for (let i = 0; i < 20 && e().phase === "Setup"; i++) {
    await submitCapitalForSetup(reg, roomId, e().currentSetupPlayerIndex, e().offeredCapitals[0]!);
  }
  expect(e().phase).toBe("Playing");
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

describe("RoomRegistry · 崩溃恢复(#380 三形态 + #388 播种咬合)", () => {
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
          { kind: "human", token: "t", guohao: null },
          { kind: "bot", token: null, guohao: null },
        ],
        hostSeat: 0,
        autoPilot: [],
        hostConfig: {},
        mapId: null,
        snapshot: {},
      } as unknown as RoomRecord);
      expect(persistence.listIds().sort()).toEqual(["BROK", "invalid", goodId].sort());

      const reg2 = new RoomRegistry(persistence);
      expect(reg2.restoreAll(testMapProvider)).toBe(1); // 只恢复好房间
      expect(reg2.get(goodId)).toBeDefined();
      expect(reg2.get("BROK")).toBeUndefined(); // 结构损坏:跳过
      expect(persistence.exists("BROK")).toBe(false); // 且移除记录文件
      expect(persistence.exists("invalid")).toBe(true); // 坏文件原样保留(不静默吞)
      expect(warn.mock.calls.length).toBeGreaterThanOrEqual(2); // 两条损坏通道都告警过
    } finally {
      warn.mockRestore();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("#388 恢复播种咬合:恢复批基线按引用去重,重启后旧批不重发;新转移只追加新批", async () => {
    const persistence = new MemoryRoomPersistence(); // 播种语义与介质无关,内存表聚焦引用契约
    const clock1 = new ManualRoomClock();
    const reg1 = new RoomRegistry(persistence, undefined, undefined, { clock: clock1 });
    const created = reg1.createRoom({
      seatCount: 2,
      botIdx: new Set([1]),
      hostConfig: { seed: 8 },
    });
    const roomId = created.room.roomId;
    reg1.setMap(roomId, "guanzhong", created.token, VALID_MAP_IDS);
    await reg1.startGame(roomId, created.token, undefined, testMapProvider);
    const e1 = () => reg1.get(roomId)!.engine!;
    // host 选都 → 服务器驱动余下 bot 座位接棒,直到停下(必有非空事件批)
    for (let i = 0; i < 20 && e1().phase === "Setup"; i++) {
      await submitCapitalForSetup(
        reg1,
        roomId,
        e1().currentSetupPlayerIndex,
        e1().offeredCapitals[0]!,
      );
    }
    const batchAtCrash = e1().gameEvents;
    expect(batchAtCrash.length).toBeGreaterThan(0);
    const firstEventAtCrash = batchAtCrash[0];

    // 模拟 server.ts restoreAll 回调的 #388 播种(seenBatches/settledTurnPhase;
    // server.ts 模块顶层 Bun.serve 不可 import,此处按同一回调契约钉住咬合)
    const seenBatches = new Map<string, GameEvent[]>();
    const settledTurnPhase = new Map<string, string | null>();
    const reg2 = new RoomRegistry(persistence);
    reg2.restoreAll(testMapProvider, (room) => {
      const e = room.engine;
      if (e) {
        seenBatches.set(room.roomId, e.gameEvents);
        settledTurnPhase.set(room.roomId, e.turnPhase);
      }
    });
    const e2 = reg2.get(roomId)!.engine!;
    const turnPhaseAtRestore = e2.turnPhase;
    const seededBatch = seenBatches.get(roomId)!;
    // 咬合 1:恢复引擎的当前批引用 === 播种引用(server 端按引用去重的凭据)
    expect(e2.gameEvents).toBe(seededBatch);
    // 咬合 2:按 server 的 accumulate 口径(同引用不重收)——恢复批不重发
    const accumulate = (room: RoomSession): GameEvent[] => {
      const batch = room.engine?.gameEvents;
      if (!batch) return [];
      if (seenBatches.get(room.roomId) === batch) return [];
      seenBatches.set(room.roomId, batch);
      return batch.length > 0 ? [...batch] : [];
    };
    expect(accumulate(reg2.get(roomId)!)).toEqual([]);
    // 咬合 3:恢复后新转移 → 批引用换新,只追加新批事件,旧批不混入。
    // 按停点相位发真人命令(锦囊「今不用」/起摇),驱动一次真实转移。
    let appended: GameEvent[] = [];
    for (let i = 0; i < 50; i++) {
      const room2 = reg2.get(roomId)!;
      const e = room2.engine!;
      if (e.phase !== "Playing") break;
      const acc = accumulate(room2);
      if (acc.length > 0) {
        appended = acc;
        break;
      }
      if (e.turnPhase === "AwaitingJinnang")
        await reg2.applyCommand(roomId, { type: "useJinnang", cardId: null });
      else if (e.turnPhase === "Roll") await reg2.applyCommand(roomId, { type: "rollAndMove" });
      else break;
    }
    expect(appended.length).toBeGreaterThan(0);
    expect(appended[0]).not.toBe(firstEventAtCrash);
    // 咬合 4:结算相位基线 = 恢复引擎当时 turnPhase(决策窗退出检测的起点)
    expect(settledTurnPhase.get(roomId)).toBe(turnPhaseAtRestore);
  });
});
