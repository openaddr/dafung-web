import { expect, it } from "bun:test";
import type { GameEngine } from "@dafung/core/engine/authority";
import {
  armFirstTrend,
  armHeldSkill,
  armLanding,
  armNextTrend,
  armPhase,
  giveJinnang,
  grantProperty,
  placePlayer,
  setDefense,
  setJinnangPiles,
} from "@dafung/core/engine/planter";
import { submissionMsg } from "@dafung/core/protocol/wire";
import { HeadlessPlayer } from "../../scripts/headless-player";
import { unownedRoute } from "../city-route";
import { answerRoundSkillDraft } from "../round-skill-answers";
import { openHeadlessTestRoom } from "./headless-player-room";
import { loseAcceptedReceipt } from "./receipt-loss";
import { selectCardForTarget } from "./jinnang-target-step";
import { eventFrame, isReceipt } from "./seat-frames";

const roundStarted = eventFrame("roundStarted");

function prepareLastLanding(game: GameEngine, fullSeat: number | null = 2) {
  for (const seat of [0, 1, 2])
    for (const id of ["kongchengji", "yuli", "zhijin"]) game.gainSkill(seat, id);
  if (fullSeat !== null) {
    game.gainSkill(fullSeat, "yingzi");
    game.gainSkill(fullSeat, "shengougolei");
  }
  armLastLanding(game);
}

