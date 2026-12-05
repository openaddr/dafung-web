import { expect, it } from "bun:test";
import { armHeldSkill, giveJinnang } from "@dafung/core/engine/planter";
import { skillById } from "@dafung/core/engine/skills";
import {
  submissionMsg,
  type ServerMsg,
  type SubmissionResultMsg,
} from "@dafung/core/protocol/wire";
import { HeadlessPlayer } from "../../scripts/headless-player";
import { openHeadlessTestRoom } from "./headless-player-room";

const isReceipt = (message: ServerMsg): message is SubmissionResultMsg =>
  message.type === "submissionResult";

async function acceptedAt(
  player: HeadlessPlayer,
  room: Awaited<ReturnType<typeof openHeadlessTestRoom>>,
  phase: "AwaitingJinnang" | "AwaitingSkillSwap" | "Roll",
) {
  expect(await player.readUntil(isReceipt, "随机应变回执")).toMatchObject({ outcome: "accepted" });
  await room.advance(1);
  if (player.view.snapshot.turnPhase !== phase) {
    await player.readUntil(
      (frame) => frame.type === "events" && frame.progress.turnPhase === phase,
      phase,
    );
  }
}

it.each([
  { exhausted: false, reason: "尚未持有技能" },
  { exhausted: true, reason: "本局没有尚未获得的技能" },
])("随机应变因「$reason」不可用，强行提交也保留原来牌位", async ({ exhausted, reason }) => {
  const hand = ["随机应变", "横征暴敛", "随机应变"];
  const room = await openHeadlessTestRoom([], (engine) => {
    giveJinnang(engine, 0, hand);
    if (!exhausted) return;
    const [first, ...rest] = engine.skillPoolIds;
    engine.gainSkill(0, first);
    for (const next of rest) engine.replaceSkill(0, engine.players[0].heldSkills[0].skillId, next);
  });
  const mover = new HeadlessPlayer(room.id, 0);
  try {
    const socket = await room.socket(0);
    await mover.connect(socket);
    const option = mover.view.jinnang!.options.find(({ handIndex }) => handIndex === 2)!;
    expect(option.available).toBe(false);
    expect(option.reason).toBe(reason);
    socket.sendRaw(
      submissionMsg({
        roomId: room.id,
        seat: 0,
        submissionId: "不可用出牌",
        decisionPoint: mover.view.decisionPoint!,
        cmd: { type: "useJinnang", cardId: "随机应变", handIndex: 2 },
      }),
    );
    expect(await mover.readUntil(isReceipt, "不可用出牌回执")).toMatchObject({
      outcome: "rejected",
      reasonCode: "invalidCandidate",
    });
    expect(mover.view.snapshot.players[0].jinnangHand).toEqual(hand);
    expect(mover.view.snapshot.jinnangDiscard).toEqual([]);
    expect(mover.act({ type: "pass" })).toEqual({ status: "submitted" });
    await acceptedAt(mover, room, "Roll");
    expect(mover.view.snapshot.skillSwapUnavailable).toBe(reason);
    const peer = new HeadlessPlayer(room.id, 1);
    try {
      await peer.connect(await room.socket(1));
      expect(peer.view.snapshot.skillSwapUnavailable).toBeUndefined();
    } finally {
      peer.close();
    }
  } finally {
    mover.close();
    await room.close();
  }
});

