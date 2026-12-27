import { afterEach, expect, it } from "bun:test";
import type { GameEngine } from "@dafung/core/engine/authority";
import {
  armFirstTrend,
  armPhase,
  giveJinnang,
  grantProperty,
  pinDice,
  placePlayer,
} from "@dafung/core/engine/planter";
import { AUTO_ROLL_DELAY_MS } from "@dafung/core/engine/timings";
import {
  submissionMsg,
  type ServerMsg,
  type SubmissionResultMsg,
} from "@dafung/core/protocol/wire";
import { HeadlessPlayer } from "../../scripts/headless-player";
import { projectMcpSeatDecision, projectMcpSeatView } from "../../scripts/mcp/seat-decision";
import { unownedRoute } from "../city-route";
import { openHeadlessTestRoom, type TestRoom, eventFrame, isReceipt } from "./headless-player-room";

const openRooms: TestRoom[] = [];
afterEach(async () => {
  for (const room of openRooms.splice(0)) await room.close();
});

async function connectThreeSeats(room: TestRoom) {
  const shu = new HeadlessPlayer(room.id, 0);
  const wu = new HeadlessPlayer(room.id, 1);
  const wei = new HeadlessPlayer(room.id, 2);
  const weiWire = await room.connect(wei);
  await Promise.all([shu, wu].map(room.connect));
  return { shu, wu, wei, weiWire };
}

const answered = eventFrame("reactionAnswered");

