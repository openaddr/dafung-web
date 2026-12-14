import { expect, it } from "bun:test";
import type { GameEngine } from "@dafung/core/engine/authority";
import { armHeldSkill, armLanding, armPhase, giveJinnang } from "@dafung/core/engine/planter";
import {
  submissionMsg,
  type EventBatchMsg,
  type ServerMsg,
  type SubmissionResultMsg,
} from "@dafung/core/protocol/wire";
import { HeadlessPlayer } from "../../scripts/headless-player";
import type { OnlineClient } from "../../scripts/online-client";
import { unownedRoute } from "../city-route";
import { openHeadlessTestRoom } from "./headless-player-room";

const receipt = (frame: ServerMsg): frame is SubmissionResultMsg =>
  frame.type === "submissionResult";
const roundStarted = (frame: ServerMsg): frame is EventBatchMsg =>
  frame.type === "events" && frame.events.some((event) => event.kind === "roundStarted");

type TestRoom = Awaited<ReturnType<typeof openHeadlessTestRoom>>;

async function connect(room: TestRoom, player: HeadlessPlayer) {
  const socket = await room.socket(player.seat);
  await player.connect(socket);
  return socket;
}

async function loseAcceptedReceipt(
  room: TestRoom,
  wires: OnlineClient[],
  submit: () => { status: string },
) {
  const lost = room.dropNextReceipt();
  expect(submit()).toEqual({ status: "submitted" });
  const saved = await lost;
  expect(saved.outcome).toBe("accepted");
  await Promise.all(wires.map((wire) => wire.waitClosed(2000)));
  return saved;
}

function prepareLastLanding(game: GameEngine, fullSeat = 2) {
  for (const seat of [0, 1, 2])
    for (const id of ["jixing", "yuli", "zhijin"]) game.gainSkill(seat, id);
  game.gainSkill(fullSeat, "yingzi");
  game.gainSkill(fullSeat, "shengougolei");
  armPhase(game, {
    phase: "Playing",
    turnPhase: "AwaitingDecision",
    activeIndex: (game.roundAnchor + 2) % 3,
  });
  const [city] = unownedRoute(
    game,
    1,
    ([target]) => game.catalog.get(target.propertyId)!.tier === "县",
  );
  armLanding(game, { kind: "PropertyAvailable", propertyId: city.propertyId });
}

