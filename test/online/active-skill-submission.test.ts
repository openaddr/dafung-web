import { expect, it } from "bun:test";
import type { ActiveSkillCommand } from "@dafung/core/engine/active-skill-command";
import { skillOptionId } from "@dafung/core/engine/choices";
import {
  armFirstTrend,
  armPhase,
  giveJinnang,
  grantProperty,
  placePlayer,
  setCash,
  setJinnangPiles,
} from "@dafung/core/engine/planter";
import { rankTrendContest } from "@dafung/core/engine/trend-contest";
import { submissionMsg, type ServerMsg } from "@dafung/core/protocol/wire";
import { HeadlessPlayer } from "../../scripts/headless-player";
import { projectMcpSeatDecision, projectMcpSeatView } from "../../scripts/mcp/seat-decision";
import { unownedRoute } from "../city-route";
import { eventFrame, isReceipt, openHeadlessTestRoom, type TestRoom } from "./headless-player-room";

const fire = { type: "useSkill", skillId: "huogong" } as const;
const fireOption = skillOptionId(fire.skillId);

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

it("制衡在本人牌架逐张草选同名牌，短断可改选，取消退回原手牌", async () => {
  const hand = ["冲车", "急行令", "冲车", "识破诡计"];
  const room = await openHeadlessTestRoom([], (engine) => {
    engine.gainSkill(0, "zhiheng");
    giveJinnang(engine, 0, hand);
    setJinnangPiles(engine, [], []);
  });
  const actor = new HeadlessPlayer(room.id, 0);
  try {
    const wire = await room.connect(actor);
    const start = actor.view.decisionPoint!;
    actor.act({ type: "selectSkill", optionId: skillOptionId("zhiheng") });
    expect(actor.act({ type: "confirm" })).toEqual({ status: "submitted" });
    expect(await actor.readUntil(isReply, "制衡选牌")).toMatchObject({ outcome: "accepted" });
    await room.advance(1);
    const point = await nextHandStep(actor, start);
    expect(actor.act({ type: "confirm" }).status).toBe("unavailable");
    expect(actor.act({ type: "selectCard", handIndex: 2 }).status).toBe("draft");
    expect(actor.act({ type: "selectCard", handIndex: 0 }).status).toBe("draft");
    wire.close();
    await wire.waitClosed(1000);
    await room.connect(actor);
    expect(actor.view.decisionPoint).toBe(point);
    expect(actor.view.jinnang?.exchangeCards).toHaveLength(2);
    actor.act({ type: "selectCard", handIndex: 0 });
    expect(projectMcpSeatDecision({ view: projectMcpSeatView(actor.view) })).toMatchObject({
      decision: {
        stage: "exchange",
        skillId: "zhiheng",
        selected: [{ handIndex: 2, cardId: "冲车" }],
        canConfirm: true,
      },
    });
    expect(actor.act({ type: "cancel" })).toEqual({ status: "submitted" });
    expect(await actor.readUntil(isReply, "取消制衡")).toMatchObject({ outcome: "accepted" });
    await room.advance(1);
    await nextHandStep(actor, point);
    expect(actor.view.snapshot.players[0]).toMatchObject({
      jinnangHand: hand,
      heldSkills: [{ skillId: "zhiheng", lastFiredRound: null }],
    });
    expect(actor.view.snapshot.jinnangDiscard).toEqual([]);
  } finally {
    actor.close();
    await room.close();
  }
});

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

