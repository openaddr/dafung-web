import { expect, it } from "bun:test";
import type { GameEngine } from "@dafung/core/engine/authority";
import {
  armFirstTrend,
  armLanding,
  armPhase,
  giveJinnang,
  grantProperty,
  pinDice,
  placePlayer,
  setCash,
  setDefense,
  setJinnangPiles,
} from "@dafung/core/engine/planter";
import { SeatReplica } from "@dafung/core/protocol/seat-replica";
import { submissionMsg } from "@dafung/core/protocol/wire";
import { RoomRegistry } from "@dafung/core/room/room";
import { MemoryRoomPersistence } from "@dafung/core/room/room-persistence";
import { SeatConnections } from "@dafung/core/room/seat-connections";
import { HeadlessPlayer } from "../../scripts/headless-player";
import { prepareContestDuel } from "../contest-duel";
import { unownedRoute } from "../city-route";
import { answerRoundSkillDraft } from "../round-skill-answers";
import { connectMemoryPlayer, openHeadlessTestRoom } from "./headless-player-room";
import { loseAcceptedReceipt } from "./receipt-loss";
import { selectCardForTarget } from "./jinnang-target-step";
import { startThreeSeatRoom } from "./room-capitals";
import { eventFrame, isReceipt } from "./seat-frames";

