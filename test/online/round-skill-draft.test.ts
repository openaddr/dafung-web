import { expect, it } from "bun:test";
import { armPhase, setBot } from "@dafung/core/engine/planter";
import { submissionMsg, type EventBatchMsg, type ServerMsg } from "@dafung/core/protocol/wire";
import { HeadlessPlayer } from "../../scripts/headless-player";
import { openHeadlessTestRoom } from "./headless-player-room";

const receipt = (message: ServerMsg) => message.type === "submissionResult";
const roundStarted = (message: ServerMsg): message is EventBatchMsg =>
  message.type === "events" && message.events.some((event) => event.kind === "roundStarted");

async function playDraft(firstSeat: number) {
  const room = await openHeadlessTestRoom([], (game) => {
    const held = [
      ["jixing", "yuli", "zhijin"],
      ["jixing", "yuli", "zhijin"],
      ["jixing", "yuli", "zhijin", "delongwangshu", "shengougolei"],
    ];
    for (const [seat, skills] of held.entries()) for (const id of skills) game.gainSkill(seat, id);
    armPhase(game, {
      phase: "Playing",
      turnPhase: "AwaitingDecision",
      activeIndex: (game.roundAnchor + game.players.length - 1) % game.players.length,
    });
    game.submitCommand({ type: "endDecision" });
  });
  try {
    const sockets = await Promise.all([0, 1, 2].map((seat) => room.socket(seat)));
    const peers = sockets.map((_, seat) => new HeadlessPlayer(room.id, seat));
    await Promise.all(peers.map((player, seat) => player.connect(sockets[seat])));
    const [first, last] = [peers[firstSeat], peers[1 - firstSeat]];
    const firstView = first.view;
    const lastPoint = last.view.decisionPoint!;
    const ids = peers
      .slice(0, 2)
      .map((peer) => peer.view.roundSkillDraft!.candidates.map(({ id }) => id));
    const shared = ids[0].find((id) => ids[1].includes(id))!;
    expect(shared).toBeDefined();
    const heldIds = new Set(
      firstView.snapshot.players.flatMap(({ heldSkills }) =>
        heldSkills.map(({ skillId }) => skillId),
      ),
    );
    const privateIds = ids.map((offer, seat) =>
      offer.find((id) => !heldIds.has(id) && !ids[1 - seat].includes(id))!,
    );
    for (const id of privateIds) expect(id).toBeDefined();
    const firstSocket = sockets[firstSeat];
    const send = (submissionId: string, seat: number, skillId: string) =>
      firstSocket.sendRaw(
        submissionMsg({
          roomId: room.id,
          seat: firstSeat,
          submissionId,
          decisionPoint: firstView.decisionPoint!,
          cmd: { type: "chooseRoundSkill", seat, skillId },
        }),
      );
    send("越席", last.seat, shared);
    expect(await first.readUntil(receipt, "越席回执")).toMatchObject({
      outcome: "rejected",
      reasonCode: "wrongSeat",
    });
    send("另席候选", firstSeat, privateIds[last.seat]);
    expect(await first.readUntil(receipt, "非本席候选回执")).toMatchObject({
      outcome: "rejected",
      reasonCode: "invalidCandidate",
    });

    expect(first.act({ type: "selectRoundSkill", skillId: shared })).toEqual({ status: "draft" });
    expect(first.act({ type: "confirm" })).toEqual({ status: "submitted" });
    expect(await first.readUntil(receipt, "先答回执")).toMatchObject({ outcome: "accepted" });
    if (first.view.roundSkillDraft?.confirmedSkillId !== shared)
      await first.readUntil(
        (message) => message.type === "events" && message.decisionPoint === null,
        "已答席的等待状态",
      );
    expect(first.view.roundSkillDraft?.confirmedSkillId).toBe(shared);
    expect(first.view.decisionPoint).toBeNull();
    expect(last.view.decisionPoint).toBe(lastPoint);
    expect(peers[2].view.roundSkillDraft).toBeNull();
    expect(first.view.snapshot.players.map((p) => p.heldSkills.length)).toEqual([3, 3, 5]);
    send("重用过期点", firstSeat, shared);
    expect(await first.readUntil(receipt, "已作答回执")).toMatchObject({
      outcome: "rejected",
      reasonCode: "staleDecisionPoint",
    });

    // 查看重连摘要、公开战报和全部已收原始帧；旁观席连实际选择也不应收到。
    const rejoined = await room.socket(firstSeat);
    await first.connect(rejoined);
    expect(first.view.roundSkillDraft?.confirmedSkillId).toBe(shared);
    expect(JSON.stringify(rejoined.frames)).not.toContain(privateIds[last.seat]);
    for (const seat of [0, 1])
      expect(JSON.stringify(sockets[seat].frames)).not.toContain(privateIds[1 - seat]);
    for (const id of [...privateIds, shared])
      expect(JSON.stringify(sockets[2].frames)).not.toContain(id);
    expect(last.act({ type: "selectRoundSkill", skillId: shared }, lastPoint)).toEqual({
      status: "draft",
    });
    expect(last.act({ type: "confirm" }, lastPoint)).toEqual({ status: "submitted" });
    const published = await Promise.all(
      peers.map((peer) => peer.readUntil(roundStarted, "同时习得并开轮")),
    );
    const gains = published[2].events
      .filter((ev) => ev.kind === "skillGained")
      .map(({ seat, skillId }) => ({ seat, skillId }));
    expect(gains).toEqual([
      { seat: 0, skillId: shared },
      { seat: 1, skillId: shared },
    ]);
    for (const seat of [0, 1, 2]) {
      expect(peers[seat].view.snapshot.players.map((p) => p.heldSkills.length)).toEqual([4, 4, 5]);
      expect(peers[seat].view.roundSkillDraft).toBeNull();
      for (const other of [0, 1]) {
        if (seat !== other)
          expect(JSON.stringify(published[seat])).not.toContain(privateIds[other]);
      }
    }
    return {
      gains,
      next: peers[2].view.snapshot.activeIndex,
      events: published[2].events,
      held: peers[2].view.snapshot.players.map((p) => p.heldSkills),
    };
  } finally {
    await room.close();
  }
}