it.each(["原房停摆", "重启停摆", "重启手答"])(
  "轮首已选落盘丢回执，%s 沿用原候选和期限并只习得一次",
  async (mode) => {
    const room = await openHeadlessTestRoom([], prepareLastLanding, { decisionTimeoutMs: 1000 });
    const players = [0, 1, 2].map((seat) => new HeadlessPlayer(room.id, seat));
    try {
      const wires = await Promise.all(players.map((p) => connect(room, p)));
      const [first, last, witness] = players;
      const { activeIndex, roundAnchor, turnNumber } = first.view.snapshot;
      expect(players[activeIndex].act({ type: "chooseLand", command: "endDecision" })).toEqual({
        status: "submitted",
      });
      for (const p of players)
        await p.readUntil(
          (frame) =>
            frame.type === "events" && frame.progress.turnPhase === "AwaitingRoundSkillDraft",
          "轮首选技",
        );
      const offers = [first, last].map((p) => p.view.roundSkillDraft!.candidates);
      const publicIds = new Set(
        witness.view.snapshot.players.flatMap(({ heldSkills }) =>
          heldSkills.map(({ skillId }) => skillId),
        ),
      );
      const privateIds = offers.map((offer, seat) => {
        const candidate = offer.find(
          ({ id }) => !publicIds.has(id) && !offers[1 - seat].some((other) => other.id === id),
        );
        if (candidate === undefined)
          throw new Error(
            `座位 ${seat} 缺少未公开的独有候选：${offers.map((choices) => choices.map(({ id }) => id).join(",")).join(" / ")}`,
          );
        return candidate.id;
      });
      const lastPoint = last.view.decisionPoint;
      await room.advance(400);
      first.act({ type: "selectRoundSkill", skillId: privateIds[0] });
      const saved = await loseAcceptedReceipt(room, wires, () => first.act({ type: "confirm" }));

      if (mode !== "原房停摆") room.restart();
      const restored = await Promise.all(players.map((p) => connect(room, p)));
      expect(await first.readUntil(receipt, "同编号重发")).toEqual(saved);
      expect(first.view.decisionPoint).toBeNull();
      expect(first.view.roundSkillDraft).toMatchObject({
        candidates: offers[0],
        confirmedSkillId: privateIds[0],
      });
      expect(last.view.decisionPoint).toBe(lastPoint);
      expect(last.view.roundSkillDraft).toMatchObject({
        candidates: offers[1],
        confirmedSkillId: null,
      });
      expect(witness.view.roundSkillDraft).toBeNull();
      for (const [seat, id] of privateIds.entries())
        for (const other of [1 - seat, 2])
          expect(JSON.stringify([...wires[other].frames, ...restored[other].frames])).not.toContain(
            id,
          );

      await room.advance(599);
      restored[1] = await connect(room, last);
      expect(last.view.decisionPoint).toBe(lastPoint);
      const manual = mode === "重启手答";
      const lastSkill = offers[1][manual ? 1 : 0].id;
      if (manual) {
        last.act({ type: "selectRoundSkill", skillId: lastSkill }, lastPoint);
        const finalReceipt = await loseAcceptedReceipt(room, restored, () =>
          last.act({ type: "confirm" }, lastPoint),
        );
        room.restart();
        await Promise.all(players.map((p) => connect(room, p)));
        expect(await last.readUntil(receipt, "收齐后的原回执")).toEqual(finalReceipt);
      } else {
        await room.advance(1);
        const published = await witness.readUntil(roundStarted, "未答席停摆到期后开轮", 1000);
        expect(
          published.events.filter((e) => e.kind === "skillGained").map((e) => [e.seat, e.skillId]),
        ).toEqual([
          [0, privateIds[0]],
          [1, lastSkill],
        ]);
        expect(published.events.filter((e) => e.kind === "roundStarted")).toHaveLength(1);
        await Promise.all([connect(room, first), connect(room, last)]);
      }
      expect(witness.view.snapshot).toMatchObject({
        activeIndex: roundAnchor,
        turnNumber: turnNumber + 1,
      });
      expect(
        witness.view.snapshot.players.slice(0, 2).map((p) => p.heldSkills.map((s) => s.skillId)),
      ).toEqual([privateIds[0], lastSkill].map((skill) => ["jixing", "yuli", "zhijin", skill]));
      expect([first.view.autopilotOn, last.view.autopilotOn]).toEqual([false, !manual]);
    } finally {
      await room.close();
    }
  },
);

it("掉线保留窗到期的两席在轮首托管，代答间重启仍补上未答席", async () => {
  const room = await openHeadlessTestRoom(
    [],
    (game) => prepareLastLanding(game, (game.roundAnchor + 2) % 3),
    { retentionWindowMs: 1000 },
  );
  const players = [0, 1, 2].map((seat) => new HeadlessPlayer(room.id, seat));
  try {
    await Promise.all(players.map((p) => connect(room, p)));
    const witness = players[players[0].view.snapshot.activeIndex];
    const controlled = players.filter((p) => p !== witness);
    // 归座摘要先确认三席在线，避免另两席同拍上线又离线被合并成无变化。
    await connect(room, witness);
    for (const p of controlled) p.close();
    await witness.readUntil(
      (frame) =>
        (frame.type === "snapshot" || frame.type === "lobby") &&
        controlled.every((p) => !frame.seats[p.seat].online),
      "两席离线",
      1000,
    );
    await room.advance(1000);
    await witness.readUntil(
      (frame) =>
        (frame.type === "snapshot" || frame.type === "lobby") &&
        controlled.every((p) => frame.seats[p.seat].autoPilot),
      "保留窗到期接管两席",
    );
    await Promise.all(controlled.map((p) => connect(room, p)));
    expect(witness.act({ type: "chooseLand", command: "endDecision" })).toEqual({
      status: "submitted",
    });
    expect(await witness.readUntil(receipt, "收尾落格")).toMatchObject({ outcome: "accepted" });
    await Promise.all(controlled.map((p) => connect(room, p)));
    const offers = controlled.map((p) => p.view.roundSkillDraft!);
    expect(offers.map((o) => o.confirmedSkillId)).toEqual([offers[0].candidates[0].id, null]);
    room.restart();
    await connect(room, witness);
    await room.advance(0);
    const frame = await witness.readUntil(roundStarted, "恢复后剩余托管席代答", 1000);
    expect(
      frame.events.filter((e) => e.kind === "skillGained").map((e) => [e.seat, e.skillId]),
    ).toEqual(controlled.map((p, i) => [p.seat, offers[i].candidates[0].id]));
  } finally {
    await room.close();
  }
});