it("竞赛拼点同点后只让最高两席重掷，归座保留回答和领奖草选，丢回执重发只领一次", async () => {
  const room = await openHeadlessTestRoom([], (g) => {
    const last = prepareContestDuel(g);
    g.gainSkill(1, "yingzi");
    pinDice(g, "duel", [5, 7, 4, 2, 5]);
    giveJinnang(g, 0, ["略胜一筹"]);
    giveJinnang(g, 1, ["略胜一筹"]);
    giveJinnang(g, 2, []);
    // 蜀用掉一张略胜一筹后，牌库和弃牌合计还差一张。
    setJinnangPiles(g, Array(5).fill("投石"), []);
    return last;
  });
  try {
    const players = [0, 1, 2].map((seat) => new HeadlessPlayer(room.id, seat));
    const [shu, wu, wei] = players;
    const wires = await Promise.all(players.map(room.connect));
    expect(players[room.scenario!].act({ type: "chooseLand", command: "endDecision" }).status).toBe(
      "submitted",
    );
    const contest = {
      phase: "finished",
      scores: [3, 3, 3],
      leadingSeats: [0, 1, 2],
      winnerSeat: null,
    };
    const preview = {
      kind: "contest",
      name: "猛攻时刻",
      rolls: [
        { seat: 0, roll: 5 },
        { seat: 1, roll: 7 },
        { seat: 2, roll: 4 },
      ],
    };
    for (const p of players) {
      await p.readUntil(eventFrame("reactionOpened"), "三席拼点");
      expect(p.view.snapshot.trendContest).toMatchObject(contest);
      expect(p.view.snapshot.pendingReaction?.view).toMatchObject({ preview });
    }
    const accepted = await loseAcceptedReceipt(room, wires, () => shu.act({ type: "confirm" }));
    await Promise.all(players.map(room.connect));
    expect(await shu.readUntil(isReceipt, "重发加点回答")).toEqual(accepted);
    expect(shu.view.snapshot.pendingReaction).toMatchObject({
      view: { preview },
      answers: [{ seat: 0, use: true, cardId: "略胜一筹" }],
    });
    expect(wu.view.snapshot.pendingReaction?.answers).toEqual([]);
    expect(wei.view.decisionPoint).toBeNull();
    expect(wu.act({ type: "pass" }).status).toBe("submitted");
    await wu.readUntil(eventFrame("duelResolved"), "最高两席重掷");
    const reroll = {
      ...preview,
      rolls: [
        { seat: 0, roll: 2 },
        { seat: 1, roll: 5 },
      ],
    };
    expect(wu.view.snapshot.pendingReaction?.view).toMatchObject({ preview: reroll });
    room.restart();
    const rerollWires = await Promise.all(players.map(room.connect));
    for (const p of players) {
      expect(p.view.snapshot.pendingReaction).toMatchObject({
        view: { preview: reroll },
        answers: [],
      });
      expect(p.view.snapshot.trendContest).toMatchObject(contest);
    }
    expect(wu.act({ type: "pass" }).status).toBe("submitted");
    for (const p of players) {
      await p.readUntil(eventFrame("duelResolved"), "吴胜出，回到轮末");
      expect(p.view.snapshot.trendContest).toMatchObject({ ...contest, winnerSeat: 1 });
      expect(p.view.snapshot.jinnangDiscard.filter((card) => card === "略胜一筹")).toHaveLength(1);
      expect(p.view.snapshot.phase).toBe("Playing");
    }
    const { candidates } = wu.view.contestPrize!;
    const { unavailableReason } = candidates[1];
    const { treasures } = candidates[2];
    expect(unavailableReason).toBeTruthy();
    expect(treasures).toHaveLength(3);
    const point = wu.view.decisionPoint!;
    const before = wu.view.snapshot.players.map((p) => p.cash);
    const held = wu.view.snapshot.players[1].treasures;
    expect(wu.act({ type: "selectContestPrize", index: 0 }).status).toBe("draft");
    expect(wu.act({ type: "selectContestPrize", index: 1 })).toMatchObject({
      status: "unavailable",
      reason: unavailableReason,
    });
    room.restart();
    const resumed = await Promise.all(players.map(room.connect));
    expect(wu.view.decisionPoint).toBe(point);
    expect(wu.view.contestPrize!.candidates).toEqual(candidates);
    expect(wu.view.contestPrize!.selectedIndex).toBe(0);
    for (const other of [shu, wei]) {
      expect(other.view.decisionPoint).toBeNull();
      expect(other.act({ type: "selectContestPrize", index: 0 }).status).toBe("unavailable");
      const frames = JSON.stringify([rerollWires[other.seat].frames, resumed[other.seat].frames]);
      expect(frames).not.toContain('"kind":"contestPrize"');
      for (const { id } of treasures) expect(frames).not.toContain(JSON.stringify(id));
    }
    for (const [seat, index, reasonCode] of [
      [0, 0, "wrongSeat"],
      [1, 3, "invalidCandidate"],
      [1, 1, "invalidCandidate"],
    ] as const) {
      resumed[seat].sendRaw(
        submissionMsg({
          roomId: room.id,
          seat,
          decisionPoint: point,
          submissionId: `${reasonCode}-${index}`,
          cmd: { type: "chooseContestPrize", index },
        }),
      );
      const receipt = await players[seat].readUntil(isReceipt, reasonCode);
      expect(receipt).toMatchObject({ outcome: "rejected", reasonCode });
      if (index === 1) expect(receipt).toMatchObject({ reason: unavailableReason });
    }
    expect(wu.act({ type: "selectContestPrize", index: 2 }).status).toBe("draft");
    expect(wu.view.snapshot.players[1].treasures).toEqual(held);
    const paid = await loseAcceptedReceipt(room, resumed, () => wu.act({ type: "confirm" }));
    room.restart();
    await Promise.all(players.map(room.connect));
    expect(await wu.readUntil(isReceipt, "重发原领奖操作")).toEqual(paid);
    for (const p of players) {
      expect(p.view.snapshot.round).toBe(10);
      expect(p.view.snapshot.contestPrize).toEqual({ kind: "treasure", seat: 1, treasures });
      expect(p.view.snapshot.players[1].treasures).toEqual([...held, ...treasures]);
      expect(p.view.snapshot.players.map((p) => p.cash)).toEqual(before);
      expect(p.view.contestPrize).toBeNull();
    }
  } finally {
    await room.close();
  }
});

