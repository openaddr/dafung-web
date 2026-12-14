import { afterEach, expect, it } from "bun:test";
import {
  armPhase,
  giveJinnang,
  grantProperty,
  pinDice,
  placePlayer,
} from "@dafung/core/engine/planter";
import { AUTO_ROLL_DELAY_MS } from "@dafung/core/engine/timings";
import {
  submissionMsg,
  type EventBatchMsg,
  type ServerMsg,
  type SubmissionResultMsg,
} from "@dafung/core/protocol/wire";
import { HeadlessPlayer } from "../../scripts/headless-player";
import { unownedRoute } from "../city-route";
import { openHeadlessTestRoom } from "./headless-player-room";

const openRooms: Awaited<ReturnType<typeof openHeadlessTestRoom>>[] = [];
afterEach(async () => {
  for (const room of openRooms.splice(0)) await room.close();
});

function eventFrame(kind: EventBatchMsg["events"][number]["kind"]) {
  return (message: ServerMsg): message is EventBatchMsg =>
    message.type === "events" && message.events.some((event) => event.kind === kind);
}

const answered = eventFrame("reactionAnswered");

async function playLevy(player: HeadlessPlayer, ...others: HeadlessPlayer[]) {
  expect(player.act({ type: "selectCard", handIndex: 0 })).toEqual({ status: "draft" });
  expect(player.act({ type: "confirm" })).toEqual({ status: "submitted" });
  await Promise.all(
    [player, ...others].map((peer) => peer.readUntil(eventFrame("reactionOpened"), "横征暴敛开窗")),
  );
}

it("整张识破按牌位和座次扣牌，反识破恢复收支并写入公开战报", async () => {
  const twoCounters = ["识破诡计", "火烧连营", "识破诡计"];
  const room = await openHeadlessTestRoom(twoCounters, (game) => {
    giveJinnang(game, 0, ["横征暴敛", ...twoCounters]);
    giveJinnang(game, 2, twoCounters);
  });
  openRooms.push(room);
  const shu = new HeadlessPlayer(room.id, 0);
  const wu = new HeadlessPlayer(room.id, 1);
  const wei = new HeadlessPlayer(room.id, 2);
  const weiWire = await room.socket(2);
  await Promise.all([
    shu.connect(await room.socket(0)),
    wu.connect(await room.socket(1)),
    wei.connect(weiWire),
  ]);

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
  await wu.connect(await room.socket(1));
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
  await wei.connect(await room.socket(2));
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
  await Promise.all(peers.map(async (peer) => peer.connect(await room.socket(peer.seat))));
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
  await wei.connect(await room.socket(2));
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
  expect(wu.act({ type: "selectCard", handIndex: 0 })).toEqual({ status: "draft" });
  expect(wu.act({ type: "confirm" })).toEqual({ status: "submitted" });

  if (restore) {
    await Promise.all(peers.map((peer) => peer.readUntil(answered, "吴扣牌并开反识破窗")));
    expect(shu.view.snapshot.pendingReaction?.view).toMatchObject({
      userSeat: 1,
      counter: { rootCardId: "火烧连营", rootUserSeat: 0, negatesRoot: true },
    });
    await wei.connect(await room.socket(2));
    for (const peer of peers)
      expect(peer.view.snapshot.pendingReaction?.view).toMatchObject({
        targets,
        queriedBySeat: peer === shu ? [0] : [],
      });
    expect(holdings(shu)).toEqual(before);
    expect(shu.act({ type: "selectCard", handIndex: 0 })).toEqual({ status: "draft" });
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
  await Promise.all([shu, wu].map(async (peer) => peer.connect(await room.socket(peer.seat))));

  expect(shu.act({ type: "pass" })).toEqual({ status: "submitted" });
  await shu.readUntil(eventFrame("jinnangPhaseResumed"), "蜀结束出牌");
  await room.advance(AUTO_ROLL_DELAY_MS);
  await wu.readUntil(eventFrame("reactionOpened"), `吴收到${checkpoint.name}拦检窗`);
  expect(wu.view.reaction).toMatchObject({ kind: "march", canRespond: true });
  expect(wu.act({ type: "selectCard", handIndex: 2 })).toEqual({ status: "draft" });
  expect(wu.act({ type: "confirm" })).toEqual({ status: "submitted" });
  const arrivals = await Promise.all(
    [shu, wu].map((peer) => peer.readUntil(eventFrame("marchArrived"), `蜀止步${checkpoint.name}`)),
  );
  for (const { events } of arrivals) {
    expect(events).toContainEqual(
      expect.objectContaining({
        kind: "marchArrived",
        tileIndex: checkpoint.index,
        interceptedBy: { seat: 1, cardId: "半路杀出" },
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
  const shu = new HeadlessPlayer(room.id, 0);
  const wu = new HeadlessPlayer(room.id, 1);
  const wei = new HeadlessPlayer(room.id, 2);
  const weiWire = await room.socket(2);
  await Promise.all([
    shu.connect(await room.socket(0)),
    wu.connect(await room.socket(1)),
    wei.connect(weiWire),
  ]);
  const receipt = (message: ServerMsg) => message.type === "submissionResult";

  await playLevy(shu, wu, wei);
  expect(wei.act({ type: "muteReactions" })).toEqual({ status: "submitted" });
  const firstReceipt = await weiWire.waitFor<SubmissionResultMsg>(
    receipt,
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
    receipt,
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
  expect(weiWire.frames.filter(receipt)).toEqual([firstReceipt, secondReceipt]);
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
    expect(await peer.readUntil(receipt, "轮首选技")).toMatchObject({ outcome: "accepted" });
  }
  await wu.readUntil(eventFrame("turnStarted"), "轮到吴行动");

  await playLevy(wu, shu, wei);
  expect(wei.view.reaction).toMatchObject({ canRespond: true, muted: false });
  expect(wei.act({ type: "pass" })).toEqual({ status: "submitted" });
  await wei.readUntil(answered, "魏自行应答新回合窗口");
});