it("确认实牌即入弃堆，三项候选只随本席下行，新旧技能一次交换后继续出牌", async () => {
  const room = await openHeadlessTestRoom([], (engine) => {
    giveJinnang(engine, 0, ["随机应变", "横征暴敛", "随机应变"]);
    armHeldSkill(engine, 0, "jixing");
  });
  const mover = new HeadlessPlayer(room.id, 0);
  const peer = new HeadlessPlayer(room.id, 1);
  try {
    const actorWire = await room.socket(0);
    const peerWire = await room.socket(1);
    await mover.connect(actorWire);
    await peer.connect(peerWire);
    const originalTurn = mover.view.snapshot.turnNumber;
    expect(mover.act({ type: "selectCard", handIndex: 2 })).toEqual({ status: "draft" });
    expect(mover.act({ type: "confirm" })).toEqual({ status: "submitted" });
    await acceptedAt(mover, room, "AwaitingSkillSwap");
    await peer.readUntil(
      (frame) => frame.type === "events" && frame.progress.turnPhase === "AwaitingSkillSwap",
      "另一席得知正在换技",
    );
    const swap = mover.view.skillSwap!;
    expect(swap.candidates).toHaveLength(3);
    expect(new Set(swap.candidates.map(({ id }) => id)).size).toBe(3);
    expect(mover.view.snapshot.players[0].jinnangHand).toEqual(["随机应变", "横征暴敛"]);
    expect(mover.view.snapshot.jinnangDiscard).toEqual(["随机应变"]);
    expect(peer.view.skillSwap).toBeNull();
    const publicFrames = JSON.stringify(peerWire.frames);
    for (const { id, name, desc } of swap.candidates) {
      expect(id).not.toBe("jixing");
      expect(publicFrames).not.toContain(id);
      expect(name).toBe(skillById(id).name);
      expect(desc).toBe(skillById(id).desc);
    }
    const next = swap.candidates[1].id;
    const cmd = {
      type: "resolveSkillSwap",
      action: "replace",
      oldSkillId: "jixing",
      newSkillId: next,
    } as const;
    const point = mover.view.decisionPoint!;
    const request = {
      roomId: room.id,
      seat: 0,
      submissionId: "非法换技",
      decisionPoint: point,
      cmd,
    };
    peerWire.sendRaw(submissionMsg({ ...request, seat: 1 }));
    expect(await peer.readUntil(isReceipt, "越权换技")).toMatchObject({
      outcome: "rejected",
      reasonCode: "wrongSeat",
    });
    actorWire.sendRaw(submissionMsg({ ...request, cmd: { ...cmd, newSkillId: "jixing" } }));
    expect(await mover.readUntil(isReceipt, "候选以外的技能")).toMatchObject({
      outcome: "rejected",
      reasonCode: "invalidCandidate",
    });
    actorWire.sendRaw(
      submissionMsg({ ...request, submissionId: "非法旧技", cmd: { ...cmd, oldSkillId: next } }),
    );
    expect(await mover.readUntil(isReceipt, "未持有的旧技")).toMatchObject({
      outcome: "rejected",
      reasonCode: "invalidCandidate",
    });
    expect(mover.view.decisionPoint).toBe(point);
    expect(mover.act({ type: "selectSkillSwapCandidate", skillId: next })).toEqual({
      status: "draft",
    });
    expect(mover.view.skillSwap!.canConfirm).toBe(false);
    expect(mover.act({ type: "selectSkillToReplace", skillId: "jixing" })).toEqual({
      status: "draft",
    });
    expect(mover.act({ type: "confirm" })).toEqual({ status: "submitted" });
    await acceptedAt(mover, room, "AwaitingJinnang");
    await peer.readUntil(
      (frame) =>
        frame.type === "events" && frame.events.some((event) => event.kind === "skillGained"),
      "公开换技",
    );
    for (const player of [mover, peer]) {
      expect(player.view.snapshot).toMatchObject({
        turnNumber: originalTurn,
        activeIndex: 0,
        turnPhase: "AwaitingJinnang",
        jinnangDiscard: ["随机应变"],
      });
      expect(player.view.snapshot.players[0].heldSkills).toEqual([
        { skillId: next, lastFiredRound: null, marks: 0 },
      ]);
    }
    for (const { id } of swap.candidates.filter(({ id }) => id !== next))
      expect(JSON.stringify(peerWire.frames)).not.toContain(id);
  } finally {
    mover.close();
    peer.close();
    await room.close();
  }
});

it("五技只余一个候选也能不换，第二张牌仍可换入仅看过的技能", async () => {
  const room = await openHeadlessTestRoom([], (engine) => {
    giveJinnang(engine, 0, ["随机应变", "随机应变", "横征暴敛"]);
    const pool = engine.skillPoolIds.filter((id) => id !== "qingnang" && id !== "fangzhu");
    armHeldSkill(engine, 0, "fangzhu", { lastFiredRound: 1, marks: 2 });
    for (const id of pool.slice(0, 4)) engine.gainSkill(0, id);
    for (const id of pool.slice(4))
      engine.replaceSkill(0, engine.players[0].heldSkills[4].skillId, id);
  });
  const mover = new HeadlessPlayer(room.id, 0);
  try {
    await mover.connect(await room.socket(0));
    const before = mover.view.snapshot.players[0].heldSkills;
    for (const action of ["keep", "replace"]) {
      expect(mover.act({ type: "selectCard", handIndex: 0 })).toEqual({ status: "draft" });
      expect(mover.act({ type: "confirm" })).toEqual({ status: "submitted" });
      await acceptedAt(mover, room, "AwaitingSkillSwap");
      const swap = mover.view.skillSwap!;
      expect(swap.candidates).toMatchObject([{ id: "qingnang", category: "主动技" }]);
      expect(swap.held.find(({ id }) => id === "fangzhu")).toMatchObject({
        category: "被动技",
        when: "StaminaLoss",
      });
      if (action === "keep") {
        expect(mover.act({ type: "keepSkills" })).toEqual({ status: "submitted" });
      } else {
        mover.act({ type: "selectSkillSwapCandidate", skillId: "qingnang" });
        mover.act({ type: "selectSkillToReplace", skillId: before[1].skillId });
        expect(mover.act({ type: "confirm" })).toEqual({ status: "submitted" });
      }
      await acceptedAt(mover, room, "AwaitingJinnang");
      expect(mover.view.snapshot.turnPhase).toBe("AwaitingJinnang");
      const held = mover.view.snapshot.players[0].heldSkills;
      if (action === "keep") expect(held).toEqual(before);
      else
        expect(held).toEqual([
          before[0],
          { skillId: "qingnang", lastFiredRound: null, marks: 0 },
          ...before.slice(2),
        ]);
    }
    expect(mover.view.snapshot.jinnangDiscard).toEqual(["随机应变", "随机应变"]);
    expect(mover.view.snapshot.players[0].jinnangHand).toEqual(["横征暴敛"]);
  } finally {
    mover.close();
    await room.close();
  }
});