function armLastLanding(game: GameEngine) {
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

function prepareSixthRound(game: GameEngine, fullSeat: number | null = 2) {
  prepareLastLanding(game, fullSeat);
  armPhase(game, { round: 6, turnNumber: 18 });
}

function prepareEastWind(game: GameEngine, fullSeat: number | null = 2) {
  prepareSixthRound(game, fullSeat);
  armFirstTrend(game, "东风已至");
}

it.each(["原房手答", "重启手答"])(
  "第 7 轮先抽取大势再选技，落盘丢回执后%s长考保留原预告与候选，只习得一次",
  async (mode) => {
    const room = await openHeadlessTestRoom([], (game) => {
      prepareSixthRound(game);
      game.dice.setRngState(4_151_932_303); // 第 7 轮抽到东风已至，两席各有独有候选。
    });
    const players = [0, 1, 2].map((seat) => new HeadlessPlayer(room.id, seat));
    try {
      const wires = await Promise.all(players.map(room.connect));
      const trend = { name: "东风已至", phase: "announced", startRound: 8, endRound: 9 };
      for (const wire of wires) expect(JSON.stringify(wire.frames)).not.toContain(trend.name);
      const [first, last, witness] = players;
      const { activeIndex, roundAnchor, turnNumber } = first.view.snapshot;
      expect(players[activeIndex].act({ type: "chooseLand", command: "endDecision" })).toEqual({
        status: "submitted",
      });
      for (const p of players) {
        const draft = await p.readUntil(eventFrame("roundSkillDraftOpened"), "轮首选技");
        expect(
          draft.events.filter(
            (e) => e.kind === "trendChanged" || e.kind === "roundSkillDraftOpened",
          ),
        ).toMatchObject([{ kind: "trendChanged", trend }, { kind: "roundSkillDraftOpened" }]);
        expect(p.view.snapshot).toMatchObject({ round: 7, trend });
      }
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

      if (mode === "重启手答") room.restart();
      const restored = await Promise.all(players.map(room.connect));
      for (const p of players) expect(p.view.snapshot).toMatchObject({ round: 7, trend });
      expect(await first.readUntil(isReceipt, "同编号重发")).toEqual(saved);
      expect(first.view.decisionPoint).toBeNull();
      expect(first.view.decisionOptions).toBeUndefined();
      expect(first.view.roundSkillDraft).toMatchObject({
        candidates: offers[0],
        confirmedSkillId: privateIds[0],
      });
      expect(last.view.decisionPoint).toBe(lastPoint);
      expect(last.view.decisionOptions).toEqual({ kind: "roundSkillDraft" });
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

      await room.advance(3_600_000);
      restored[1] = await room.connect(last);
      expect(last.view.autopilotOn).toBe(false);
      expect(last.view.decisionPoint).toBe(lastPoint);
      const lastSkill = offers[1][1].id;
      last.act({ type: "selectRoundSkill", skillId: lastSkill }, lastPoint);
      const finalReceipt = await loseAcceptedReceipt(room, restored, () =>
        last.act({ type: "confirm" }, lastPoint),
      );
      room.restart();
      await Promise.all(players.map(room.connect));
      expect(await last.readUntil(isReceipt, "收齐后的原回执")).toEqual(finalReceipt);
      expect(witness.view.snapshot).toMatchObject({
        activeIndex: roundAnchor,
        turnNumber: turnNumber + 1,
      });
      expect(
        witness.view.snapshot.players.slice(0, 2).map((p) => p.heldSkills.map((s) => s.skillId)),
      ).toEqual(
        [privateIds[0], lastSkill].map((skill) => ["kongchengji", "yuli", "zhijin", skill]),
      );
      expect([first.view.autopilotOn, last.view.autopilotOn]).toEqual([false, false]);
    } finally {
      await room.close();
    }
  },
);

it("第 8 轮起风，火烧连营确认后丢回执，重启归座时含己城的三城各只受一次增伤", async () => {
  const room = await openHeadlessTestRoom([], (game) => {
    prepareEastWind(game);
    game.submitCommand({ type: "endDecision" });
    answerRoundSkillDraft(game);
    const cities = unownedRoute(game, 3);
    placePlayer(game, game.roundAnchor, cities[0].index);
    for (const [seat, city] of cities.entries()) {
      grantProperty(game, seat, city.propertyId, 1);
      giveJinnang(game, seat, seat === game.roundAnchor ? ["火烧连营"] : []);
    }
    armLastLanding(game);
    return cities;
  });
  const players = [0, 1, 2].map((seat) => new HeadlessPlayer(room.id, seat));
  try {
    const wires = await Promise.all(players.map(room.connect));
    const { activeIndex, roundAnchor } = players[0].view.snapshot;
    const user = players[roundAnchor];
    expect(players[activeIndex].act({ type: "chooseLand", command: "endDecision" })).toEqual({
      status: "submitted",
    });
    const trend = { name: "东风已至", phase: "active", startRound: 8, endRound: 9 };
    for (const p of players) {
      const frame = await p.readUntil(roundStarted, "第 8 轮开始");
      expect(frame.events).toContainEqual(expect.objectContaining({ kind: "trendChanged", trend }));
      expect(p.view.snapshot).toMatchObject({ round: 8, trend });
    }
    const skills = user.view.snapshot.players.map((player) => player.heldSkills);
    await selectCardForTarget(user, 0);
    const cities = room.scenario!;
    user.act({ type: "toggleTarget", id: cities[0].index });
    const saved = await loseAcceptedReceipt(room, wires, () => user.act({ type: "confirm" }));
    room.restart();
    await Promise.all(players.map(room.connect));
    expect(await user.readUntil(isReceipt, "同编号重发火烧连营")).toEqual(saved);
    for (const p of players) {
      const snapshot = p.view.snapshot;
      expect(snapshot).toMatchObject({ round: 8, trend });
      expect(snapshot.players.map((player) => player.heldSkills)).toEqual(skills);
      for (const [seat, { propertyId }] of cities.entries())
        expect(snapshot.players[seat].properties).toContainEqual(
          expect.objectContaining({ propertyId, defense: 36 }),
        );
      expect(snapshot.jinnangDiscard).toEqual(["火烧连营"]);
    }
  } finally {
    await room.close();
  }
});

it("猛攻时刻冲车遇空城计，重启重发后三席只见一次保城、2 分与 10 两", async () => {
  const room = await openHeadlessTestRoom([], (game) => {
    armPhase(game, { round: 7 });
    armFirstTrend(game, "猛攻时刻");
    armLastLanding(game);
    expect(game.submitCommand({ type: "endDecision" })).toBeUndefined();
    const attacker = game.roundAnchor;
    const owner = (attacker + 1) % 3;
    const capital = game.board.at(game.players[owner].capitalIndex);
    for (const seat of game.players.keys())
      giveJinnang(game, seat, seat === attacker ? ["冲车"] : []);
    placePlayer(game, attacker, capital.index);
    setDefense(game, owner, capital.propertyId, 3);
    game.gainSkill(owner, "kongchengji");
    return { attacker, owner, capital };
  });
  const players = [0, 1, 2].map((seat) => new HeadlessPlayer(room.id, seat));
  try {
    const wires = await Promise.all(players.map(room.connect));
    const { attacker, owner, capital } = room.scenario!;
    const user = players[attacker];
    const cash = user.view.snapshot.players[attacker].cash;
    await selectCardForTarget(user, 0);
    user.act({ type: "toggleTarget", id: capital.index });
    const saved = await loseAcceptedReceipt(room, wires, () => user.act({ type: "confirm" }));
    room.restart();
    await Promise.all(players.map(room.connect));
    expect(await user.readUntil(isReceipt, "重发冲车")).toEqual(saved);
    for (const player of players) {
      const snapshot = player.view.snapshot;
      expect(snapshot.players[owner]).toMatchObject({
        properties: [
          {
            propertyId: capital.propertyId,
            defense: 1,
            damageRanking: [{ seat: attacker, damage: 2 }],
          },
        ],
        heldSkills: [{ skillId: "kongchengji", lastFiredRound: 8 }],
      });
      expect(snapshot.players[attacker].cash).toBe(cash + 10);
      expect(snapshot.trendContest?.scores).toEqual(
        players.map((p) => (p.seat === attacker ? 2 : 0)),
      );
      const report = player.queries.warReport.filter(({ round }) => round === 8);
      expect(report.filter(({ brief }) => brief.includes("触发【空城计】"))).toMatchObject([
        { brief: expect.stringContaining(`「${capital.name}」保留 1 点防御值`) },
      ]);
      expect(report.filter(({ brief }) => brief.includes("使用锦囊【冲车】"))).toMatchObject([
        { brief: expect.stringContaining("扣防 2 点") },
      ]);
    }
  } finally {
    await room.close();
  }
});

it.each(["不断线", "摸牌前后重启"])(
  "第 13 轮才揭晓五谷丰登，%s都只摸三张且牌面仅本人可见",
  async (mode) => {
    const cards = ["投石", "布防", "急行令"];
    const room = await openHeadlessTestRoom([], (game) => {
      // 三席都参与第 7 轮选技，东风结束后指定下一场，仍由权威在开轮时揭晓。
      prepareEastWind(game, null);
      for (let round = 6; round < 12; round++) {
        game.submitCommand({ type: "endDecision" });
        if (round === 9) armNextTrend(game, "五谷丰登", 13);
        if (game.turnPhase === "AwaitingRoundSkillDraft") answerRoundSkillDraft(game);
        armLastLanding(game);
      }
      giveJinnang(game, game.roundAnchor, []);
      setJinnangPiles(game, ["冲车", "急行令", "布防", "投石"], []);
    });
    const players = [0, 1, 2].map((seat) => new HeadlessPlayer(room.id, seat));
    try {
      let wires = await Promise.all(players.map(room.connect));
      if (mode === "摸牌前后重启") {
        room.restart();
        wires = await Promise.all(players.map(room.connect));
      }
      for (const wire of wires) expect(JSON.stringify(wire.frames)).not.toContain("五谷丰登");
      const { activeIndex, roundAnchor, round, trend, turnNumber } = players[0].view.snapshot;
      expect({ round, trend }).toEqual({ round: 12, trend: null });
      const harvest = { name: "五谷丰登", phase: "active", startRound: 13, endRound: 14 } as const;
      const actor = players[activeIndex];
      const submit = () => actor.act({ type: "chooseLand", command: "endDecision" });
      if (mode === "摸牌前后重启") {
        const saved = await loseAcceptedReceipt(room, wires, submit);
        room.restart();
        await Promise.all(players.map(room.connect));
        expect(await actor.readUntil(isReceipt, "重发上轮末席落格")).toEqual(saved);
      } else {
        expect(submit()).toEqual({ status: "submitted" });
        for (const p of players) {
          const frame = await p.readUntil(roundStarted, "五谷丰登开始");
          expect(
            frame.events.filter((e) => e.kind === "trendChanged" || e.kind === "jinnangDrawn"),
          ).toMatchObject([
            { kind: "trendChanged", trend: harvest },
            { kind: "jinnangDrawn", seat: roundAnchor, count: 3 },
          ]);
        }
      }
      for (const p of players) {
        const snapshot = p.view.snapshot;
        expect(snapshot.trend).toEqual(harvest);
        expect(snapshot.round).toBe(13);
        expect(snapshot.turnNumber).toBe(turnNumber + 1);
        expect(snapshot.jinnangDeckCount).toBe(1);
        expect(snapshot.players[roundAnchor]).toMatchObject({
          jinnangHandCount: 3,
          jinnangHand: p.seat === roundAnchor ? cards : [],
        });
      }
    } finally {
      await room.close();
    }
  },
);

it("主动托管的两席掉线后在轮首代答，代答间重启仍补上未答席", async () => {
  const room = await openHeadlessTestRoom([], (game) =>
    prepareLastLanding(game, (game.roundAnchor + 2) % 3),
  );
  const players = [0, 1, 2].map((seat) => new HeadlessPlayer(room.id, seat));
  try {
    await Promise.all(players.map(room.connect));
    const witness = players[players[0].view.snapshot.activeIndex];
    const controlled = players.filter((p) => p !== witness);
    for (const p of controlled) {
      expect(p.act({ type: "setAutoPilot", on: true })).toEqual({ status: "submitted" });
      expect(await p.readUntil(isReceipt, "本人开启托管")).toMatchObject({ outcome: "accepted" });
      p.close();
    }
    await Promise.all(controlled.map(room.connect));
    expect(controlled.every((p) => p.view.autopilotOn)).toBe(true);
    expect(witness.act({ type: "chooseLand", command: "endDecision" })).toEqual({
      status: "submitted",
    });
    expect(await witness.readUntil(isReceipt, "收尾落格")).toMatchObject({ outcome: "accepted" });
    await Promise.all(controlled.map(room.connect));
    const offers = controlled.map((p) => p.view.roundSkillDraft!);
    expect(offers.map((o) => o.confirmedSkillId)).toEqual([offers[0].candidates[0].id, null]);
    room.restart();
    await room.connect(witness);
    await room.advance(0);
    const frame = await witness.readUntil(roundStarted, "恢复后剩余托管席代答", 1000);
    expect(
      frame.events.filter((e) => e.kind === "skillGained").map((e) => [e.seat, e.skillId]),
    ).toEqual(controlled.map((p, i) => [p.seat, offers[i].candidates[0].id]));
  } finally {
    await room.close();
  }
});

it.each(["本人换技", "本人不换"])("随机应变扣牌后掉线和重启，%s 只结算一次", async (answer) => {
  const room = await openHeadlessTestRoom([], (game) => {
    armHeldSkill(game, 0, "kongchengji");
    giveJinnang(game, 0, ["随机应变", "横征暴敛"]);
  });
  const actor = new HeadlessPlayer(room.id, 0);
  const peer = new HeadlessPlayer(room.id, 1);
  try {
    const initial = await Promise.all([room.connect(actor), room.connect(peer)]);
    const { turnNumber } = actor.view.snapshot;
    const cardPoint = actor.view.decisionPoint!;
    actor.act({ type: "selectCard", handIndex: 0 });
    const played = await loseAcceptedReceipt(room, initial, () => actor.act({ type: "confirm" }));
    const [, rejoinedPeer] = await Promise.all([room.connect(actor), room.connect(peer)]);
    expect(await actor.readUntil(isReceipt, "原出牌回执")).toEqual(played);
    const candidates = actor.view.skillSwap!.candidates;
    const point = actor.view.decisionPoint;
    await room.advance(400);
    room.restart();
    const restored = await Promise.all([room.connect(actor), room.connect(peer)]);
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
    expect(await actor.readUntil(isReceipt, "过期出牌点")).toMatchObject({
      outcome: "rejected",
      reasonCode: "staleDecisionPoint",
    });
    expect(actor.view.decisionPoint).toBe(point);
    expect(actor.view.snapshot.players[0].jinnangHand).toEqual(["横征暴敛"]);
    expect(actor.view.snapshot.jinnangDiscard).toEqual(["随机应变"]);

    let expectedSkill = "kongchengji";
    await room.advance(3_600_000);
    restored[0] = await room.connect(actor);
    expect(actor.view.autopilotOn).toBe(false);
    expect(actor.view.decisionPoint).toBe(point);
    if (answer === "本人换技") {
      expectedSkill = candidates[1].id;
      actor.act({ type: "selectSkillSwapCandidate", skillId: expectedSkill });
      actor.act({ type: "selectSkillToReplace", skillId: "kongchengji" });
    }
    const saved = await loseAcceptedReceipt(room, restored, () =>
      actor.act({ type: answer === "本人换技" ? "confirm" : "keepSkills" }),
    );
    room.restart();
    await Promise.all([room.connect(actor), room.connect(peer)]);
    expect(await actor.readUntil(isReceipt, "原换技回执")).toEqual(saved);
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
});
