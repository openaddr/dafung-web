import { expect, it } from "bun:test";
import type { GameCommand } from "@dafung/core/engine/authority";
import { skillOptionId } from "@dafung/core/engine/choices";
import { setCash, setStamina } from "@dafung/core/engine/planter";
import { submissionMsg, type ServerMsg } from "@dafung/core/protocol/wire";
import { HeadlessPlayer } from "../../scripts/headless-player";
import { openHeadlessTestRoom } from "./headless-player-room";

type TestRoom = Awaited<ReturnType<typeof openHeadlessTestRoom>>;
type ActiveSkillCommand = Extract<GameCommand, { type: "useSkill" }>;

const relief = { type: "useSkill", skillId: "qingnang" } as const;
const reliefOption = skillOptionId(relief.skillId);

async function connect(room: TestRoom, player: HeadlessPlayer) {
  const socket = await room.socket(player.seat);
  await player.connect(socket);
  return socket;
}

function skillSubmission(
  room: TestRoom,
  seat: number,
  decisionPoint: string,
  submissionId: string,
  cmd: ActiveSkillCommand,
  requestId?: number,
): string {
  return submissionMsg({ roomId: room.id, seat, decisionPoint, submissionId, cmd }, requestId);
}

function isReply(message: ServerMsg) {
  return message.type === "submissionResult" || message.type === "error";
}

async function nextHandStep(player: HeadlessPlayer, previousPoint: string) {
  await player.readUntil(
    (message) =>
      (message.type === "events" || message.type === "snapshot") &&
      message.decisionPoint !== previousPoint &&
      message.decisionOptions?.kind === "playJinnang",
    "新的出牌决策点",
  );
  return player.view.decisionPoint!;
}

