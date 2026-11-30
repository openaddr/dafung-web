import { afterEach, expect, it } from "bun:test";
import {
  armHero,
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
import { openHeadlessTestRoom } from "./headless-player-room";

const openRooms: Awaited<ReturnType<typeof openHeadlessTestRoom>>[] = [];
afterEach(async () => {
  for (const room of openRooms.splice(0)) await room.close();
});

function eventFrame(kind: EventBatchMsg["events"][number]["kind"]) {
  return (message: ServerMsg): message is EventBatchMsg =>
    message.type === "events" && message.events.some((event) => event.kind === kind);
}

function answerFrame(seat: number) {
  return (message: ServerMsg): message is EventBatchMsg =>
    message.type === "events" &&
    message.events.some((event) => event.kind === "reactionAnswered" && event.seat === seat);
}

async function playLevy(player: HeadlessPlayer, ...others: HeadlessPlayer[]) {
  expect(player.act({ type: "selectCard", handIndex: 0 })).toEqual({ status: "draft" });
  expect(player.act({ type: "confirm" })).toEqual({ status: "submitted" });
  await Promise.all(
    [player, ...others].map((peer) => peer.readUntil(eventFrame("reactionOpened"), "横征暴敛开窗")),
  );
}

it("整张识破与反识破只交牌位，同窗依座次扣牌并恢复横征暴敛全部收支", async () => {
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
  expect(shu.view.snapshot.pendingReaction?.view).toMatchObject({ queriedBySeat: [-1, -1] });
  expect(wu.view.snapshot.pendingReaction?.view).toMatchObject({ queriedBySeat: [1, -1] });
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
  const firstReceipt = await wei.readUntil(receiptFor(submission.submissionId), "魏的首次回执");
  expect(firstReceipt).toMatchObject({ outcome: "accepted" });
  const otherAnswer = await wu.readUntil(answerFrame(2), "吴收到魏的应答进度");
  expect(otherAnswer.events.find((event) => event.kind === "reactionAnswered")).not.toHaveProperty(
    "handIndex",
  );
  expect(wei.view.snapshot.pendingReaction?.answers).toMatchObject([
    { seat: 2, use: true, handIndex: 2 },
  ]);
  expect(wei.view.snapshot.players[2].jinnangHand).toEqual(twoCounters);

  await room.advance(125);
  await wu.connect(await room.socket(1));
  expect(wu.view.reaction?.deadlineAt).toBe(rootDeadline);
  expect(wu.view.snapshot.pendingReaction?.answers).toEqual([
    { seat: 2, use: true, cardId: "识破诡计" },
  ]);
  expect(wu.act({ type: "selectCard", handIndex: 2 })).toEqual({ status: "draft" });
  expect(wu.view.reaction).toMatchObject({ selectedCard: { handIndex: 2 }, canConfirm: true });
  expect(wu.view.snapshot.players[1].jinnangHand).toEqual(twoCounters);
  expect(wu.act({ type: "confirm" })).toEqual({ status: "submitted" });
  const [publicClose, ownClose] = await Promise.all([
    shu.readUntil(answerFrame(1), "蜀收到吴的应答与反识破"),
    wu.readUntil(answerFrame(1), "吴收窗并扣右侧牌"),
    wei.readUntil(answerFrame(1), "魏收窗并保留牌序"),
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
    [shu, wu, wei].map((peer) => peer.readUntil(answerFrame(0), "蜀反识破")),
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
  expect(wu.act({ type: "pass" })).toEqual({ status: "submitted" });
  await Promise.all(
    [shu, wu, wei].map((peer) =>
      peer.readUntil(eventFrame("jinnangRestored"), "反识破恢复横征暴敛"),
    ),
  );
  for (const peer of [shu, wu, wei]) {
    expect(peer.view.snapshot.players.map((player) => player.cash)).toEqual([
      cash[0] + 400,
      cash[1] - 200,
      cash[2] - 200,
    ]);
    expect(peer.view.snapshot.pendingDebt).toBeNull();
    expect(peer.view.snapshot.turnPhase).toBe("AwaitingJinnang");
    expect(peer.view.reaction).toBeNull();
  }
});

it.each([
  ["取消整张并保留既有燃烧", false],
  ["反识破恢复整张的扣防与续火", true],
] as const)("火烧连营%s，两席按权威结果同步", async (_description, restore) => {
  const room = await openHeadlessTestRoom(["识破诡计"], (game) => {
    grantProperty(game, 1, "prop-jinyang", 1);
    grantProperty(game, 0, "prop-liaodong", 1);
    armHero(game, 2, "zhouyu", ["huogong"]);
    placePlayer(game, 2, 1);
    armPhase(game, { activeIndex: 2, turnPhase: "AwaitingJinnang" });
    const fire = { type: "useHeroSkill", heroId: "zhouyu", skillId: "huogong" } as const;
    expect(game.submitCommand(fire)).toBeUndefined();
    expect(game.submitCommand({ ...fire, targets: [1] })).toBeUndefined();
    armPhase(game, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
    giveJinnang(game, 0, restore ? ["火烧连营", "识破诡计"] : ["火烧连营"]);
  });
  openRooms.push(room);
  const shu = new HeadlessPlayer(room.id, 0);
  const wu = new HeadlessPlayer(room.id, 1);
  const peers = [shu, wu];
  await Promise.all(peers.map(async (peer) => peer.connect(await room.socket(peer.seat))));
  const holdings = (peer: HeadlessPlayer) =>
    ["prop-jinyang", "prop-youzhou", "prop-liaodong"].map((id) => {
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
  expect(shu.act({ type: "toggleTarget", id: 1 })).toEqual({ status: "draft" });
  expect(shu.act({ type: "confirm" })).toEqual({ status: "submitted" });
  await Promise.all(peers.map((peer) => peer.readUntil(eventFrame("reactionOpened"), "火烧开窗")));
  expect(wu.view.snapshot.pendingReaction?.view).toMatchObject({
    targets: { kind: "city", ids: [1, 2, 3] },
  });
  expect(wu.act({ type: "selectCard", handIndex: 0 })).toEqual({ status: "draft" });
  expect(wu.act({ type: "confirm" })).toEqual({ status: "submitted" });

  if (restore) {
    await Promise.all(peers.map((peer) => peer.readUntil(answerFrame(1), "吴扣牌并开反识破窗")));
    expect(shu.view.snapshot.pendingReaction?.view).toMatchObject({
      userSeat: 1,
      counter: { rootCardId: "火烧连营", rootUserSeat: 0, negatesRoot: true },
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
        before.map(({ defense }) => defense - 8),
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

it("行动席在反识破窗遣散名将后仍能应答，原截止时间保留", async () => {
  const room = await openHeadlessTestRoom(["识破诡计"], (game) => {
    giveJinnang(game, 0, ["横征暴敛", "识破诡计"]);
    giveJinnang(game, 2, ["识破诡计"]);
    armHero(game, 0, "zhouyu", ["yingzi"]);
  });
  openRooms.push(room);
  const actor = new HeadlessPlayer(room.id, 0);
  const wu = new HeadlessPlayer(room.id, 1);
  const wei = new HeadlessPlayer(room.id, 2);
  const actorWire = await room.socket(0);
  await Promise.all([
    actor.connect(actorWire),
    wu.connect(await room.socket(1)),
    wei.connect(await room.socket(2)),
  ]);

  await playLevy(actor, wu, wei);
  expect(wei.act({ type: "pass" })).toEqual({ status: "submitted" });
  await wu.readUntil(answerFrame(2), "魏不用识破横征暴敛");
  expect(wu.act({ type: "selectCard", handIndex: 0 })).toEqual({ status: "draft" });
  expect(wu.act({ type: "confirm" })).toEqual({ status: "submitted" });
  const [opened] = await Promise.all(
    [actor, wei].map((player) => player.readUntil(eventFrame("reactionOpened"), "反识破窗")),
  );
  const actorPoint = actor.view.decisionPoint;
  const timing = opened.reactionTiming;
  if (actorPoint === null || timing === undefined) throw new Error("反识破窗缺少受问席授权或期限");
  expect(wei.view.decisionPoint).toBeNull();
  await room.advance(125);

  const isDismissalReceipt = (message: ServerMsg): message is SubmissionResultMsg =>
    message.type === "submissionResult" && message.requestId === 2;
  expect(actor.act({ type: "selectHeroToDismiss", heroId: "zhouyu" })).toEqual({ status: "draft" });
  expect(actor.act({ type: "confirmHeroDismissal" })).toEqual({ status: "submitted" });
  const original = await actor.readUntil(isDismissalReceipt, "周瑜遣散回执");
  expect(original.outcome).toBe("accepted");
  const [dismissed, witnessed] = await Promise.all(
    [actor, wei].map((player) => player.readUntil(eventFrame("heroDismissed"), "周瑜遣散事件")),
  );
  expect(dismissed.reactionTiming).toEqual({
    seq: timing.seq,
    remainingMs: timing.remainingMs - 125,
  });
  expect(witnessed.reactionTiming).toBeUndefined();
  expect(actor.view.snapshot.players[0].heroes).toEqual([]);
  expect(actor.view.reaction).toMatchObject({ canRespond: true, answered: false });
  const currentActorPoint = actor.view.decisionPoint;
  expect(wei.view.decisionPoint).toBeNull();
  expect(actor.act({ type: "selectCard", handIndex: 0 }, currentActorPoint)).toEqual({
    status: "draft",
  });
  expect(actor.act({ type: "confirm" })).toEqual({ status: "submitted" });
  await actor.readUntil(answerFrame(0), "遣散后仍能反识破");
  expect(actor.view.snapshot.players[0].jinnangHand).toEqual([]);

  actorWire.sendRaw(
    submissionMsg(
      {
        roomId: room.id,
        seat: 0,
        decisionPoint: actorPoint,
        submissionId: original.submissionId,
        cmd: { type: "dismissHero", heroId: "zhouyu" },
      },
      original.requestId,
    ),
  );
  expect(await actor.readUntil(isDismissalReceipt, "原遣散回执重发")).toEqual(original);
});

it("拦检沿用按张应答，行人直接停在拦检城", async () => {
  const room = await openHeadlessTestRoom(["半路杀出", "火烧连营", "半路杀出"], (game) => {
    placePlayer(game, 0, 13);
    grantProperty(game, 1, "prop-xianyang", 2);
    pinDice(game, "march", [3]);
  });
  openRooms.push(room);
  const shu = new HeadlessPlayer(room.id, 0);
  const wu = new HeadlessPlayer(room.id, 1);
  await Promise.all([shu, wu].map(async (peer) => peer.connect(await room.socket(peer.seat))));

  expect(shu.act({ type: "pass" })).toEqual({ status: "submitted" });
  await shu.readUntil(eventFrame("jinnangPhaseResumed"), "蜀结束出牌");
  await room.advance(AUTO_ROLL_DELAY_MS);
  await wu.readUntil(eventFrame("reactionOpened"), "吴收到咸阳拦检窗");
  expect(wu.view.reaction).toMatchObject({ kind: "march", canRespond: true });
  expect(wu.act({ type: "selectCard", handIndex: 2 })).toEqual({ status: "draft" });
  expect(wu.act({ type: "confirm" })).toEqual({ status: "submitted" });
  const arrivals = await Promise.all(
    [shu, wu].map((peer) => peer.readUntil(eventFrame("marchArrived"), "蜀止步咸阳")),
  );
  for (const { events } of arrivals) {
    expect(events).toContainEqual(
      expect.objectContaining({
        kind: "marchArrived",
        tileIndex: 15,
        interceptedBy: { seat: 1, cardId: "半路杀出" },
      }),
    );
    expect(events.some(({ kind }) => kind === "duelResolved")).toBe(false);
  }
  expect(wu.view.snapshot.players[1].jinnangHand).toEqual(["半路杀出", "火烧连营"]);
  expect(shu.view.snapshot.players[0].position).toBe(15);
});

it("本回合不再询问只为本席逐窗提交普通不出，下一回合恢复询问", async () => {
  const room = await openHeadlessTestRoom(["横征暴敛", "识破诡计"], (game) => {
    giveJinnang(game, 0, ["横征暴敛", "横征暴敛"]);
    giveJinnang(game, 2, ["识破诡计"]);
    placePlayer(game, 0, 13);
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
  const [first, firstReceipt] = await Promise.all([
    wu.readUntil(answerFrame(2), "魏以不用应答首窗"),
    wei.readUntil(receipt, "首窗普通不出回执"),
  ]);
  expect(first.events.find((event) => event.kind === "reactionAnswered")).toMatchObject({
    seat: 2,
    use: false,
  });
  expect(wu.act({ type: "pass" })).toEqual({ status: "submitted" });
  await shu.readUntil(answerFrame(1), "蜀恢复出牌");

  await playLevy(shu, wu, wei);
  const [second, secondReceipt] = await Promise.all([
    wu.readUntil(answerFrame(2), "魏自动以不用应答续窗"),
    wei.readUntil(receipt, "后续窗普通不出回执"),
  ]);
  expect(second.events.filter((event) => event.kind === "reactionAnswered")).toMatchObject([
    { seat: 2, use: false },
  ]);
  expect(wu.view.reaction).toMatchObject({ canRespond: true, muted: false });
  expect(wei.view.snapshot.players[2].jinnangHand).toEqual(["识破诡计"]);
  expect(wu.act({ type: "pass" })).toEqual({ status: "submitted" });
  await Promise.all(
    [shu, wei].map((peer) => peer.readUntil(answerFrame(1), "两席应答结束，蜀起摇")),
  );
  expect(firstReceipt).toMatchObject({ outcome: "accepted" });
  expect(secondReceipt).toMatchObject({ outcome: "accepted" });
  expect(weiWire.frames.filter(receipt)).toEqual([firstReceipt, secondReceipt]);
  await room.advance(AUTO_ROLL_DELAY_MS);
  await shu.readUntil(eventFrame("marchArrived"), "蜀行军到达街亭");
  expect(shu.act({ type: "chooseLand", command: "endDecision" })).toEqual({ status: "submitted" });
  await wu.readUntil(eventFrame("turnStarted"), "轮到吴行动");

  await playLevy(wu, shu, wei);
  expect(wei.view.reaction).toMatchObject({ canRespond: true, muted: false });
  expect(wei.act({ type: "pass" })).toEqual({ status: "submitted" });
  await wu.readUntil(answerFrame(2), "魏自行应答新回合窗口");
});