it("竞赛领满七张锦囊，只向获奖席交付牌面，重启归座保留牌序、原余额和额外获得统计", async () => {
  const room = await openHeadlessTestRoom([], (g) => {
    prepareContestDuel(g);
    pinDice(g, "duel", [1, 2, 6]);
    setCash(g, 0, g.targetNetWorth);
    setCash(g, 2, 14000);
    setJinnangPiles(g, ["冲车", "急行令"], Array(5).fill("布防"));
    g.submitCommand({ type: "endDecision" });
  });
  const players = [0, 1, 2].map((seat) => new HeadlessPlayer(room.id, seat));
  const winner = players[2];
  try {
    const wires = await Promise.all(players.map(room.connect));
    expect(winner.view.contestPrize!.candidates[1]).toEqual({
      kind: "jinnang",
      count: 7,
      unavailableReason: null,
    });
    for (const wire of wires) expect(JSON.stringify(wire.frames)).not.toMatch(/冲车|急行令/);
    // 洗回弃牌会触发校准，单独核对只折叠同一批事件的结果。
    const replicas = wires.map((wire) => new SeatReplica(wire.snapshot!));
    expect(winner.act({ type: "selectContestPrize", index: 1 }).status).toBe("draft");
    expect(winner.act({ type: "confirm" }).status).toBe("submitted");
    const hand = ["急行令", "冲车", ...Array(5).fill("布防")];
    for (const player of players) {
      const frame = await player.readUntil(eventFrame("contestPrizeGranted"), "公布锦囊奖项");
      replicas[player.seat].apply(frame);
      const draw = frame.events.find((e) => e.kind === "jinnangDrawn")!;
      expect(draw).toMatchObject({ origin: "contest-prize", seat: 2, count: 7 });
      if (player === winner) expect(draw.cardIds).toEqual(hand);
      else expect(draw).not.toHaveProperty("cardIds");
    }
    room.restart();
    const resumed = await Promise.all(players.map(room.connect));
    for (const player of players) {
      if (player !== winner) {
        // 终局统计和战报都列出公开牌库目录，旁席消息中不能出现实收牌列。
        const frames = [wires[player.seat].frames, resumed[player.seat].frames];
        expect(JSON.stringify(frames)).not.toContain(JSON.stringify(hand));
      }
      for (const { snapshot } of [replicas[player.seat], player.view]) {
        expect(snapshot.contestPrize).toEqual({ kind: "jinnang", seat: 2, count: 7 });
        expect(snapshot.players[2]).toMatchObject({
          cash: 14000,
          jinnangHandCount: 7,
          jinnangHand: player === winner ? hand : [],
        });
        expect(snapshot.statistics!.seats[2].cards.bonus).toBe(7);
        expect(snapshot.jinnangDeckCount).toBe(0);
        expect(snapshot.jinnangDiscard).toEqual([]);
        expect(snapshot.winner).toBe(snapshot.players[0].id);
        expect(snapshot.round).toBe(9);
      }
    }
  } finally {
    await room.close();
  }
});

it.each(["本人", "托管"])("单机内存房由获奖席%s领奖后，下一轮交还首席", async (mode) => {
  const registry = new RoomRegistry(new MemoryRoomPersistence());
  const { engine, roomId, tokens } = await startThreeSeatRoom(registry);
  const connections = new SeatConnections(registry);
  try {
    prepareContestDuel(engine);
    pinDice(engine, "duel", [1, 2, 6]);
    engine.submitCommand({ type: "endDecision" });
    const winner = new HeadlessPlayer(roomId, 2);
    await connectMemoryPlayer(winner, connections, tokens);
    const { cash, treasures } = winner.view.snapshot.players[2];
    const offer = winner.view.contestPrize!.candidates[2].treasures;
    if (mode === "本人") {
      expect(winner.act({ type: "selectContestPrize", index: 2 }).status).toBe("draft");
      expect(winner.act({ type: "confirm" }).status).toBe("submitted");
    } else {
      expect(winner.act({ type: "setAutoPilot", on: true }).status).toBe("submitted");
    }
    await winner.readUntil(eventFrame("roundStarted"), "领奖后开轮", 1000);
    const { snapshot } = winner.view;
    if (mode === "本人") {
      expect(snapshot.contestPrize).toEqual({ kind: "treasure", seat: 2, treasures: offer });
      expect(snapshot.players[2].treasures).toEqual([...treasures, ...offer]);
    } else {
      expect(snapshot.contestPrize).toEqual({ kind: "cash", seat: 2, cash: 1000 });
      expect(snapshot.players[2].cash).toBe(cash + 1000);
    }
    expect(snapshot.activeIndex).toBe(engine.roundAnchor);
    expect(snapshot.round).toBe(10);
  } finally {
    connections.dismissRoom(roomId, tokens[0]);
  }
});

