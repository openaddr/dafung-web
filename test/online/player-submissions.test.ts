import { SeatConnections } from "@dafung/core/room/seat-connections";
import { recordingSeat } from "./recording-seat";
import { startThreeSeatRoom } from "./room-capitals";
import { afterEach, expect, it, spyOn } from "bun:test";
import { linkSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  armLanding,
  armPhase,
  giveJinnang,
  pinDice,
  placePlayer,
  setCash,
} from "@dafung/core/engine/planter";
import {
  dispatchInbound,
  submissionMsg,
  type PlayerSubmission,
  type ServerMsg,
} from "@dafung/core/protocol/wire";
import { seatDecisionPointOf, stageEngineChange } from "@dafung/core/room/player-submissions";
import { projectSeatSummary } from "@dafung/core/room/seat-projection";
import { reactionTimingOf } from "@dafung/core/room/reaction-deadline";
import {
  RoomRegistry,
  type RoomClock,
  type RoomLogSink,
  type RoomSession,
} from "@dafung/core/room/room";
import { FileRoomPersistence } from "../../apps/server/src/room-persistence";
import { MAP } from "../../scripts/engine-helpers";

const directories: string[] = [];
afterEach(() => {
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function registryFor(
  persistence: FileRoomPersistence,
  {
    logSink,
    clock = { now: () => 0, setTimeout: () => 1, clearTimeout: () => {} },
  }: { logSink?: RoomLogSink; clock?: RoomClock } = {},
): RoomRegistry {
  return new RoomRegistry(persistence, undefined, logSink, { clock, reactionWindowMs: 1000 });
}

async function playingRoom(options?: Parameters<typeof registryFor>[1]) {
  const dir = mkdtempSync(join(tmpdir(), "dafung-submission-"));
  directories.push(dir);
  const persistence = new FileRoomPersistence(dir);
  const registry = registryFor(persistence, options);
  const { room, roomId, engine } = await startThreeSeatRoom(registry);
  giveJinnang(engine, 0, ["兵粮寸断", "兵粮寸断"]);
  giveJinnang(engine, 1, []);
  giveJinnang(engine, 2, []);
  armPhase(engine, { phase: "Playing", turnPhase: "AwaitingJinnang", activeIndex: 0 });
  return { registry, room, roomId, persistence, engine, dir };
}

function submission(
  room: RoomSession,
  seat: number,
  submissionId: string,
  cmd: PlayerSubmission["cmd"],
): PlayerSubmission {
  const decisionPoint = seatDecisionPointOf(room, seat);
  if (decisionPoint === null) throw new Error(`座位 ${seat} 此时没有决策点`);
  return { roomId: room.roomId, seat, submissionId, decisionPoint, cmd };
}

it("行军草稿复用已完成的日志行，提交时才采用新事件、日志和骰源", async () => {
  const { engine } = await playingRoom();
  engine.submitCommand({ type: "useJinnang", cardId: null });
  const history = engine.log;
  const before = structuredClone(engine.snapshot());
  const { snapshot, commit } = stageEngineChange(engine, (draft) => {
    expect(draft.gameEvents).toEqual(before.events);
    expect(draft.gameEvents[0]).not.toBe(engine.gameEvents[0]);
    return draft.submitCommand({ type: "rollAndMove" });
  });
  expect(engine.snapshot()).toEqual(before);
  expect(snapshot.log).not.toBe(history);
  for (const [i, line] of history.entries()) expect(snapshot.log[i]).toBe(line);
  expect(snapshot.log.length).toBeGreaterThan(history.length);
  expect(snapshot.events).toContainEqual(expect.objectContaining({ kind: "diceRolled" }));
  expect(snapshot.rngState).not.toBe(before.rngState);
  commit();
  expect(engine.snapshot()).toEqual(snapshot);
});

it("同一提交并发到达、落盘后重启再投均取回首次受理；同号改载荷不能替换原回执", async () => {
  const { registry, room, roomId, persistence, engine } = await playingRoom();
  const first = submission(room, 0, "开选", {
    type: "useJinnang",
    cardId: "兵粮寸断",
    handIndex: 1,
  });
  const [accepted, duplicate] = await Promise.all([
    registry.submitFromSeat(roomId, 0, first),
    registry.submitFromSeat(roomId, 0, first),
  ]);
  expect(accepted.outcome).toBe("accepted");
  expect(duplicate).toEqual(accepted);
  expect(engine.pendingJinnang).toEqual({ cardId: "兵粮寸断", handIndex: 1 });
  const oldPoint = first.decisionPoint;
  const nextPoint = seatDecisionPointOf(room, 0);
  expect(nextPoint).not.toBe(oldPoint);
  const rebooted = registryFor(persistence);
  expect(rebooted.restoreAll(() => MAP)).toBe(1);
  const restored = rebooted.get(roomId)!;
  expect(seatDecisionPointOf(restored, 0)).toBe(nextPoint);
  const differentPayload: PlayerSubmission = {
    ...first,
    cmd: { type: "useJinnang", cardId: "兵粮寸断", handIndex: 0 },
  };
  expect(await rebooted.submitFromSeat(roomId, 0, differentPayload)).toMatchObject({
    outcome: "rejected",
    reason: expect.stringContaining("提交编号"),
  });
  expect(await rebooted.submitFromSeat(roomId, 0, first)).toEqual(accepted);
  expect(restored.engine!.log).toHaveLength(engine.log.length);
});

it("上行把回执只发给连接座位，诊断请求号可换；旧命令不能替代原决策点", async () => {
  const { registry, room, roomId, engine } = await playingRoom();
  const open = submission(room, 0, "选牌", {
    type: "useJinnang",
    cardId: "兵粮寸断",
    handIndex: 1,
  });
  const replies: ServerMsg[] = [];
  const send = (raw: string, seat: number) =>
    dispatchInbound(
      raw,
      {
        submit: (input) => registry.submitFromSeat(roomId, seat, input),
      },
      { sendCommandResult: (frame) => replies.push(JSON.parse(frame)) },
    );
  await send(submissionMsg(open, 1), 1);
  expect(replies.pop()).toMatchObject({
    type: "submissionResult",
    outcome: "rejected",
    submissionId: "选牌",
    requestId: 1,
  });
  expect(engine.pendingJinnang).toBeNull();
  await send(submissionMsg(open, 5), 0);
  const accepted = replies.pop();
  if (accepted?.type !== "submissionResult") throw new Error("缺少选牌回执");
  expect(accepted).toMatchObject({
    type: "submissionResult",
    outcome: "accepted",
    submissionId: "选牌",
    requestId: 5,
  });
  expect(
    await send(
      JSON.stringify({ type: "cmd", cmd: { type: "useJinnang", cardId: null, cancel: true } }),
      0,
    ),
  ).toMatchObject({
    ok: false,
    reason: "unknownShape",
  });
  const decisionPoint = seatDecisionPointOf(room, 0);
  if (decisionPoint === null) throw new Error("缺少目标段决策点");
  const obsolete = {
    ...open,
    decisionPoint,
    submissionId: "旧返回命令",
    cmd: { ...open.cmd, back: true },
  };
  expect(await send(submissionMsg(obsolete, 6), 0)).toMatchObject({
    ok: false,
    reason: "unknownShape",
  });
  expect(engine.pendingJinnang).toEqual({ cardId: "兵粮寸断", handIndex: 1 });
  await send(submissionMsg(open, 9), 0);
  expect(replies.pop()).toEqual({ ...accepted, requestId: 9 });
});

it("内存入座和提交后的校准各自只拿本席手牌", async () => {
  const { registry, room, roomId } = await playingRoom();
  const messages = [[], []] as ServerMsg[][];
  const connections = new SeatConnections(registry);
  for (const seat of [0, 1]) {
    connections.connect(
      roomId,
      seat,
      room.seats[seat].token!,
      recordingSeat(seat, (frame) => messages[seat].push(JSON.parse(frame))),
    );
  }
  function ownHands() {
    return messages.map(
      (stream) => stream.filter((msg) => msg.type === "snapshot").at(-1)!.players[0].jinnangHand,
    );
  }
  expect(ownHands()).toEqual([["兵粮寸断", "兵粮寸断"], []]);
  for (const stream of messages) stream.length = 0;
  const open = submission(room, 0, "选牌", {
    type: "useJinnang",
    cardId: "兵粮寸断",
    handIndex: 1,
  });
  await registry.submitFromSeat(roomId, 0, open, connections.broadcast);
  connections.forceSnapshot(room);
  expect(ownHands()).toEqual([["兵粮寸断", "兵粮寸断"], []]);
});

it("写盘失败可原样重试，原房间文件在下次原子替换前保持完整", async () => {
  const { registry, room, roomId, persistence, engine, dir } = await playingRoom();
  const pick = submission(room, 0, "选择兵粮寸断", {
    type: "useJinnang",
    cardId: "兵粮寸断",
    handIndex: 1,
  });
  // 硬链保留当前已提交文件；就地截断重写会破坏这份旧版本。
  const previous = join(dir, "上一版本");
  linkSync(join(dir, `${roomId}.json`), previous);
  const oldFile = readFileSync(previous, "utf8");
  const fail = spyOn(persistence, "save").mockImplementationOnce(() => {
    throw new Error("磁盘已满");
  });
  try {
    await expect(registry.submitFromSeat(roomId, 0, pick)).rejects.toThrow("磁盘已满");
  } finally {
    fail.mockRestore();
  }
  expect(engine.pendingJinnang).toBeNull();
  expect(seatDecisionPointOf(room, 0)).toBe(pick.decisionPoint);
  expect((await registry.submitFromSeat(roomId, 0, pick)).outcome).toBe("accepted");
  expect(engine.pendingJinnang).toEqual({ cardId: "兵粮寸断", handIndex: 1 });
  expect(readFileSync(previous, "utf8")).toBe(oldFile);
});

it("决胜拼点保存失败后重试仍使用同一组钉骰，成功才消费", async () => {
  const { registry, room, roomId, persistence, engine } = await playingRoom();
  const tile = engine.board.tiles.find(({ propertyId }) => engine.findOwner(propertyId) === null)!;
  placePlayer(engine, 0, tile.index);
  armPhase(engine, { turnPhase: "AwaitingDecision" });
  armLanding(engine, { kind: "PropertyAvailable", propertyId: tile.propertyId });
  for (const seat of [1, 2]) setCash(engine, seat, engine.targetNetWorth);
  pinDice(engine, "duel", [6, 1, 2]);
  const finish = submission(room, 0, "结束回合", { type: "endDecision" });
  const fail = spyOn(persistence, "save").mockImplementationOnce(() => {
    throw new Error("保存决胜失败");
  });
  try {
    await expect(registry.submitFromSeat(roomId, 0, finish)).rejects.toThrow("保存决胜失败");
  } finally {
    fail.mockRestore();
  }
  expect(engine.turnPhase).toBe("AwaitingDecision");
  expect(engine.winner).toBeNull();
  expect(await registry.submitFromSeat(roomId, 0, finish)).toMatchObject({ outcome: "accepted" });
  expect(engine.gameEvents).toContainEqual(
    expect.objectContaining({
      kind: "duelResolved",
      sides: [
        { seat: 1, roll: 6 },
        { seat: 2, roll: 1 },
      ],
      winnerSeat: 1,
    }),
  );
  expect(engine.winner?.id).toBe("p1");
  expect(engine.dice.rollDie()).toBe(2);
});

it("已保存的出牌仍在日志写入失败时下行并启动响应窗", async () => {
  let failLog = false;
  const { room, roomId, registry, engine } = await playingRoom({
    logSink() {
      if (failLog) throw new Error("日志追加失败");
    },
  });
  giveJinnang(engine, 1, ["识破诡计"]);
  const card = { type: "useJinnang", cardId: "兵粮寸断", handIndex: 1 } as const;
  await registry.submitFromSeat(roomId, 0, submission(room, 0, "起手", card));
  failLog = true;
  const errors = spyOn(console, "error").mockImplementation(() => {});
  try {
    const opened: number[] = [];
    const result = await registry.submitFromSeat(
      roomId,
      0,
      submission(room, 0, "确认目标", { ...card, targets: [1] }),
      () => {
        opened.push(engine.pendingReaction!.seq);
        expect(reactionTimingOf(room).remainingMs).toBeGreaterThan(0);
      },
    );
    expect(result.outcome).toBe("accepted");
    expect(opened).toEqual([engine.pendingReaction!.seq]);
    expect(errors).toHaveBeenCalledWith(expect.stringContaining(roomId), expect.any(Error));
  } finally {
    errors.mockRestore();
  }
});

it("权威时钟到期但回调未执行时拒绝首次应答，原回执不变并由看门狗代答", async () => {
  let now = 0;
  let next = 0;
  const callbacks = new Map<unknown, () => void>();
  const clock: RoomClock = {
    now: () => now,
    setTimeout(callback) {
      callbacks.set(++next, callback);
      return next;
    },
    clearTimeout: (handle) => {
      callbacks.delete(handle);
    },
  };
  const { registry, room, roomId, engine } = await playingRoom({ clock });
  giveJinnang(engine, 0, ["横征暴敛"]);
  giveJinnang(engine, 1, ["识破诡计"]);
  giveJinnang(engine, 2, ["识破诡计"]);
  await registry.applyCommand(roomId, { type: "useJinnang", cardId: "横征暴敛" });
  const acceptedBefore = submission(room, 1, "截止前不用", {
    type: "respondReaction",
    seat: 1,
    use: false,
  });
  const latePass = submission(room, 2, "到期不用", {
    type: "respondReaction",
    seat: 2,
    use: false,
  });
  const lateUse = submission(room, 2, "到期识破", {
    type: "respondReaction",
    seat: 2,
    use: true,
    cardId: "识破诡计",
    handIndex: 0,
  });
  now = 999;
  const accepted = await registry.submitFromSeat(roomId, 1, acceptedBefore);
  expect(accepted.outcome).toBe("accepted");

  now = 1000;
  expect(callbacks.size).toBe(1);
  expect(await registry.submitFromSeat(roomId, 1, acceptedBefore)).toEqual(accepted);
  for (const cmd of [latePass, lateUse]) {
    expect(await registry.submitFromSeat(roomId, 2, cmd)).toMatchObject({
      outcome: "rejected",
      reason: expect.stringContaining("本次应答已结束"),
    });
  }
  expect(engine.pendingReaction?.answers).toEqual([{ seat: 1, use: false }]);
  expect(engine.players[2].jinnangHand).toEqual(["识破诡计"]);
  const [watchdog] = callbacks.values();
  if (watchdog === undefined) throw new Error("缺少响应窗看门狗回调");
  watchdog();
  expect(engine.pendingReaction).toBeNull();
  expect(engine.gameEvents).toContainEqual(
    expect.objectContaining({ kind: "reactionAnswered", seat: 2, use: false }),
  );
});

it("取消重开的目标段拒收旧指令，重启保留非法目标与有效出牌的原回执", async () => {
  const { room, roomId, registry, persistence, engine } = await playingRoom();
  const card = { type: "useJinnang", cardId: "兵粮寸断", handIndex: 1 } as const;
  const act = (id: string, fields: { cancel?: boolean } = {}) =>
    registry.submitFromSeat(roomId, 0, submission(room, 0, id, { ...card, ...fields }));
  await act("选牌");
  const late = submission(room, 0, "旧目标段", { ...card, targets: [1] });
  await act("取消", { cancel: true });
  await act("重选");
  expect(await registry.submitFromSeat(roomId, 0, late)).toMatchObject({
    outcome: "rejected",
    reason: expect.stringContaining("决策点已结束"),
  });
  const illegal = submission(room, 0, "两次同一目标", { ...card, targets: [1, 1] });
  const rejected = await registry.submitFromSeat(roomId, 0, illegal);
  expect(rejected).toMatchObject({
    outcome: "rejected",
    reason: expect.stringContaining("命令与当前操作步骤不符"),
  });
  expect(engine.players[0].jinnangHand).toHaveLength(2);
  const complete = submission(room, 0, "最终出牌", { ...card, targets: [1] });
  expect(complete.decisionPoint).toBe(illegal.decisionPoint);
  const logOffset = projectSeatSummary(engine, 0).log.length;
  await expect(
    registry.submitFromSeat(roomId, 0, complete, () => {
      throw new Error("保存后连接中断");
    }),
  ).rejects.toThrow("保存后连接中断");
  const rebooted = registryFor(persistence);
  expect(rebooted.restoreAll(() => MAP)).toBe(1);
  expect(await rebooted.submitFromSeat(roomId, 0, illegal)).toEqual(rejected);
  expect(await rebooted.submitFromSeat(roomId, 0, complete)).toEqual({
    outcome: "accepted",
    logOffset,
  });
  expect(rebooted.get(roomId)!.engine!.players[0].jinnangHand).toEqual(["兵粮寸断"]);
});

it("代答保存失败保留原响应窗和截止，重试只结算一次", async () => {
  const { room, roomId, registry, persistence, engine } = await playingRoom();
  giveJinnang(engine, 0, ["横征暴敛"]);
  giveJinnang(engine, 1, ["识破诡计"]);
  await registry.applyCommand(roomId, { type: "useJinnang", cardId: "横征暴敛" });
  const timing = reactionTimingOf(room);
  const logLength = engine.log.length;
  const pass = { type: "respondReaction", seat: 1, use: false } as const;
  const save = spyOn(persistence, "save").mockImplementationOnce(() => {
    throw new Error("代答落盘失败");
  });
  try {
    await expect(registry.applyCommand(roomId, pass)).rejects.toThrow("代答落盘失败");
  } finally {
    save.mockRestore();
  }
  expect(engine.pendingReaction?.answers).toEqual([]);
  expect(reactionTimingOf(room)).toEqual(timing);
  expect(engine.log).toHaveLength(logLength);
  await registry.applyCommand(roomId, pass);
  expect(engine.pendingReaction).toBeNull();
  expect(engine.log.filter(({ detail }) => detail.startsWith("reactionRespond "))).toHaveLength(1);
});

it("受问席提交收回托管后取回原响应窗授权与剩余时间", async () => {
  let now = 0;
  const clock = { now: () => now, setTimeout: () => 1, clearTimeout: () => {} };
  const { room, roomId, registry, persistence, engine } = await playingRoom({ clock });
  giveJinnang(engine, 0, ["横征暴敛"]);
  for (const seat of [1, 2]) giveJinnang(engine, seat, ["识破诡计"]);
  await registry.applyCommand(roomId, { type: "useJinnang", cardId: "横征暴敛" });
  const original = submission(room, 1, "收回后不用", {
    type: "respondReaction",
    seat: 1,
    use: false,
  });
  const saved = persistence.load(roomId)!;
  // 模拟进程在托管保存后、授权交给驱动链前退出。
  persistence.save({ ...saved, autoPilot: [1], autopilotRevisions: [0, 1, 0] });
  const rebooted = registryFor(persistence, { clock });
  const connections = new SeatConnections(rebooted);
  expect(rebooted.restoreAll(() => MAP, connections.restore, connections.broadcast)).toBe(1);
  const messages: ServerMsg[][] = [[], [], []];
  let resolveLobby!: () => void;
  const lobby = new Promise<void>((resolve) => {
    resolveLobby = resolve;
  });
  try {
    for (const seat of [0, 1, 2]) {
      connections.connect(
        roomId,
        seat,
        room.seats[seat].token!,
        recordingSeat(seat, (frame) => {
          const message = JSON.parse(frame) as ServerMsg;
          messages[seat].push(message);
          if (seat === 1 && message.type === "lobby") resolveLobby();
        }),
      );
    }
    const summary = messages[1][0];
    expect(summary).toMatchObject({
      type: "snapshot",
      decisionPoint: null,
      autopilot: { on: true },
    });
    if (summary.type !== "snapshot" || summary.autopilot === undefined)
      throw new Error("受问席缺少托管授权");
    now = 250;
    const broadcast = connections.broadcast;
    expect(
      await rebooted.submitFromSeat(
        roomId,
        1,
        {
          roomId,
          seat: 1,
          submissionId: "响应窗中收回托管",
          decisionPoint: summary.autopilot.decisionPoint,
          cmd: { type: "setAutoPilot", on: false },
        },
        broadcast,
      ),
    ).toMatchObject({ outcome: "accepted" });
    await lobby;
    const update = messages[1].find((message) => message.type === "events");
    expect(update).toMatchObject({
      type: "events",
      events: [],
      decisionPoint: original.decisionPoint,
      reactionTiming: { seq: engine.pendingReaction!.seq, remainingMs: 750 },
      autopilot: { on: false },
    });
    for (const seat of [0, 2]) {
      const [metadata, log, ...extra] = messages[seat].slice(1);
      expect(metadata).toMatchObject({ type: "lobby" });
      expect(log).toMatchObject({
        type: "gameLog",
        lines: [expect.objectContaining({ brief: expect.stringContaining("收回操作") })],
      });
      expect(extra).toEqual([]);
    }
    if (update?.decisionPoint == null) throw new Error("未收到原响应窗授权");
    expect(
      await rebooted.submitFromSeat(roomId, 1, {
        ...original,
        decisionPoint: update.decisionPoint,
      }),
    ).toMatchObject({
      outcome: "accepted",
    });
    expect(rebooted.get(roomId)!.engine!.pendingReaction?.answers).toEqual([
      { seat: 1, use: false },
    ]);
  } finally {
    connections.dismissRoom(roomId, room.seats[0].token!);
  }
});

it("同一局出牌后重新取得的授权不能透露另一席是否持有识破", async () => {
  const { registry, persistence, roomId } = await playingRoom();
  const parallel = registryFor(persistence);
  expect(parallel.restoreAll(() => MAP)).toBe(1);
  async function resume(host: RoomRegistry, extra: boolean) {
    const room = host.get(roomId)!;
    const game = room.engine!;
    armPhase(game, { phase: "Playing", turnPhase: "AwaitingJinnang", activeIndex: 0 });
    giveJinnang(game, 0, ["横征暴敛", "兵粮寸断"]);
    giveJinnang(game, 1, ["识破诡计"]);
    giveJinnang(game, 2, [extra ? "识破诡计" : "火烧连营"]);
    const play = submission(room, 0, "出牌", {
      type: "useJinnang",
      cardId: "横征暴敛",
      handIndex: 0,
    });
    await host.submitFromSeat(roomId, 0, play);
    if (extra) await host.applyCommand(roomId, { type: "respondReaction", seat: 2, use: false });
    const pass = submission(room, 1, "不出", { type: "respondReaction", seat: 1, use: false });
    const receipt = await host.submitFromSeat(roomId, 1, pass);
    const point = seatDecisionPointOf(room, 0);
    expect(point).not.toBeNull();
    expect(point).not.toBe(play.decisionPoint);
    return { point, receipt };
  }
  expect(await resume(parallel, true)).toEqual(await resume(registry, false));
});

it("各受问席独立作答，另一张锦囊开窗后迟到的原应答保留手牌和新窗机会", async () => {
  const { room, roomId, registry, engine } = await playingRoom();
  giveJinnang(engine, 0, ["军情密探", "横征暴敛"]);
  giveJinnang(engine, 1, ["识破诡计"]);
  giveJinnang(engine, 2, ["识破诡计"]);
  const levy = { type: "useJinnang", cardId: "横征暴敛", handIndex: 1 } as const;
  expect(
    await registry.submitFromSeat(roomId, 0, submission(room, 0, "横征暴敛", levy)),
  ).toMatchObject({ outcome: "accepted" });
  const counter = submission(room, 1, "识破", {
    type: "respondReaction",
    seat: 1,
    use: true,
    cardId: "识破诡计",
    handIndex: 0,
  });
  const decline = submission(room, 2, "第一轮不用", {
    type: "respondReaction",
    seat: 2,
    use: false,
  });
  const late = submission(room, 2, "第一轮迟到", {
    type: "respondReaction",
    seat: 2,
    use: true,
    cardId: "识破诡计",
    handIndex: 0,
  });
  const malformed = submission(room, 2, "带牌面弃权", {
    type: "respondReaction",
    seat: 2,
    use: false,
    cardId: "识破诡计",
  });
  const logBefore = engine.log.length;
  expect(await registry.submitFromSeat(roomId, 2, malformed)).toMatchObject({
    outcome: "rejected",
    reason: expect.stringContaining("不用"),
  });
  expect(engine.log).toHaveLength(logBefore);
  expect((await registry.submitFromSeat(roomId, 1, counter)).outcome).toBe("accepted");
  expect(seatDecisionPointOf(room, 1)).toBeNull();
  expect(seatDecisionPointOf(room, 2)).toBe(decline.decisionPoint);
  expect((await registry.submitFromSeat(roomId, 2, decline)).outcome).toBe("accepted");
  expect(engine.pendingReaction).toBeNull();
  const peek = { type: "useJinnang", cardId: "军情密探", handIndex: 0 } as const;
  for (const [step, targets] of [undefined, [2]].entries()) {
    const play = submission(room, 0, `军情密探步骤${step}`, { ...peek, targets });
    expect((await registry.submitFromSeat(roomId, 0, play)).outcome).toBe("accepted");
  }
  const next = submission(room, 2, "新窗不用", { type: "respondReaction", seat: 2, use: false });
  expect(next.decisionPoint).not.toBe(late.decisionPoint);
  expect(await registry.submitFromSeat(roomId, 2, late)).toMatchObject({
    outcome: "rejected",
    reason: expect.stringContaining("本次应答已结束"),
  });
  expect(engine.players[2].jinnangHand).toEqual(["识破诡计"]);
  expect(seatDecisionPointOf(room, 2)).toBe(next.decisionPoint);
  expect((await registry.submitFromSeat(roomId, 2, next)).outcome).toBe("accepted");
});