it.each(["本人换技", "本人不换", "停摆代换"])(
  "随机应变扣牌后掉线和重启，%s 只结算一次",
  async (answer) => {
    const room = await openHeadlessTestRoom(
      [],
      (game) => {
        armHeldSkill(game, 0, "jixing");
        giveJinnang(game, 0, ["随机应变", "横征暴敛"]);
      },
      { decisionTimeoutMs: 1000 },
    );
    const actor = new HeadlessPlayer(room.id, 0);
    const peer = new HeadlessPlayer(room.id, 1);
    try {
      const initial = await Promise.all([connect(room, actor), connect(room, peer)]);
      const { turnNumber } = actor.view.snapshot;
      const cardPoint = actor.view.decisionPoint!;
      actor.act({ type: "selectCard", handIndex: 0 });
      const played = await loseAcceptedReceipt(room, initial, () => actor.act({ type: "confirm" }));
      const [, rejoinedPeer] = await Promise.all([connect(room, actor), connect(room, peer)]);
      expect(await actor.readUntil(receipt, "原出牌回执")).toEqual(played);
      const candidates = actor.view.skillSwap!.candidates;
      const point = actor.view.decisionPoint;
      await room.advance(400);
      room.restart();
      const restored = await Promise.all([connect(room, actor), connect(room, peer)]);
      expect(actor.view.skillSwap!.candidates).toEqual(candidates);
      expect(actor.view.decisionPoint).toBe(point);
      expect(peer.view.skillSwap).toBeNull();
      for (const { id } of candidates)
        expect(JSON.stringify([...rejoinedPeer.frames, ...restored[1].frames])).not.toContain(id);
      restored[0].sendRaw(
        submissionMsg({
          roomId: room.id,
          seat: 0,
          submissionId: "出牌点已结束",
          decisionPoint: cardPoint,
          cmd: { type: "resolveSkillSwap", action: "keep" },
        }),
      );
      expect(await actor.readUntil(receipt, "过期出牌点")).toMatchObject({
        outcome: "rejected",
        reasonCode: "staleDecisionPoint",
      });
      expect(actor.view.decisionPoint).toBe(point);
      expect(actor.view.snapshot.players[0].jinnangHand).toEqual(["横征暴敛"]);
      expect(actor.view.snapshot.jinnangDiscard).toEqual(["随机应变"]);

      let expectedSkill = "jixing";
      if (answer === "停摆代换") {
        await room.advance(599);
        await connect(room, actor);
        expect(actor.view.decisionPoint).toBe(point);
        await room.advance(1);
        await peer.readUntil(
          (frame) =>
            frame.type === "events" && frame.events.some((event) => event.kind === "skillGained"),
          "换技到期托管",
          1000,
        );
        expectedSkill = candidates[0].id;
      } else {
        if (answer === "本人换技") {
          expectedSkill = candidates[1].id;
          actor.act({ type: "selectSkillSwapCandidate", skillId: expectedSkill });
          actor.act({ type: "selectSkillToReplace", skillId: "jixing" });
        }
        const saved = await loseAcceptedReceipt(room, restored, () =>
          actor.act({ type: answer === "本人换技" ? "confirm" : "keepSkills" }),
        );
        room.restart();
        await Promise.all([connect(room, actor), connect(room, peer)]);
        expect(await actor.readUntil(receipt, "原换技回执")).toEqual(saved);
      }
      for (const p of [actor, peer]) {
        expect(p.view.snapshot).toMatchObject({
          turnPhase: "AwaitingJinnang",
          activeIndex: 0,
          turnNumber,
          jinnangDiscard: ["随机应变"],
        });
        expect(p.view.snapshot.players[0].heldSkills.map(({ skillId }) => skillId)).toEqual([
          expectedSkill,
        ]);
      }
      expect(actor.view.snapshot.players[0].jinnangHand).toEqual(["横征暴敛"]);
    } finally {
      await room.close();
    }
  },
);