it("制衡整组校验，洗回后重连重发只换一次，奇谋百出直到打出新牌才加分", async () => {
  const skill = { type: "useSkill", skillId: "zhiheng" } as const;
  const extra = "挟天子以令诸侯";
  const room = await openHeadlessTestRoom([], (game) => {
    armPhase(game, { activeIndex: 0, round: 7, turnNumber: 21, turnPhase: "AwaitingDecision" });
    armFirstTrend(game, "奇谋百出");
    expect(game.submitCommand({ type: "endDecision" })).toBeUndefined();
    armPhase(game, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
    giveJinnang(game, 0, [extra]);
    expect(game.submitCommand({ type: "useJinnang", cardId: extra })).toBeUndefined();
    armPhase(game, { turnPhase: "AwaitingDecision" });
    expect(game.submitCommand({ type: "endDecision" })).toBeUndefined();
    expect([game.round, game.activeIndex]).toEqual([8, 0]);
    game.gainSkill(0, skill.skillId);
    giveJinnang(game, 0, ["冲车", "急行令", "冲车", "识破诡计"]);
    giveJinnang(game, 1, ["识破诡计"]);
    giveJinnang(game, 2, ["冲车"]);
    setJinnangPiles(game, ["过河拆桥", "布防"], []);
  });
  const players = [0, 1, 2].map((seat) => new HeadlessPlayer(room.id, seat));
  const [actor, peer] = players;
  try {
    const [wire, peerWire] = await Promise.all(players.map(room.connect));
    const handPoint = actor.view.decisionPoint!;
    actor.act({ type: "selectSkill", optionId: skillOptionId(skill.skillId) });
    actor.act({ type: "confirm" });
    expect(await actor.readUntil(isReceipt, "开始制衡")).toMatchObject({ outcome: "accepted" });
    await room.advance(1);
    const point = await nextHandStep(actor, handPoint);
    const ram = { handIndex: 2, cardId: "冲车" };
    const invalid = [
      [],
      [ram, ram],
      [ram, { handIndex: 4, cardId: "冲车" }],
      [ram, { handIndex: 1, cardId: "投石" }],
    ];
    for (const [i, cards] of invalid.entries()) {
      wire.sendRaw(skillSubmission(room, 0, point, `无效制衡${i}`, { ...skill, cards }));
      expect(await actor.readUntil(isReceipt, "无效牌组")).toMatchObject({
        outcome: "rejected",
        reasonCode: "invalidCandidate",
      });
    }
    peerWire.sendRaw(skillSubmission(room, 1, point, "越席制衡", { ...skill, cards: [ram] }));
    expect(await peer.readUntil(isReceipt, "越席制衡")).toMatchObject({
      outcome: "rejected",
      reasonCode: "wrongSeat",
    });
    const cards = [ram, { handIndex: 3, cardId: "识破诡计" }, { handIndex: 0, cardId: "冲车" }];
    for (const { handIndex } of cards)
      expect(actor.act({ type: "selectCard", handIndex }).status).toBe("draft");
    expect(actor.act({ type: "confirm" }).status).toBe("submitted");
    const receipt = await actor.readUntil(isReceipt, "制衡回执");
    expect(receipt.outcome).toBe("accepted");
    await room.advance(1);
    const batches = await Promise.all(
      players.map((p) => p.readUntil(eventFrame("skillActivated"), "制衡结算")),
    );
    const discardedCardIds = ["冲车", "冲车", "识破诡计"];
    for (const [seat, batch] of batches.entries()) {
      expect(batch.events.find((e) => e.kind === "skillActivated")).toMatchObject({
        seat: 0,
        discardedCardIds,
      });
      expect(batch.events.find((e) => e.kind === "jinnangDrawn")).toMatchObject({ count: 3 });
      expect(batch.events.some((e) => e.kind === "reactionOpened")).toBe(false);
      if (seat !== 0)
        expect(JSON.stringify(batch)).not.toMatch(/handInd|急行令|过河拆桥|布防|cardIds/);
    }
    const hand = actor.view.snapshot.players[0].jinnangHand;
    expect(hand.slice(0, 3)).toEqual(["急行令", "布防", "过河拆桥"]);
    expect(discardedCardIds).toContain(hand[3]);
    room.restart();
    const [resumed] = await Promise.all(players.map(room.connect));
    resumed.sendRaw(
      skillSubmission(room, 0, point, receipt.submissionId, { ...skill, cards }, receipt.requestId),
    );
    expect(await actor.readUntil(isReceipt, "恢复制衡回执")).toEqual(receipt);
    const scored = [{ seat: 0, cardId: extra }];
    for (const player of players) {
      const { snapshot } = player.view;
      expect(snapshot.players[0]).toMatchObject({
        jinnangHand: player === actor ? hand : [],
        jinnangHandCount: 4,
        heldSkills: [{ skillId: skill.skillId, lastFiredRound: snapshot.round }],
      });
      expect(snapshot.jinnangDeckCount).toBe(2);
      expect(snapshot.jinnangDiscard).toEqual([]);
      expect(snapshot.trendContest).toMatchObject({
        scores: [1, 0, 0],
        scoredCards: player === actor ? scored : [],
      });
      expect(
        snapshot.log
          .flatMap((line) => line.broadcast ?? [])
          .filter((e) => e.kind === "skillActivated"),
      ).toMatchObject([{ seat: 0, discardedCardIds }]);
      expect(
        player.queries.warReport.filter(({ brief }) => brief.includes("发动【制衡】")),
      ).toMatchObject([
        { player: "蜀", brief: expect.stringContaining("弃置冲车 ×2、识破诡计 ×1") },
      ]);
      expect(JSON.stringify(snapshot.log)).not.toMatch(/handInd|急行令|过河拆桥|布防/);
    }

    actor.act({ type: "selectCard", handIndex: 2 });
    expect(actor.act({ type: "confirm" }).status).toBe("submitted");
    await actor.readUntil(eventFrame("jinnangTargetStepChanged"), "选择过河拆桥的目标");
    actor.act({ type: "toggleTarget", id: 2 });
    expect(actor.act({ type: "confirm" }).status).toBe("submitted");
    for (const player of players) {
      await player.readUntil(eventFrame("dismantleResolved"), "魏弃置最后一张冲车");
      const { snapshot } = player.view;
      expect(snapshot.jinnangDiscard).toEqual(["过河拆桥", "冲车"]);
      expect(snapshot.trendContest).toMatchObject({
        scoredCards: player === actor ? [...scored, { seat: 0, cardId: "过河拆桥" }] : [],
      });
      expect(rankTrendContest(snapshot.trendContest!, snapshot.players)).toMatchObject([
        { seat: 0, score: 2, rank: 1 },
        { seat: 1, score: 0, rank: 2 },
        { seat: 2, score: 0, rank: 2 },
      ]);
    }
  } finally {
    for (const player of players) player.close();
    await room.close();
  }
});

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
    const [actorSocket, peerSocket] = await Promise.all([room.connect(actor), room.connect(peer)]);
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
    const resumedSocket = await room.connect(actor);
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
    const invalid: [string, ActiveSkillCommand][] = [
      ["无效火攻目标", { ...fire, targets: [99] }],
      ["火攻混入手牌", { ...confirm, cards: [{ handIndex: 0, cardId: "兵粮寸断" }] }],
      ["作罢附带目标", { ...confirm, cancel: true }],
      ["目标段改换技能", { ...confirm, skillId: "jixing" }],
    ];
    for (const [submissionId, cmd] of invalid) {
      resumedSocket.sendRaw(skillSubmission(room, 0, targetPoint, submissionId, cmd));
      expect(await actor.readUntil(isReply, submissionId)).toMatchObject({
        type: "submissionResult",
        submissionId,
        outcome: "rejected",
        reasonCode: "invalidCandidate",
      });
    }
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
    const reconnected = await room.connect(actor);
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
