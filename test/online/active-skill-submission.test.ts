import { expect, it } from "bun:test";
import type { GameCommand } from "@dafung/core/engine/authority";
import { skillOptionId } from "@dafung/core/engine/choices";
import { grantProperty, placePlayer, setCash } from "@dafung/core/engine/planter";
import { submissionMsg, type ServerMsg } from "@dafung/core/protocol/wire";
import { HeadlessPlayer } from "../../scripts/headless-player";
import { unownedRoute } from "../city-route";
import { openHeadlessTestRoom } from "./headless-player-room";

type TestRoom = Awaited<ReturnType<typeof openHeadlessTestRoom>>;
type ActiveSkillCommand = Extract<GameCommand, { type: "useSkill" }>;

const fire = { type: "useSkill", skillId: "huogong" } as const;
const fireOption = skillOptionId(fire.skillId);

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

it("火攻由技能属主选择、取消和确认，拒绝越席及无效目标，恢复重发只结算一次", async () => {
  const room = await openHeadlessTestRoom([], (engine) => {
    engine.gainSkill(0, fire.skillId);
    engine.gainSkill(1, fire.skillId);
    setCash(engine, 0, 1000);
    const [target, alternative] = unownedRoute(engine, 2);
    grantProperty(engine, 1, target.propertyId, 2);
    grantProperty(engine, 2, alternative.propertyId, 2);
    placePlayer(engine, 0, target.index);
    return { target, alternative };
  });
  const { target, alternative } = room.scenario!;
  const actor = new HeadlessPlayer(room.id, 0);
  const peer = new HeadlessPlayer(room.id, 1);
  try {
    const [actorSocket, peerSocket] = await Promise.all([
      connect(room, actor),
      connect(room, peer),
    ]);
    const handPoint = actor.view.decisionPoint!;
    expect(actor.view.jinnang?.options.find(({ id }) => id === fireOption)).toMatchObject({
      skillId: "huogong",
      available: true,
    });
    expect(peer.view.decisionPoint).toBeNull();
    expect(actor.act({ type: "selectSkill", optionId: fireOption })).toEqual({ status: "draft" });
    expect(actor.view.jinnang).toMatchObject({
      selectedOption: { id: fireOption },
      confirmAction: "selectTargets",
    });
    expect(actor.view.decisionPoint).toBe(handPoint);

    expect(actor.act({ type: "confirm" })).toEqual({ status: "submitted" });
    expect(await actor.readUntil(isReply, "开始选择火攻目标回执")).toMatchObject({
      type: "submissionResult",
      outcome: "accepted",
    });
    await room.advance(1);
    const firstTargetPoint = await nextHandStep(actor, handPoint);
    expect(actor.view.jinnang).toMatchObject({
      pendingSkill: { skillId: "huogong" },
      targets: {
        domain: "city",
      },
      canConfirm: false,
    });

    expect(
      actor.view.jinnang?.targets?.candidates
        .filter(({ available }) => available)
        .map(({ id }) => id),
    ).toEqual(expect.arrayContaining([target.index, alternative.index]));
    expect(actor.act({ type: "toggleTarget", id: target.index })).toEqual({ status: "draft" });
    expect(actor.act({ type: "cancel" })).toEqual({ status: "submitted" });
    expect(await actor.readUntil(isReply, "作罢火攻回执")).toMatchObject({
      type: "submissionResult",
      outcome: "accepted",
    });
    await room.advance(1);
    const restoredHandPoint = await nextHandStep(actor, firstTargetPoint);
    expect(actor.view.jinnang).toMatchObject({ stage: "hand", pendingSkill: null, targets: null });
    expect(actor.view.jinnang?.options.find(({ id }) => id === fireOption)?.available).toBe(true);
    expect(actor.view.snapshot.players[0].cash).toBe(1000);
    expect(
      actor.view.snapshot.players[1].properties.find(
        ({ propertyId }) => propertyId === target.propertyId,
      )?.defense,
    ).toBe(30);

    expect(actor.act({ type: "selectSkill", optionId: fireOption })).toEqual({ status: "draft" });
    expect(actor.act({ type: "confirm" })).toEqual({ status: "submitted" });
    expect(await actor.readUntil(isReply, "重开火攻目标回执")).toMatchObject({
      outcome: "accepted",
    });
    await room.advance(1);
    const targetPoint = await nextHandStep(actor, restoredHandPoint);
    expect(targetPoint).not.toBe(firstTargetPoint);
    expect(actor.act({ type: "toggleTarget", id: alternative.index })).toEqual({ status: "draft" });
    actorSocket.close();
    await actorSocket.waitClosed(1000);
    const resumedSocket = await connect(room, actor);
    expect(actor.view.decisionPoint).toBe(targetPoint);
    expect(actor.view.jinnang).toMatchObject({
      pendingSkill: { skillId: "huogong" },
      targets: { selected: [alternative.index] },
      canConfirm: true,
    });

    const confirm = { ...fire, targets: [target.index] };
    peerSocket.sendRaw(skillSubmission(room, 1, targetPoint, "越席火攻", confirm));
    expect(await peer.readUntil(isReply, "越席火攻拒绝")).toMatchObject({
      type: "submissionResult",
      outcome: "rejected",
      reasonCode: "wrongSeat",
    });
    resumedSocket.sendRaw(skillSubmission(room, 0, firstTargetPoint, "迟到火攻", confirm));
    expect(await actor.readUntil(isReply, "迟到火攻拒绝")).toMatchObject({
      type: "submissionResult",
      outcome: "rejected",
      reasonCode: "staleDecisionPoint",
    });
    resumedSocket.sendRaw(
      skillSubmission(room, 0, targetPoint, "无效火攻", { ...fire, targets: [99] }),
    );
    expect(await actor.readUntil(isReply, "无效火攻目标拒绝")).toMatchObject({
      type: "submissionResult",
      outcome: "rejected",
      reasonCode: "invalidCandidate",
    });
    resumedSocket.sendRaw(JSON.stringify({ type: "cmd", cmd: confirm, requestId: 33 }));
    expect(await actor.readUntil(isReply, "旧主动技入口拒绝")).toEqual({
      type: "error",
      error: "expected {type:'submit',submission:...}",
    });
    expect(actor.view.decisionPoint).toBe(targetPoint);

    expect(actor.act({ type: "toggleTarget", id: target.index })).toEqual({ status: "draft" });
    expect(actor.act({ type: "confirm" })).toEqual({ status: "submitted" });
    const accepted = await actor.readUntil(isReply, "发动火攻回执");
    if (accepted.type !== "submissionResult") throw new Error("缺少座位提交回执");
    expect(accepted.outcome).toBe("accepted");
    await room.advance(1);
    for (const player of [actor, peer]) {
      const result = await player.readUntil(
        (message) =>
          message.type === "events" && message.events.some(({ kind }) => kind === "skillActivated"),
        "火攻结算事件",
      );
      expect(result).toMatchObject({
        events: expect.arrayContaining([
          expect.objectContaining({
            kind: "skillActivated",
            skillId: "huogong",
            targetTileIndex: target.index,
          }),
        ]),
      });
      const [caster, other] = player.view.snapshot.players;
      expect(caster.heldSkills).toEqual([
        { skillId: fire.skillId, lastFiredRound: player.view.snapshot.round },
      ]);
      expect(other.heldSkills).toEqual([{ skillId: fire.skillId, lastFiredRound: null }]);
      expect(caster.cash).toBe(1050);
      expect(
        player.view.snapshot.players[1].properties.find(
          ({ propertyId }) => propertyId === target.propertyId,
        )?.defense,
      ).toBe(20);
    }
    const cooling = { available: false, reason: "冷却中(还差 5 轮)", skillCooldownLeft: 5 };
    expect(actor.view.jinnang?.options.find(({ id }) => id === fireOption)).toMatchObject(cooling);
    expect(actor.act({ type: "selectSkill", optionId: fireOption })).toEqual({
      status: "unavailable",
      reason: cooling.reason,
    });
    expect(actor.view.jinnang?.canPass).toBe(true);
    await peer.readUntil(
      (message) =>
        message.type === "snapshot" &&
        message.players[1].properties.some(
          ({ propertyId, defense }) => propertyId === target.propertyId && defense === 20,
        ),
      "火攻后的公开战报摘要",
    );
    for (const frame of peerSocket.frames) {
      if (frame.type === "snapshot") expect(frame.pendingSkill).toBeNull();
      if (frame.type === "snapshot" || frame.type === "events")
        expect(frame.decisionOptions).toBeUndefined();
    }
    expect(peer.view.snapshot.log).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ detail: expect.stringContaining("skillFireCity owner=p0") }),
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
    expect(await actor.readUntil(isReply, "恢复后重复发动火攻回执")).toEqual(accepted);
    expect(actor.view.snapshot.players[0].cash).toBe(1050);
    expect(
      actor.view.snapshot.players[1].properties.find(
        ({ propertyId }) => propertyId === target.propertyId,
      )?.defense,
    ).toBe(20);
    expect(actor.view.jinnang?.options.find(({ id }) => id === fireOption)).toMatchObject(cooling);
  } finally {
    actor.close();
    peer.close();
    await room.close();
  }
});