function prepareOnslaught(g: GameEngine) {
  const user = g.roundAnchor;
  const foe = (user + 1) % 3;
  const last = (user + 2) % 3;
  armPhase(g, { turnPhase: "AwaitingDecision", activeIndex: last, round: 6, turnNumber: 18 });
  armFirstTrend(g, "猛攻时刻");
  setJinnangPiles(g, Array(16).fill("投石"), []);
  g.submitCommand({ type: "endDecision" });
  expect(
    g.gameEvents.filter((e) => e.kind === "trendChanged" || e.kind === "roundSkillDraftOpened"),
  ).toMatchObject([
    { kind: "trendChanged", trend: { name: "猛攻时刻", phase: "announced" } },
    { kind: "roundSkillDraftOpened" },
  ]);
  answerRoundSkillDraft(g);
  for (let i = 0; i < 2; i++) {
    armPhase(g, { turnPhase: "AwaitingDecision" });
    g.submitCommand({ type: "endDecision" });
  }
  const capital = g.players[foe].capitalIndex;
  // 出牌者站在敌都，火烧都城后方连续三城，再用冲车攻都。
  const [land, start, weak, far] = unownedRoute(
    g,
    4,
    ([, , , end]) => g.board.at(end.index + 1).index === capital,
  );
  grantProperty(g, user, start.propertyId, 1);
  grantProperty(g, foe, weak.propertyId, 1);
  setDefense(g, foe, weak.propertyId, 2);
  grantProperty(g, last, far.propertyId, 1);
  placePlayer(g, user, capital);
  giveJinnang(g, user, ["火烧连营", "冲车"]);
  giveJinnang(g, foe, []);
  giveJinnang(g, last, []);
  armPhase(g, { turnPhase: "AwaitingDecision" });
  armLanding(g, { kind: "PropertyAvailable", propertyId: land.propertyId });
  return { user, last, start: start.index, capital };
}

async function selectFirstCard(user: HeadlessPlayer, target: number) {
  await selectCardForTarget(user, 0);
  expect(user.act({ type: "toggleTarget", id: target }).status).toBe("draft");
}

async function playFire(players: HeadlessPlayer[], scenario: ReturnType<typeof prepareOnslaught>) {
  const { user, last, start } = scenario;
  expect(players[last].act({ type: "chooseLand", command: "endDecision" }).status).toBe(
    "submitted",
  );
  for (const p of players) {
    await p.readUntil(eventFrame("roundStarted"), "第 8 轮开赛");
    expect(p.view.snapshot.trendContest?.scores).toEqual([0, 0, 0]);
  }
  const actor = players[user];
  await selectFirstCard(actor, start);
  expect(actor.act({ type: "confirm" }).status).toBe("submitted");
  for (const p of players) {
    const batch = await p.readUntil(eventFrame("propertyDamaged"), "火烧连营逐城实扣");
    expect(batch.events.filter((e) => e.kind === "propertyDamaged")).toMatchObject([
      { seat: user, defenseLoss: 3 },
      { impact: "conquest", defenseLoss: 2 },
      { defenseLoss: 3 },
    ]);
    expect(
      batch.events
        .filter((e) => e.kind === "trendContestChanged")
        .map((e) => e.contest!.scores[user]),
    ).toEqual([2, 5]);
    expect(p.view.snapshot.trendContest?.scores).toEqual(
      players.map((p) => (p.seat === user ? 5 : 0)),
    );
  }
  return actor;
}

it("单机内存双工与真实联机逐席计入两座敌城，冲车打都城后丢回执，重启重发只计一次", async () => {
  const registry = new RoomRegistry(new MemoryRoomPersistence());
  const { engine, roomId, tokens } = await startThreeSeatRoom(registry);
  const connections = new SeatConnections(registry);
  const local = tokens.map((_, seat) => new HeadlessPlayer(roomId, seat));
  try {
    const scenario = prepareOnslaught(engine);
    for (const p of local) await connectMemoryPlayer(p, connections, tokens);
    await playFire(local, scenario);
  } finally {
    connections.dismissRoom(roomId, tokens[0]);
  }

  const room = await openHeadlessTestRoom([], prepareOnslaught);
  try {
    const players = [0, 1, 2].map((seat) => new HeadlessPlayer(room.id, seat));
    const wires = await Promise.all(players.map(room.connect));
    const actor = await playFire(players, room.scenario!);
    await selectFirstCard(actor, room.scenario!.capital);
    const saved = await loseAcceptedReceipt(room, wires, () => actor.act({ type: "confirm" }));
    room.restart();
    await Promise.all(players.map(room.connect));
    expect(await actor.readUntil(isReceipt, "原操作重发")).toEqual(saved);
    for (const p of players) {
      expect(p.view.snapshot.trendContest).toMatchObject({
        name: "猛攻时刻",
        phase: "active",
        startRound: 8,
        endRound: 9,
        scores: players.map((p) => (p === actor ? 14 : 0)),
      });
      expect(p.view.snapshot.jinnangDiscard).toEqual(["火烧连营", "冲车"]);
    }
  } finally {
    await room.close();
  }
});