it("真实座位只能获得本席候选，反序确认同一技能后公开结果与下一回合一致", async () => {
  const reverse = await playDraft(1);
  expect(await playDraft(0)).toEqual(reverse);
});

it("真人与电脑同窗时，电脑先完成自己的选择，余下真人可用原授权结束轮首", async () => {
  const room = await openHeadlessTestRoom([], (game) => {
    setBot(game, 2, true);
    armPhase(game, {
      phase: "Playing",
      turnPhase: "AwaitingDecision",
      activeIndex: (game.roundAnchor + 2) % 3,
    });
    game.submitCommand({ type: "endDecision" });
  });
  try {
    const peers = [0, 1].map((seat) => new HeadlessPlayer(room.id, seat));
    await Promise.all(peers.map(async (peer) => peer.connect(await room.socket(peer.seat))));
    for (const peer of peers) {
      const { decisionPoint, roundSkillDraft } = peer.view;
      expect(
        peer.act(
          { type: "selectRoundSkill", skillId: roundSkillDraft!.candidates[0].id },
          decisionPoint,
        ),
      ).toEqual({ status: "draft" });
      expect(peer.act({ type: "confirm" }, decisionPoint)).toEqual({ status: "submitted" });
      expect(await peer.readUntil(receipt, "选技回执")).toMatchObject({ outcome: "accepted" });
    }
    const published = await peers[0].readUntil(roundStarted, "真人和电脑同时习得");
    expect(published.events.filter((e) => e.kind === "skillGained").map((e) => e.seat)).toEqual([
      0, 1, 2,
    ]);
  } finally {
    await room.close();
  }
});