function startCardContest(game: GameEngine) {
  // 测试房固定由吴首动，蜀是末席。
  armPhase(game, { activeIndex: 0, round: 7, turnNumber: 21, turnPhase: "AwaitingDecision" });
  armFirstTrend(game, "奇谋百出");
  game.submitCommand({ type: "endDecision" });
  armPhase(game, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
}

async function playLevy(player: HeadlessPlayer, ...others: HeadlessPlayer[]) {
  expect(player.act({ type: "selectCard", handIndex: 0 })).toEqual({ status: "draft" });
  expect(player.act({ type: "confirm" })).toEqual({ status: "submitted" });
  await Promise.all(
    [player, ...others].map((peer) => peer.readUntil(eventFrame("reactionOpened"), "横征暴敛开窗")),
  );
}

it("多人识破只扣选中的一张，反识破恢复收支，奇谋百出只给实际出牌者计分", async () => {
  const twoCounters = ["识破诡计", "火烧连营", "识破诡计"];
  const room = await openHeadlessTestRoom([], (game) => {
    startCardContest(game);
    giveJinnang(game, 0, ["横征暴敛", ...twoCounters]);
    giveJinnang(game, 1, twoCounters);
    giveJinnang(game, 2, twoCounters);
  });
  openRooms.push(room);
  const { shu, wu, wei, weiWire } = await connectThreeSeats(room);

  await playLevy(shu, wu, wei);
  expect(shu.view.reaction).toMatchObject({ playable: [], canRespond: false });
  expect(shu.view.decisionOptions).toBeUndefined();
  expect(shu.view.snapshot.pendingReaction?.view).toMatchObject({ queriedBySeat: [] });
  expect(wu.view.snapshot.pendingReaction?.view).toMatchObject({ queriedBySeat: [1] });
  expect(wu.view.reaction).toMatchObject({
    playable: [
      { cardId: "识破诡计", handIndex: 0 },
      { cardId: "识破诡计", handIndex: 2 },
    ],
  });
  const rootSeq = wu.view.reaction?.seq;
  const rootDeadline = room.now() + 1000;
  expect(wu.view.reaction?.deadlineAt).toBe(rootDeadline);
  expect(wei.view.reaction?.deadlineAt).toBe(rootDeadline);
  const cash = wu.view.snapshot.players.map((player) => player.cash);
  const submission = {
    roomId: room.id,
    seat: 2,
    submissionId: "魏先交右侧识破",
    decisionPoint: wei.view.decisionPoint!,
    cmd: {
      type: "respondReaction",
      seat: 2,
      use: true,
      cardId: "识破诡计",
      handIndex: 2,
    },
  } as const;
  const receiptFor = (id: string) => (message: ServerMsg) =>
    message.type === "submissionResult" && message.submissionId === id;
  weiWire.sendRaw(
    submissionMsg({
      ...submission,
      submissionId: "错位置",
      cmd: { ...submission.cmd, handIndex: 1 },
    }),
  );
  expect(await wei.readUntil(receiptFor("错位置"), "非法手牌位置回执")).toMatchObject({
    outcome: "rejected",
    reasonCode: "invalidCandidate",
  });
  expect(wei.view.decisionPoint).toBe(submission.decisionPoint);
  const legacyCmd = { ...submission.cmd, target: { kind: "seat", id: 1 } };
  weiWire.sendRaw(submissionMsg({ ...submission, submissionId: "旧选份字段", cmd: legacyCmd }));
  await wei.readUntil((message) => message.type === "error", "旧选份命令被协议拒绝");
  expect(wei.view.decisionPoint).toBe(submission.decisionPoint);
  const firstPlay = submissionMsg(submission);
  weiWire.sendRaw(firstPlay);
  const firstReceipt = await weiWire.waitFor(
    receiptFor(submission.submissionId),
    "魏的首次回执",
    5000,
  );
  expect(firstReceipt).toMatchObject({ outcome: "accepted" });
  expect(firstReceipt).not.toHaveProperty("logOffset");
  await wei.readUntil(answered, "魏收到自己的应答");
  expect(wei.view.snapshot.trendContest).toMatchObject({ scores: [1, 0, 0], scoredCards: [] });
  expect(wei.view.decisionPoint).toBeNull();
  expect(wei.view.reaction).toMatchObject({
    answered: true,
    canRespond: false,
    deadlineAt: rootDeadline,
  });
  expect(wei.view.snapshot.pendingReaction?.answers).toMatchObject([
    { seat: 2, use: true, handIndex: 2 },
  ]);
  expect(wei.view.snapshot.players[2].jinnangHand).toEqual(twoCounters);

  await room.advance(125);
  await room.connect(wu);
  expect(wu.view.reaction?.deadlineAt).toBe(rootDeadline);
  expect(wu.view.snapshot.pendingReaction?.answers).toEqual([]);
  expect(JSON.stringify(wu.view.snapshot.log)).not.toMatch(
    /respondReaction|reactionRespond|queried/,
  );
  expect(wu.act({ type: "selectCard", handIndex: 2 })).toEqual({ status: "draft" });
  expect(wu.view.reaction).toMatchObject({ selectedCard: { handIndex: 2 }, canConfirm: true });
  expect(wu.view.snapshot.players[1].jinnangHand).toEqual(twoCounters);
  expect(wu.act({ type: "confirm" })).toEqual({ status: "submitted" });
  const [publicClose, ownClose] = await Promise.all([
    shu.readUntil(answered, "蜀收到吴的应答与反识破"),
    wu.readUntil(answered, "吴收窗并扣右侧牌"),
    wei.readUntil(answered, "魏收窗并保留牌序"),
  ]);
  expect(publicClose.events.find((event) => event.kind === "reactionAnswered")).toMatchObject({
    spentCards: [{ seat: 1, cardId: "识破诡计" }],
  });
  expect(publicClose.events.find((event) => event.kind === "reactionAnswered")).not.toHaveProperty(
    "handIndex",
  );
  expect(JSON.stringify(publicClose.events)).not.toContain("handIndex");
  expect(publicClose.events.find((event) => event.kind === "trendContestChanged")).toMatchObject({
    contest: { scores: [1, 1, 0], scoredCards: [] },
  });
  expect(ownClose.events.find((event) => event.kind === "reactionAnswered")).toMatchObject({
    handIndex: 2,
    spentCards: [{ seat: 1, cardId: "识破诡计", handIndex: 2 }],
  });

  expect(wu.view.snapshot.players[1].jinnangHand).toEqual(["识破诡计", "火烧连营"]);
  expect(shu.view.snapshot.players[1]).toMatchObject({ jinnangHand: [], jinnangHandCount: 2 });
  expect(wei.view.snapshot.players[2].jinnangHand).toEqual(twoCounters);
  for (const peer of [shu, wei]) {
    expect(peer.view.snapshot.players.map((player) => player.cash)).toEqual(cash);
    expect(peer.view.reaction?.seq).not.toBe(rootSeq);
  }
  expect(shu.view.reaction).toMatchObject({ canRespond: true, deadlineAt: room.now() + 1000 });
  expect(wei.view.reaction).toMatchObject({ canRespond: false, deadlineAt: null });
  weiWire.sendRaw(firstPlay);
  expect(await wei.readUntil(receiptFor(submission.submissionId), "原应答的重发回执")).toEqual(
    firstReceipt,
  );
  expect(wei.view.decisionPoint).toBeNull();

  expect(shu.act({ type: "selectCard", handIndex: 2 })).toEqual({ status: "draft" });
  expect(shu.act({ type: "confirm" })).toEqual({ status: "submitted" });
  const continued = await Promise.all(
    [shu, wu, wei].map((peer) => peer.readUntil(answered, "蜀反识破")),
  );
  const scores = [2, 1, 0];
  expect(shu.view.snapshot.trendContest).toMatchObject({
    scores,
    scoredCards: [
      { seat: 0, cardId: "横征暴敛" },
      { seat: 0, cardId: "识破诡计" },
    ],
  });
  expect(wu.view.snapshot.trendContest).toMatchObject({
    scores,
    scoredCards: [{ seat: 1, cardId: "识破诡计" }],
  });
  for (const frame of continued) {
    expect(frame.events).toContainEqual(
      expect.objectContaining({
        kind: "jinnangVoided",
        seat: 0,
        cardId: "识破诡计",
        result: { kind: "counter", userSeat: 1 },
      }),
    );
  }
  expect(shu.view.snapshot.players[0].jinnangHand).toEqual(["识破诡计", "火烧连营"]);
  expect(wu.view.reaction).toMatchObject({ canRespond: true });
  expect(wei.view.reaction).toMatchObject({ canRespond: false });
  wei.close();
  await weiWire.waitClosed(1000);
  expect(wu.act({ type: "pass" })).toEqual({ status: "submitted" });
  await Promise.all(
    [shu, wu].map((peer) => peer.readUntil(eventFrame("jinnangRestored"), "反识破恢复横征暴敛")),
  );
  await Promise.all(
    [shu, wu].map((peer) =>
      peer.readUntil(
        (message) =>
          message.type === "snapshot" &&
          message.log.some(({ detail }) => detail.startsWith("jinnangLevy ")),
        "横征暴敛结算战报",
      ),
    ),
  );
  await room.connect(wei);
  expect(wei.view.snapshot.trendContest).toMatchObject({ scores, scoredCards: [] });
  const [shuRulings, wuRulings, weiRulings] = [shu, wu, wei].map((peer) =>
    peer.queries.warReport.filter(({ brief }) => brief.includes("恢复生效")),
  );
  expect(shuRulings).toEqual([
    expect.objectContaining({ player: "蜀", brief: "蜀所用的【横征暴敛】恢复生效" }),
  ]);
  expect(wuRulings).toEqual(shuRulings);
  expect(weiRulings).toEqual(shuRulings);
  for (const peer of [shu, wu, wei]) {
    expect(JSON.stringify(peer.view.snapshot.log)).not.toMatch(
      /respondReaction|reactionRespond|reactionCounterReturn|queried/,
    );
    expect(
      peer.queries.warReport
        .filter(({ brief }) => brief.includes("打出【识破诡计】,应对"))
        .map(({ player }) => player),
    ).toEqual(["吴", "蜀"]);
    expect(peer.view.snapshot.players.map((player) => player.cash)).toEqual([
      cash[0] + 40,
      cash[1] - 20,
      cash[2] - 20,
    ]);
    expect(peer.view.snapshot.pendingDebt).toBeNull();
    expect(peer.view.snapshot.turnPhase).toBe("AwaitingJinnang");
    expect(peer.view.reaction).toBeNull();
  }
});

it("兵粮寸断被识破仍各得一分，次轮归座重发识破时各席只收自己的计分牌名", async () => {
  const room = await openHeadlessTestRoom([], (game) => {
    startCardContest(game);
    giveJinnang(game, 0, ["兵粮寸断"]);
    giveJinnang(game, 2, ["识破诡计", "净化"]);
    const [start] = unownedRoute(game, 2);
    placePlayer(game, 0, start.index);
    pinDice(game, "march", [1]);
  });
  openRooms.push(room);
  const { shu, wu, wei, weiWire } = await connectThreeSeats(room);
  const peers = [shu, wu, wei];
  expect(shu.act({ type: "selectCard", handIndex: 0 }).status).toBe("draft");
  expect(shu.act({ type: "confirm" }).status).toBe("submitted");
  await shu.readUntil(eventFrame("jinnangTargetStepChanged"), "选择目标");
  expect(shu.act({ type: "toggleTarget", id: 2 }).status).toBe("draft");
  expect(shu.view.snapshot.trendContest?.scores).toEqual([0, 0, 0]);
  expect(shu.act({ type: "confirm" }).status).toBe("submitted");
  await wei.readUntil(eventFrame("reactionOpened"), "魏收到兵粮寸断");
  const counter = submissionMsg({
    roomId: room.id,
    seat: 2,
    submissionId: "魏识破兵粮寸断",
    decisionPoint: wei.view.decisionPoint!,
    cmd: { type: "respondReaction", seat: 2, use: true, cardId: "识破诡计", handIndex: 0 },
  });
  weiWire.sendRaw(counter);
  const accepted = await wei.readUntil(isReceipt, "识破回执");
  expect(accepted.outcome).toBe("accepted");
  await shu.readUntil(eventFrame("jinnangVoided"), "兵粮寸断失效");
  expect(shu.view.snapshot.trendContest?.scores).toEqual([1, 0, 1]);
  await room.advance(AUTO_ROLL_DELAY_MS);
  await shu.readUntil(eventFrame("marchArrived"), "蜀到达无主城");
  expect(shu.act({ type: "chooseLand", command: "endDecision" }).status).toBe("submitted");
  await shu.readUntil(eventFrame("roundStarted"), "第九轮开始");
  room.restart();
  const wires = await Promise.all(peers.map(room.connect));
  wires[2].sendRaw(counter);
  expect(await wei.readUntil(isReceipt, "次轮重发原应答")).toEqual(accepted);
  const records = [[{ seat: 0, cardId: "兵粮寸断" }], [], [{ seat: 2, cardId: "识破诡计" }]];
  for (const peer of peers) {
    const { snapshot } = peer.view;
    expect(snapshot.round).toBe(9);
    expect(snapshot.trendContest).toMatchObject({
      scores: [1, 0, 1],
      scoredCards: records[peer.seat],
    });
    expect(snapshot.players[2].jinnangHand).toEqual(peer === wei ? ["净化"] : []);
    expect(snapshot.players[2].skipNextDraw).toBe(false);
  }
});

it.each([
  ["取消整张并保留既有燃烧", false],
  ["反识破恢复整张的扣防与续火", true],
] as const)("火烧连营%s，出牌者、应答者和旁观者按权威结果同步", async (_description, restore) => {
  const room = await openHeadlessTestRoom(["识破诡计"], (game) => {
    const [source, middle, own] = unownedRoute(game, 3);
    grantProperty(game, 1, source.propertyId, 1);
    grantProperty(game, 2, middle.propertyId, 1);
    grantProperty(game, 0, own.propertyId, 1);
    game.gainSkill(2, "huogong");
    placePlayer(game, 2, source.index);
    armPhase(game, { activeIndex: 2, turnPhase: "AwaitingJinnang" });
    const fire = { type: "useSkill", skillId: "huogong" } as const;
    expect(game.submitCommand(fire)).toBeUndefined();
    expect(game.submitCommand({ ...fire, targets: [source.index] })).toBeUndefined();
    armPhase(game, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
    giveJinnang(game, 0, restore ? ["火烧连营", "识破诡计"] : ["火烧连营"]);
    return [source, middle, own];
  });
  const [source, middle, own] = room.scenario!;
  openRooms.push(room);
  const shu = new HeadlessPlayer(room.id, 0);
  const wu = new HeadlessPlayer(room.id, 1);
  const peers = [shu, wu];
  await Promise.all(peers.map(room.connect));
  const holdings = (peer: HeadlessPlayer) =>
    [source, middle, own].map(({ propertyId: id }) => {
      const holding = peer.view.snapshot.players
        .flatMap(({ properties }) => properties)
        .find(({ propertyId }) => propertyId === id);
      if (holding === undefined) throw new Error(`场景缺少火烧连营的城池 ${id}`);
      return holding;
    });
  const before = holdings(wu);
  expect(before[0].burning).toMatchObject({ sourceSeat: 2, marks: 3 });
  expect(holdings(shu)).toEqual(before);

  expect(shu.act({ type: "selectCard", handIndex: 0 })).toEqual({ status: "draft" });
  expect(shu.act({ type: "confirm" })).toEqual({ status: "submitted" });
  let accepted = false;
  await shu.readUntil(
    (message) => {
      if (message.type === "submissionResult") {
        expect(message).toMatchObject({ outcome: "accepted" });
        accepted = true;
      }
      return accepted && shu.view.jinnang?.stage === "target";
    },
    "蜀进入火源选择",
    1_000,
  );
  expect(shu.act({ type: "toggleTarget", id: source.index })).toEqual({ status: "draft" });
  const wei = new HeadlessPlayer(room.id, 2);
  await room.connect(wei);
  peers.push(wei);
  expect(wei.view.snapshot.pendingJinnang).toBeNull();
  expect(wei.view.snapshot.pendingReaction).toBeNull();
  expect(shu.act({ type: "confirm" })).toEqual({ status: "submitted" });
  const targets = {
    kind: "city",
    ids: [source.index, middle.index, own.index],
    fireWall: { sourceTileIndex: source.index, ownerSeats: [1, 2, 0], ownTiles: [own.index] },
  };
  for (const peer of peers) {
    const frame = await peer.readUntil(eventFrame("reactionOpened"), "火烧开窗");
    const announcement = frame.events.find(({ kind }) => kind === "jinnangAnnounced");
    expect(announcement).toMatchObject({ fireWall: targets.fireWall, targetTiles: targets.ids });
    if (peer !== shu) expect(announcement).not.toHaveProperty("handIndex");
    expect(peer.view.snapshot.pendingReaction?.view).toMatchObject({
      targets,
      queriedBySeat: peer === wu ? [1] : [],
    });
    expect(holdings(peer)).toEqual(before);
  }
  expect(wu.act({ type: "confirm" })).toEqual({ status: "submitted" });

  if (restore) {
    await Promise.all(peers.map((peer) => peer.readUntil(answered, "吴扣牌并开反识破窗")));
    expect(shu.view.snapshot.pendingReaction?.view).toMatchObject({
      userSeat: 1,
      counter: { rootCardId: "火烧连营", rootUserSeat: 0, negatesRoot: true },
    });
    await room.connect(wei);
    for (const peer of peers)
      expect(peer.view.snapshot.pendingReaction?.view).toMatchObject({
        targets,
        queriedBySeat: peer === shu ? [0] : [],
      });
    expect(holdings(shu)).toEqual(before);
    expect(shu.act({ type: "confirm" })).toEqual({ status: "submitted" });
  }
  const frames = await Promise.all(
    peers.map((peer) =>
      peer.readUntil(eventFrame(restore ? "jinnangRestored" : "jinnangVoided"), "火烧结算"),
    ),
  );
  for (const [index, frame] of frames.entries()) {
    const peer = peers[index];
    expect(frame.events).toContainEqual(
      expect.objectContaining(
        restore
          ? {
              kind: "jinnangVoided",
              seat: 0,
              cardId: "识破诡计",
              result: { kind: "counter", userSeat: 1 },
            }
          : {
              kind: "jinnangVoided",
              seat: 1,
              cardId: "火烧连营",
              result: { kind: "whole", userSeat: 0, verdict: "voided" },
            },
      ),
    );
    expect(frame.events.filter((event) => event.kind === "propertyDamaged")).toHaveLength(
      restore ? 3 : 0,
    );
    if (restore) {
      expect(holdings(peer).map(({ defense }) => defense)).toEqual(
        before.map(({ defense }) => defense - 3),
      );
      expect(holdings(peer).map(({ burning }) => burning?.sourceSeat)).toEqual([0, 0, 0]);
    } else {
      expect(holdings(peer)).toEqual(before);
    }
    expect(peer.view.snapshot.players.map(({ jinnangHandCount }) => jinnangHandCount)).toEqual([
      0, 0, 0,
    ]);
    expect(peer.view.snapshot.turnPhase).toBe("Roll");
    expect(peer.view.snapshot.pendingDebt).toBeNull();
  }
});

it("魏选后面的己城，吴放行后才在该城公开拦检并扣魏选定的一张牌", async () => {
  const cards = ["半路杀出", "火烧连营", "半路杀出"];
  const room = await openHeadlessTestRoom([], (game) => {
    startCardContest(game);
    const [start, first, middle, last, destination] = unownedRoute(game, 5);
    placePlayer(game, 0, start.index);
    for (const city of [first, last, destination]) grantProperty(game, 2, city.propertyId, 1);
    grantProperty(game, 1, middle.propertyId, 1);
    giveJinnang(game, 1, ["半路杀出"]);
    giveJinnang(game, 2, cards);
    game.gainSkill(2, "shengougolei");
    pinDice(game, "march", [4]);
    return { first, middle, last };
  });
  openRooms.push(room);
  const { first, middle, last } = room.scenario!;
  const { shu, wu, wei } = await connectThreeSeats(room);
  const peers = [shu, wu, wei];
  const cash = wei.view.snapshot.players[2].cash;
  expect(shu.act({ type: "pass" })).toEqual({ status: "submitted" });
  await shu.readUntil(eventFrame("jinnangPhaseResumed"), "蜀结束出牌");
  await room.advance(AUTO_ROLL_DELAY_MS);
  await Promise.all(peers.map((peer) => peer.readUntil(eventFrame("reactionOpened"), "魏先拦检")));
  const decision = () => projectMcpSeatDecision({ view: projectMcpSeatView(wei.view) });
  expect(decision()).toMatchObject({
    decision: {
      marchTargets: [first.index, last.index],
      selectedMarchTarget: null,
      selectedHandIndex: 0,
      canCancel: true,
      canConfirm: false,
    },
  });
  expect(wei.act({ type: "confirm" }).status).toBe("unavailable");
  expect(wei.act({ type: "toggleTarget", id: first.index }).status).toBe("draft");
  expect(wei.act({ type: "toggleTarget", id: last.index }).status).toBe("draft");
  expect(wei.act({ type: "toggleTarget", id: middle.index }).status).toBe("unavailable");
  expect(wei.act({ type: "selectCard", handIndex: 2 }).status).toBe("draft");
  const deadlineAt = room.now() + 1000;
  await room.advance(125);
  await room.connect(wei);
  expect(decision()).toMatchObject({
    decision: {
      selectedHandIndex: 2,
      selectedMarchTarget: last.index,
      canClearMarchTarget: true,
      canConfirm: true,
      deadlineAt,
    },
  });
  expect(wei.act({ type: "confirm" })).toEqual({ status: "submitted" });
  const frames = await Promise.all(peers.map((peer) => peer.readUntil(answered, "轮到吴拦检")));
  expect(wu.view.reaction).toMatchObject({ marchTargets: [middle.index] });
  expect(wei.view.decisionPoint).toBeNull();
  for (const [i, peer] of peers.entries()) {
    expect(peer.view.snapshot.trendContest?.scores).toEqual([0, 0, 0]);
    expect(peer.view.snapshot.marchTargetTileIndex).toBe(peer === wei ? last.index : null);
    expect(peer.view.snapshot.players[2]).toMatchObject({ cash: cash + 20, jinnangHandCount: 3 });
    const answer = frames[i].events.find((event) => event.kind === "reactionAnswered");
    expect(answer).toMatchObject({ spentCards: [] });
    if (peer !== wei) {
      expect(answer).not.toHaveProperty("use");
      expect(answer).not.toHaveProperty("handIndex");
      expect(JSON.stringify(frames[i])).not.toContain("targetTileIndex");
    }
  }
  room.restart();
  await Promise.all(peers.map(room.connect));
  for (const peer of peers) {
    expect(projectMcpSeatView(peer.view).snapshot.marchTargetTileIndex).toBe(
      peer === wei ? last.index : null,
    );
    expect(JSON.stringify(peer.view.snapshot.log)).not.toMatch(
      /targetTileIndex|reactionRespond|reactionAmbushStop/,
    );
  }
  expect(wei.view.snapshot.players[2].jinnangHand).toEqual(cards);
  expect(wu.act({ type: "pass" })).toEqual({ status: "submitted" });
  for (const peer of peers) {
    const { events } = await peer.readUntil(eventFrame("marchArrived"), "蜀在魏选择的城止步");
    const arrival = events.find((event) => event.kind === "marchArrived")!;
    expect(arrival.tileIndex).toBe(last.index);
    expect(arrival.interceptedBy).toEqual({
      seat: 2,
      cardId: "半路杀出",
      ...(peer === wei ? { handIndex: 2 } : {}),
    });
    expect(peer.view.snapshot.marchTargetTileIndex).toBeNull();
    expect(peer.view.snapshot.trendContest).toMatchObject({
      scores: [0, 0, 1],
      scoredCards: peer === wei ? [{ seat: 2, cardId: "半路杀出" }] : [],
    });
    expect(peer.view.snapshot.players[2]).toMatchObject({ cash: cash + 20, jinnangHandCount: 2 });
    expect(peer.view.snapshot.players[0].position).toBe(last.index);
  }
  expect(wei.view.snapshot.players[2].jinnangHand).toEqual(["半路杀出", "火烧连营"]);
});

it("拦检沿用按张应答，行人直接停在拦检城", async () => {
  const room = await openHeadlessTestRoom(["半路杀出", "火烧连营", "半路杀出"], (game) => {
    const [start, , checkpoint] = unownedRoute(game, 4);
    placePlayer(game, 0, start.index);
    grantProperty(game, 1, checkpoint.propertyId, 2);
    pinDice(game, "march", [3]);
    return checkpoint;
  });
  const checkpoint = room.scenario!;
  openRooms.push(room);
  const shu = new HeadlessPlayer(room.id, 0);
  const wu = new HeadlessPlayer(room.id, 1);
  await Promise.all([shu, wu].map(room.connect));

  expect(shu.act({ type: "pass" })).toEqual({ status: "submitted" });
  await shu.readUntil(eventFrame("jinnangPhaseResumed"), "蜀结束出牌");
  await room.advance(AUTO_ROLL_DELAY_MS);
  await wu.readUntil(eventFrame("reactionOpened"), `吴收到${checkpoint.name}拦检窗`);
  expect(wu.view.reaction).toMatchObject({
    kind: "march",
    marchTargets: [checkpoint.index],
    selectedCard: { handIndex: 0 },
    selectedMarchTarget: checkpoint.index,
    canClearMarchTarget: false,
    canConfirm: true,
  });
  expect(wu.act({ type: "selectCard", handIndex: 0 })).toEqual({ status: "draft" });
  expect(wu.view.reaction).toMatchObject({ selectedMarchTarget: null, canConfirm: false });
  expect(wu.act({ type: "selectCard", handIndex: 2 })).toEqual({ status: "draft" });
  expect(wu.view.reaction?.selectedMarchTarget).toBe(checkpoint.index);
  expect(wu.act({ type: "confirm" })).toEqual({ status: "submitted" });
  const arrivals = await Promise.all(
    [shu, wu].map((peer) => peer.readUntil(eventFrame("marchArrived"), `蜀止步${checkpoint.name}`)),
  );
  for (const { events } of arrivals) {
    expect(events).toContainEqual(
      expect.objectContaining({
        kind: "marchArrived",
        tileIndex: checkpoint.index,
        interceptedBy: expect.objectContaining({ seat: 1, cardId: "半路杀出" }),
      }),
    );
    expect(events.some(({ kind }) => kind === "duelResolved")).toBe(false);
  }
  expect(wu.view.snapshot.players[1].jinnangHand).toEqual(["半路杀出", "火烧连营"]);
  expect(shu.view.snapshot.players[0].position).toBe(checkpoint.index);
});

it("本回合不再询问只为本席逐窗提交普通不出，下一回合恢复询问", async () => {
  const room = await openHeadlessTestRoom(["横征暴敛", "识破诡计"], (game) => {
    giveJinnang(game, 0, ["横征暴敛", "横征暴敛"]);
    giveJinnang(game, 2, ["识破诡计"]);
    const [start] = unownedRoute(game, 2);
    placePlayer(game, 0, start.index);
    pinDice(game, "march", [1]);
  });
  openRooms.push(room);
  const { shu, wu, wei, weiWire } = await connectThreeSeats(room);

  await playLevy(shu, wu, wei);
  expect(wei.act({ type: "muteReactions" })).toEqual({ status: "submitted" });
  const firstReceipt = await weiWire.waitFor<SubmissionResultMsg>(
    isReceipt,
    "首窗普通不出回执",
    5000,
  );
  const first = await wei.readUntil(answered, "魏以不用应答首窗");
  expect(first.events.find((event) => event.kind === "reactionAnswered")).toMatchObject({
    seat: 2,
    use: false,
  });
  expect(wu.act({ type: "pass" })).toEqual({ status: "submitted" });
  await shu.readUntil(answered, "蜀恢复出牌");

  await playLevy(shu, wu, wei);
  const secondReceipt = await weiWire.waitFor<SubmissionResultMsg>(
    isReceipt,
    "后续窗普通不出回执",
    5000,
  );
  const second = await wei.readUntil(answered, "魏自动以不用应答续窗");
  expect(second.events.filter((event) => event.kind === "reactionAnswered")).toMatchObject([
    { seat: 2, use: false },
  ]);
  expect(wu.view.reaction).toMatchObject({ canRespond: true, muted: false });
  expect(wei.view.snapshot.players[2].jinnangHand).toEqual(["识破诡计"]);
  expect(wu.act({ type: "pass" })).toEqual({ status: "submitted" });
  await Promise.all([shu, wei].map((peer) => peer.readUntil(answered, "两席应答结束，蜀起摇")));
  expect(firstReceipt).toMatchObject({ outcome: "accepted" });
  expect(secondReceipt).toMatchObject({ outcome: "accepted" });
  expect(weiWire.frames.filter(isReceipt)).toEqual([firstReceipt, secondReceipt]);
  await room.advance(AUTO_ROLL_DELAY_MS);
  await shu.readUntil(eventFrame("marchArrived"), "蜀行军到达街亭");
  expect(shu.act({ type: "chooseLand", command: "endDecision" })).toEqual({ status: "submitted" });
  const peers = [shu, wu, wei];
  await Promise.all(
    peers.map((peer) => peer.readUntil(eventFrame("roundSkillDraftOpened"), "上轮结束")),
  );
  for (const peer of peers) {
    const first = peer.view.roundSkillDraft!.candidates[0];
    peer.act({ type: "selectRoundSkill", skillId: first.id });
    peer.act({ type: "confirm" });
    expect(await peer.readUntil(isReceipt, "轮首选技")).toMatchObject({ outcome: "accepted" });
  }
  await wu.readUntil(eventFrame("turnStarted"), "轮到吴行动");

  await playLevy(wu, shu, wei);
  expect(wei.view.reaction).toMatchObject({ canRespond: true, muted: false });
  expect(wei.act({ type: "pass" })).toEqual({ status: "submitted" });
  await wei.readUntil(answered, "魏自行应答新回合窗口");
});