it("青囊由技能属主选择、取消和确认，拒绝越席及无效目标，恢复重发只付费一次", async () => {
  const room = await openHeadlessTestRoom([], (engine) => {
    engine.gainSkill(0, relief.skillId);
    engine.gainSkill(1, relief.skillId);
    setCash(engine, 0, 1000);
    setStamina(engine, 1, 50);
  });
  const actor = new HeadlessPlayer(room.id, 0);
  const peer = new HeadlessPlayer(room.id, 1);
  try {
    const [actorSocket, peerSocket] = await Promise.all([
      connect(room, actor),
      connect(room, peer),
    ]);
    const handPoint = actor.view.decisionPoint!;
    expect(actor.view.jinnang?.options.find(({ id }) => id === reliefOption)).toMatchObject({
      skillId: "qingnang",
      available: true,
    });
    expect(peer.view.decisionPoint).toBeNull();
    expect(actor.act({ type: "selectSkill", optionId: reliefOption })).toEqual({ status: "draft" });
    expect(actor.view.jinnang).toMatchObject({
      selectedOption: { id: reliefOption },
      confirmAction: "selectTargets",
    });
    expect(actor.view.decisionPoint).toBe(handPoint);

    expect(actor.act({ type: "confirm" })).toEqual({ status: "submitted" });
    expect(await actor.readUntil(isReply, "开始选择青囊目标回执")).toMatchObject({
      type: "submissionResult",
      outcome: "accepted",
    });
    await room.advance(1);
    const firstTargetPoint = await nextHandStep(actor, handPoint);
    expect(actor.view.jinnang).toMatchObject({
      pendingSkill: { skillId: "qingnang" },
      targets: {
        domain: "seat",
        candidates: [
          { id: 0, label: "蜀", available: true },
          { id: 1, label: "吴", available: true },
          { id: 2, label: "魏", available: true },
        ],
      },
      canConfirm: false,
    });

    expect(actor.act({ type: "toggleTarget", id: 1 })).toEqual({ status: "draft" });
    expect(actor.act({ type: "cancel" })).toEqual({ status: "submitted" });
    expect(await actor.readUntil(isReply, "作罢青囊回执")).toMatchObject({
      type: "submissionResult",
      outcome: "accepted",
    });
    await room.advance(1);
    const restoredHandPoint = await nextHandStep(actor, firstTargetPoint);
    expect(actor.view.jinnang).toMatchObject({ stage: "hand", pendingSkill: null, targets: null });
    expect(actor.view.jinnang?.options.find(({ id }) => id === reliefOption)?.available).toBe(true);
    expect(actor.view.snapshot.players[0].cash).toBe(1000);
    expect(actor.view.snapshot.players[1].stamina).toBe(50);

    expect(actor.act({ type: "selectSkill", optionId: reliefOption })).toEqual({ status: "draft" });
    expect(actor.act({ type: "confirm" })).toEqual({ status: "submitted" });
    expect(await actor.readUntil(isReply, "重开青囊目标回执")).toMatchObject({
      outcome: "accepted",
    });
    await room.advance(1);
    const targetPoint = await nextHandStep(actor, restoredHandPoint);
    expect(targetPoint).not.toBe(firstTargetPoint);
    expect(actor.act({ type: "toggleTarget", id: 2 })).toEqual({ status: "draft" });
    actorSocket.close();
    await actorSocket.waitClosed(1000);
    const resumedSocket = await connect(room, actor);
    expect(actor.view.decisionPoint).toBe(targetPoint);
    expect(actor.view.jinnang).toMatchObject({
      pendingSkill: { skillId: "qingnang" },
      targets: { selected: [2] },
      canConfirm: true,
    });

    const confirm = { ...relief, targets: [1] };
    peerSocket.sendRaw(skillSubmission(room, 1, targetPoint, "越席青囊", confirm));
    expect(await peer.readUntil(isReply, "越席青囊拒绝")).toMatchObject({
      type: "submissionResult",
      outcome: "rejected",
      reasonCode: "wrongSeat",
    });
    resumedSocket.sendRaw(skillSubmission(room, 0, firstTargetPoint, "迟到青囊", confirm));
    expect(await actor.readUntil(isReply, "迟到青囊拒绝")).toMatchObject({
      type: "submissionResult",
      outcome: "rejected",
      reasonCode: "staleDecisionPoint",
    });
    resumedSocket.sendRaw(
      skillSubmission(room, 0, targetPoint, "无效青囊", { ...relief, targets: [99] }),
    );
    expect(await actor.readUntil(isReply, "无效青囊目标拒绝")).toMatchObject({
      type: "submissionResult",
      outcome: "rejected",
      reasonCode: "invalidCandidate",
    });
    resumedSocket.sendRaw(
      '{"type":"cmd","cmd":{"type":"useSkill","skillId":"qingnang","targets":[1]},"requestId":33}',
    );
    expect(await actor.readUntil(isReply, "旧主动技入口拒绝")).toEqual({
      type: "error",
      error: "expected {type:'submit',submission:...}",
    });
    expect(actor.view.decisionPoint).toBe(targetPoint);

    expect(actor.act({ type: "toggleTarget", id: 1 })).toEqual({ status: "draft" });
    expect(actor.act({ type: "confirm" })).toEqual({ status: "submitted" });
    const accepted = await actor.readUntil(isReply, "发动青囊回执");
    if (accepted.type !== "submissionResult") throw new Error("缺少座位提交回执");
    expect(accepted.outcome).toBe("accepted");
    await room.advance(1);
    for (const player of [actor, peer]) {
      const result = await player.readUntil(
        (message) =>
          message.type === "events" && message.events.some(({ kind }) => kind === "skillActivated"),
        "青囊结算事件",
      );
      expect(result).toMatchObject({
        events: expect.arrayContaining([
          expect.objectContaining({
            kind: "skillActivated",
            skillId: "qingnang",
            targetSeat: 1,
          }),
        ]),
      });
      const [caster, other] = player.view.snapshot.players;
      expect(caster.heldSkills).toEqual([
        { skillId: relief.skillId, lastFiredRound: player.view.snapshot.round, marks: 0 },
      ]);
      expect(other.heldSkills).toEqual([
        { skillId: relief.skillId, lastFiredRound: null, marks: 0 },
      ]);
      expect(caster.cash).toBe(900);
      expect(player.view.snapshot.players[1].stamina).toBe(80);
    }
    const cooling = { available: false, reason: "冷却中(还差 3 轮)", skillCooldownLeft: 3 };
    expect(actor.view.jinnang?.options.find(({ id }) => id === reliefOption)).toMatchObject(
      cooling,
    );
    expect(actor.act({ type: "selectSkill", optionId: reliefOption })).toEqual({
      status: "unavailable",
      reason: cooling.reason,
    });
    expect(actor.view.jinnang?.canPass).toBe(true);
    await peer.readUntil(
      (message) => message.type === "snapshot" && message.players[1].stamina === 80,
      "青囊后的公开战报摘要",
    );
    for (const frame of peerSocket.frames) {
      if (frame.type === "snapshot") expect(frame.pendingSkill).toBeNull();
      if (frame.type === "snapshot" || frame.type === "events")
        expect(frame.decisionOptions).toBeUndefined();
    }
    expect(peer.view.snapshot.log).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ detail: expect.stringContaining("skillRelief owner=p0") }),
      ]),
    );
    expect(
      peer.view.snapshot.log.some(
        ({ detail }) => detail.includes("skillCancel") || detail.includes('"type":"useSkill"'),
      ),
    ).toBe(false);

    room.restart();
    await resumedSocket.waitClosed(1000);
    const reconnected = await connect(room, actor);
    reconnected.sendRaw(
      skillSubmission(room, 0, targetPoint, accepted.submissionId, confirm, accepted.requestId),
    );
    expect(await actor.readUntil(isReply, "恢复后重复发动青囊回执")).toEqual(accepted);
    expect(actor.view.snapshot.players[0].cash).toBe(900);
    expect(actor.view.snapshot.players[1].stamina).toBe(80);
    expect(actor.view.jinnang?.options.find(({ id }) => id === reliefOption)).toMatchObject(
      cooling,
    );
  } finally {
    actor.close();
    peer.close();
    await room.close();
  }
});
