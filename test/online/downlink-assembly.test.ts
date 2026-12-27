// 下行装配单口单测(#431,ADR-0020 决策 2「发送总口单点」执行体 assembleDownlinkShot):
//   ① 两种传输按入座者装配首连、校准和事件批，公开反应公告与本席的私有抉择分别交付。
//   ② redaction 必经步:裁剪发生在装配内部而非调用纪律——未知 kind 带座位装配当场炸
//      (零兜底),绕过 redactEvents 的装配实现在此红。
//   ③ 全 kind 普查(底册=#430 档位表):逐 kind 过装配(viewer 模式)不炸;
//      fixture 集对 EVENT_TIERS 键域穷尽——词汇表新增 kind 漏 fixture = 运行期红,
//      与 redactEvents 编译期穷尽 switch 构成双道防遗漏机器。
//   ④ 节拍形状:空批 events=null;withSnapshot=false snapshot=null(联机非校准
//      flush 免 O(log) 白序列化);withSnapshot=true 恒有摘要。
// 发送面接线(消息真实到达客户端)归 test/online/protocol-online.test.ts(ADR-0055)。
import { finishRoomCapitals } from "./room-capitals";
import { submitAutopilot } from "./room-autopilot";
import { describe, it, expect, spyOn } from "bun:test";
import { RecentBroadcast, readBroadcastHistory } from "@app/fx/recent-broadcast";
import { assembleDownlinkShot, assembleGameLogDelta } from "@dafung/core/room/seat-projection";
import { RoomRegistry } from "@dafung/core/room/room";
import { unownedRoute } from "../city-route";
import { MAP } from "../../scripts/engine-helpers";
import { sampleEvent as ev, publicEventBodies } from "./public-event-samples";
import { MemoryRoomPersistence } from "@dafung/core/room/room-persistence";
import { SeatReplica } from "@dafung/core/protocol/seat-replica";
import type { LoadedMap } from "@dafung/core/engine/board-loader";
import type { GameEvent, GameEventBody } from "@dafung/core/engine/game-events";
import { EVENT_TIERS, type EventKind } from "@dafung/core/engine/event-tiers";
import {
  armPhase,
  armVisitor,
  giveJinnang,
  giveTreasure,
  grantProperty,
  pinDice,
  placePlayer,
  setCash,
} from "@dafung/core/engine/planter";
import { createTreasureDeck } from "@dafung/core/engine/treasures";
import {
  dispatchInbound,
  submissionMsg,
  type EventBatchMsg,
  type PlayerSubmission,
  type SnapshotMsg,
  type ServerMsg,
} from "@dafung/core/protocol/wire";

const VALID_MAP_IDS = new Set(["guanzhong"]);
const testMapProvider = (_id: string): LoadedMap => MAP;

/** 开全真人房并完成选都。 */
async function roomAtPlaying(seatCount = 2) {
  const reg = new RoomRegistry(new MemoryRoomPersistence());
  const created = reg.createRoom({
    seatCount,
    botIdx: new Set(),
    hostConfig: { seed: 42 },
  });
  const roomId = created.room.roomId;
  for (let seat = 1; seat < seatCount; seat++) reg.joinSeat(roomId);
  reg.setMap(roomId, "guanzhong", created.token, VALID_MAP_IDS);
  await reg.startGame(roomId, created.token, undefined, testMapProvider);
  const e = await finishRoomCapitals(reg, roomId);
  // 房主再摸两张，核对手牌内容和公开张数的座位投影。
  e.drawJinnang(0, 2);
  const online = new Set(created.room.seats.map((_, seat) => seat));
  const summary = (seat: number): SnapshotMsg =>
    JSON.parse(assembleDownlinkShot(created.room, online, seat, [], true).snapshot);
  async function submit(seat: number, submissionId: string, cmd: PlayerSubmission["cmd"]) {
    const { decisionPoint } = summary(seat);
    expect(typeof decisionPoint).toBe("string");
    const result = await reg.submitFromSeat(roomId, seat, {
      roomId,
      seat,
      submissionId,
      decisionPoint: decisionPoint!,
      cmd,
    });
    expect(result.outcome).toBe("accepted");
  }
  return { reg, roomId, engine: e, token: created.token, summary, submit };
}

/** 隐私样本批包含一个询问两席的锦囊窗。 */
function privacyBatch(): GameEvent[] {
  return [
    ev(0, {
      kind: "reactionOpened",
      seq: 1,
      view: {
        kind: "jinnang",
        cardId: "横征暴敛",
        userSeat: 2,
        targets: { kind: "seat", ids: [0, 1] },
        queriedBySeat: [0, 1],
        windowMs: 15000,
      },
    }),
  ];
}

describe("assembleDownlinkShot · 座位下行", () => {
  it.each(["buy", "upgrade"] as const)(
    "落格 %s 的授权、事件和摘要只取一次本席选项集",
    async (id) => {
      const { reg, roomId, token, engine } = await roomAtPlaying();
      const choices = spyOn(engine, "choicesFor");
      try {
        const [from, city] = unownedRoute(engine, 2);
        const seat = engine.activeIndex;
        if (id === "upgrade") grantProperty(engine, seat, city.propertyId, 1);
        setCash(engine, seat, engine.catalog.get(city.propertyId)!.purchasePrice);
        placePlayer(engine, seat, from.index);
        armPhase(engine, { turnPhase: "Roll" });
        pinDice(engine, "march", [1]);
        expect(engine.submitCommand({ type: "rollAndMove" })).toBeUndefined();
        choices.mockClear();
        const room = reg.get(roomId)!;
        const shot = assembleDownlinkShot(room, new Set([0, 1]), seat, engine.gameEvents, true);
        const batch: EventBatchMsg = JSON.parse(shot.events!);
        const snapshot: SnapshotMsg = JSON.parse(shot.snapshot);
        expect(snapshot.choices.map((option) => option.id)).toEqual([id, "skip"]);
        expect(batch.decisionDetails.choices).toEqual(snapshot.choices);
        expect(batch.decisionOptions?.kind).toBe("landDecision");
        expect(batch.decisionOptions).toEqual(snapshot.decisionOptions);
        expect(choices).toHaveBeenCalledTimes(1);
      } finally {
        choices.mockRestore();
        reg.dismissRoom(roomId, token);
      }
    },
  );

  it("座位看见自己的手牌、牌库余量及本席受问资格", async () => {
    const { reg, roomId } = await roomAtPlaying();
    const room = reg.get(roomId)!;
    const online = new Set([0, 1]);
    const shot = assembleDownlinkShot(room, online, 1, privacyBatch(), true);
    const msg = JSON.parse(shot.events!) as { type: string; events: GameEvent[] };
    expect(msg.type).toBe("events");
    expect(msg.events).toHaveLength(1);
    expect(msg.events[0]).toMatchObject({ view: { queriedBySeat: [1] } });
    // 摘要消息:他人(host)手牌内容不出网、数量照发;牌库只给数量;自己手牌恒全量;
    // 响应窗询问集同口径(只留「我是否被询问」)
    const snap: SnapshotMsg = JSON.parse(shot.snapshot);
    expect(snap.type).toBe("snapshot");
    expect(snap.players[0].jinnangHand).toEqual([]);
    expect(snap.players[0].jinnangHandCount).toBeGreaterThan(0);
    expect(snap.players[1].jinnangHand.length).toBeGreaterThan(0);
    expect(snap).not.toHaveProperty("jinnangDeck");
    expect(snap.jinnangDeckCount).toBeGreaterThan(0);
    expect(snap).not.toHaveProperty("rngState");
    expect(snap).not.toHaveProperty("offeredCapitalHistory");
    expect(snap).not.toHaveProperty("pendingCityEvent");
    expect(
      JSON.parse(snap.log.find((line) => line.category === "header")!.detail),
    ).not.toHaveProperty("seed");
    expect(snap).not.toHaveProperty("treasureDeck");
    expect(snap.players[0].treasures).toEqual(room.engine!.snapshot().players[0].treasures);
    expect(snap.pendingReaction).toBeNull(); // 本批未折进引擎,挂起态为空属正常
  });

  it.each([
    { type: "useJinnang", cardId: "兵粮寸断", handIndex: 2 },
    { type: "useSkill", skillId: "zhiheng" },
  ] as const)("选定后立即托管，分批和合批都保留本席目标段 %o", async (command) => {
    const { reg, roomId, token, engine, summary, submit } = await roomAtPlaying(3);
    try {
      armPhase(engine, { turnPhase: "AwaitingJinnang", activeIndex: 0 });
      giveJinnang(engine, 0, ["兵粮寸断", "火烧连营", "兵粮寸断"]);
      engine.gainSkill(0, "zhiheng");
      const room = reg.get(roomId)!;
      const online = new Set([0, 1, 2]);
      const initial = assembleDownlinkShot(room, online, 0, [], true);
      const split = new SeatReplica(JSON.parse(initial.snapshot));
      const combined = new SeatReplica(JSON.parse(initial.snapshot));
      await submit(0, "进入目标段", command);
      const selected = engine.gameEvents;
      const step = assembleDownlinkShot(room, online, 0, selected, false, initial.decisionCursor);
      split.apply(JSON.parse(step.events!));

      // 托管提交的第一次通知发生在电脑代打之前，保留这一刻的重连摘要作对照。
      let rejoined: SnapshotMsg | undefined;
      await submitAutopilot(reg, roomId, 0, true, () => {
        if (rejoined !== undefined) return;
        rejoined = summary(0);
        const grant = assembleDownlinkShot(room, online, 0, [], false, step.decisionCursor);
        const both = assembleDownlinkShot(room, online, 0, selected, false, initial.decisionCursor);
        split.apply(JSON.parse(grant.events!));
        combined.apply(JSON.parse(both.events!));
      });
      const expected =
        command.type === "useJinnang"
          ? { pendingJinnang: { cardId: "兵粮寸断", handIndex: 2 }, pendingSkill: null }
          : { pendingJinnang: null, pendingSkill: { skillId: "zhiheng" } };
      expect(rejoined).toMatchObject(expected);
      for (const replica of [combined, split]) {
        expect(replica.decision.decisionPoint).toBeNull();
        expect(replica.decision.decisionOptions).toBeUndefined();
        expect(replica.snapshot).toMatchObject(expected);
      }
    } finally {
      reg.dismissRoom(roomId, token);
    }
  });

  it("兵粮寸断经真实提交私选目标，公开结算并折叠到座位副本", async () => {
    const { reg, roomId, token, engine, summary } = await roomAtPlaying(3);
    try {
      armPhase(engine, { turnPhase: "AwaitingJinnang", activeIndex: 0 });
      giveJinnang(engine, 0, ["兵粮寸断", "火烧连营", "兵粮寸断"]);
      giveJinnang(engine, 1, ["急行令"]);
      const room = reg.get(roomId)!;
      const online = new Set([0, 1, 2]);
      const actors = [0, 1].map((seat) => new SeatReplica(summary(seat)));
      const publicLog = summary(1).log;
      const submit = async (submissionId: string, cmd: PlayerSubmission["cmd"]) => {
        const { decisionPoint } = summary(0);
        expect(decisionPoint).not.toBeNull();
        const replies: ServerMsg[] = [];
        const inbound = await dispatchInbound(
          submissionMsg({ roomId, seat: 0, decisionPoint: decisionPoint!, submissionId, cmd }),
          { submit: (request) => reg.submitFromSeat(roomId, 0, request) },
          { sendCommandResult: (raw) => replies.push(JSON.parse(raw)) },
        );
        expect(inbound).toEqual({ ok: true });
        expect(replies).toMatchObject([{ type: "submissionResult", outcome: "accepted" }]);
      };
      const play = { type: "useJinnang", cardId: "兵粮寸断", handIndex: 2 } as const;
      await submit("选牌", play);

      const privateStep = assembleDownlinkShot(room, online, 0, engine.gameEvents, false);
      expect(privateStep.events).not.toBeNull();
      const actorBatch: EventBatchMsg = JSON.parse(privateStep.events!);
      // 事件批和重连摘要各交付一次本席选项集，步骤事件与操作授权不再重复携带。
      expect(actorBatch.events[0]).not.toHaveProperty("choices");
      expect(actorBatch.decisionOptions).toEqual({ kind: "playJinnang" });
      const rejoined = summary(0);
      expect(rejoined.decisionOptions).toEqual(actorBatch.decisionOptions);
      actors[0].apply(actorBatch);
      expect(actors[0].snapshot.choices).toEqual(rejoined.choices);
      expect(actors[0].decision.decisionOptions).toEqual(actorBatch.decisionOptions);
      expect(actors[0].snapshot.pendingJinnang).toEqual({ cardId: "兵粮寸断", handIndex: 2 });
      expect(actors[0].snapshot.choices).toContainEqual(
        expect.objectContaining({ targetSeat: 1, available: true }),
      );
      for (const seat of [1, 2]) {
        expect(
          assembleDownlinkShot(room, online, seat, engine.gameEvents, false).events,
        ).toBeNull();
        expect(summary(seat).decisionPoint).toBeNull();
        expect(summary(seat).pendingJinnang).toBeNull();
      }
      expect(summary(1).log).toEqual(publicLog);

      const cash = engine.players.map((player) => player.cash);
      await submit("确认目标", { ...play, targets: [1] });
      for (const [seat, replica] of actors.entries()) {
        const shot = assembleDownlinkShot(room, online, seat, engine.gameEvents, true);
        const batch: EventBatchMsg = JSON.parse(shot.events!);
        const snapshot: SnapshotMsg = JSON.parse(shot.snapshot);
        expect(snapshot).not.toHaveProperty("events");
        const announced = batch.events.find((event) => event.kind === "jinnangAnnounced");
        expect(announced).toMatchObject({ seat: 0, cardId: "兵粮寸断", targetSeats: [1] });
        if (seat === 0) expect(announced).toHaveProperty("handIndex", 2);
        else expect(announced).not.toHaveProperty("handIndex");
        replica.apply(batch);
        expect(replica.snapshot.players[1].skipNextDraw).toBe(true);
        expect(replica.snapshot.players.map((player) => player.cash)).toEqual(cash);
        expect(replica.snapshot.pendingDebt).toBeNull();
        expect(replica.snapshot.turnPhase).toBe("AwaitingJinnang");
        expect(replica.snapshot.pendingJinnang).toBeNull();
      }
      expect(actors[0].snapshot.players[0].jinnangHand).toEqual(["兵粮寸断", "火烧连营"]);
      expect(engine.players[1].skipNextDraw).toBe(true);
    } finally {
      reg.dismissRoom(roomId, token);
    }
  });

  it("空批 events=null(withSnapshot=true 摘要照发);withSnapshot=false snapshot=null", async () => {
    const { reg, roomId } = await roomAtPlaying();
    const room = reg.get(roomId)!;
    const online = new Set([0, 1]);
    const quiet = assembleDownlinkShot(room, online, 1, [], true);
    expect(quiet.events).toBeNull();
    expect(quiet.snapshot).not.toBeNull();
    // 联机非校准 flush 的免白序列化拍:摘要半边缺席,事件半边照常
    const eventsOnly = assembleDownlinkShot(room, online, 1, privacyBatch(), false);
    expect(eventsOnly.events).not.toBeNull();
    expect(eventsOnly.snapshot).toBeNull();
  });

  it("军情密探仅在生效事件交付牌面，校准与重连保留公开的窥探动作", async () => {
    const { reg, roomId, token, engine, submit } = await roomAtPlaying(3);
    const room = reg.get(roomId)!;
    const online = new Set([0, 1, 2]);
    try {
      armPhase(engine, { turnPhase: "AwaitingJinnang", activeIndex: 0 });
      giveJinnang(engine, 0, ["军情密探"]);
      giveJinnang(engine, 1, ["兵粮寸断", "火烧连营"]);
      giveJinnang(engine, 2, []);
      const card = { type: "useJinnang", cardId: "军情密探", handIndex: 0 } as const;
      await submit(0, "选军情密探", card);
      await submit(0, "确认密探目标", { ...card, targets: [1] });
      for (const seat of [0, 2]) {
        const shot = assembleDownlinkShot(room, online, seat, engine.gameEvents, true);
        const batch: EventBatchMsg = JSON.parse(shot.events!);
        const peek = { kind: "peekApplied", viewerSeat: 0, targetSeat: 1 };
        expect(batch.events.find((event) => event.kind === "peekApplied")).toMatchObject({
          ...peek,
          hand: seat === 0 ? ["兵粮寸断", "火烧连营"] : [],
        });
        const snapshot: SnapshotMsg = JSON.parse(shot.snapshot);
        expect(snapshot.players[1]).toMatchObject({ jinnangHand: [], jinnangHandCount: 2 });
        expect(snapshot.log).toContainEqual(
          expect.objectContaining({
            detail: "jinnangUse player=p0 card=军情密探 peek viewer=0 target=1",
          }),
        );
      }
    } finally {
      reg.dismissRoom(roomId, token);
    }
  });

  it("同窗最后提交的识破未被采用，旁观席只收到按座次扣除的牌", async () => {
    const { reg, roomId, token, engine, summary, submit } = await roomAtPlaying(3);
    const room = reg.get(roomId)!;
    const online = new Set([0, 1, 2]);
    try {
      armPhase(engine, { turnPhase: "AwaitingJinnang", activeIndex: 0 });
      giveJinnang(engine, 0, ["横征暴敛"]);
      giveJinnang(engine, 1, ["识破诡计"]);
      const kept = ["识破诡计", "火烧连营", "识破诡计"];
      giveJinnang(engine, 2, kept);
      await submit(0, "横征暴敛", { type: "useJinnang", cardId: "横征暴敛", handIndex: 0 });
      const beforeAnswer = [summary(0), summary(1), summary(2)];
      const replicas = beforeAnswer.map((summary) => new SeatReplica(summary));
      const broadcasts = replicas.map(({ snapshot }) => {
        const broadcast = new RecentBroadcast();
        broadcast.calibrate(snapshot, engine.board);
        return broadcast;
      });
      const logCursor = assembleDownlinkShot(room, online, 0, [], true).logCursor;
      const answer = { seat: 1, use: true, cardId: "识破诡计", handIndex: 0 };
      await submit(1, "先答", { type: "respondReaction", ...answer });
      for (const [seat, replica] of replicas.entries()) {
        const shot = assembleDownlinkShot(room, online, seat, engine.gameEvents, true);
        const snapshot: SnapshotMsg = JSON.parse(shot.snapshot);
        if (seat === 1) {
          const batch: EventBatchMsg = JSON.parse(shot.events!);
          expect(batch.events).toMatchObject([{ kind: "reactionAnswered", ...answer }]);
          replica.apply(batch);
          const announced = broadcasts[seat].store.getState();
          broadcasts[seat].accept({ ...replica.snapshot, board: engine.board }, batch.events);
          expect(broadcasts[seat].store.getState()).toBe(announced);
          expect(snapshot.decisionPoint).toBeNull();
        } else {
          expect(shot.events).toBeNull();
          expect(snapshot.decisionPoint).toBe(beforeAnswer[seat].decisionPoint);
        }
        expect(snapshot.pendingReaction).not.toHaveProperty("payload");
        expect(snapshot.pendingReaction?.answers).toEqual(seat === 1 ? [answer] : []);
        expect(replica.snapshot.pendingReaction).toEqual(snapshot.pendingReaction);
        expect(replica.decision.decisionPoint).toBe(snapshot.decisionPoint);
      }
      const first = assembleGameLogDelta(engine, logCursor, 0);
      expect(first.message).toBeNull();
      await submit(2, "末答", {
        type: "respondReaction",
        seat: 2,
        use: true,
        cardId: "识破诡计",
        handIndex: 2,
      });
      for (const [seat, replica] of replicas.entries()) {
        const shot = assembleDownlinkShot(room, online, seat, engine.gameEvents, true);
        const snapshot: SnapshotMsg = JSON.parse(shot.snapshot);
        const batch: EventBatchMsg = JSON.parse(shot.events!);
        const [closing] = batch.events;
        expect(closing).toEqual({
          kind: "reactionAnswered",
          round: engine.round,
          turn: engine.turnNumber,
          ...(seat === 2
            ? { seat: 2, use: true, cardId: "识破诡计", handIndex: 2 }
            : { seat: null }),
          spentCards: [{ seat: 1, cardId: "识破诡计", ...(seat === 1 ? { handIndex: 0 } : {}) }],
        });
        replica.apply(batch);
        expect(replica.snapshot.pendingReaction).toBeNull();
        expect(replica.snapshot.players).toEqual(snapshot.players);
        expect(replica.snapshot.players[1].jinnangHandCount).toBe(0);
        expect(replica.snapshot.players[2].jinnangHand).toEqual(seat === 2 ? kept : []);
        const broadcast = broadcasts[seat];
        broadcast.accept({ ...replica.snapshot, board: engine.board }, batch.events);
        const plays = broadcast.store
          .getState()
          .flatMap(({ actions }) => actions)
          .flatMap(({ receipts }) => receipts)
          .flatMap((entry) =>
            entry.kind === "notice" && entry.response?.kind === "played" ? [entry.response] : [],
          );
        expect(plays).toEqual([{ kind: "played", seat: 1, cardId: "识破诡计" }]);
      }
      const { message } = assembleGameLogDelta(engine, first.next, 1);
      expect(message?.offset).toBe(beforeAnswer[0].logCount);
      expect(message?.lines).toEqual(summary(0).log.slice(beforeAnswer[0].logCount));
      for (const seat of [0, 1, 2]) {
        const rejoined = new SeatReplica(summary(seat));
        expect(JSON.stringify(rejoined.snapshot.log)).not.toMatch(
          /handIndex|queriedBySeat|cardIds|reactionRespond/,
        );
        const { groups } = readBroadcastHistory(rejoined.snapshot, engine.board);
        expect(
          groups
            .flatMap((group) => group.actions)
            .flatMap((action) => action.receipts)
            .filter((row) => row.kind === "notice" && row.response?.kind === "played"),
        ).toMatchObject([{ seat: 1, response: { cardId: "识破诡计" } }]);
      }
      expect(JSON.stringify(message)).not.toMatch(
        /respondReaction|reactionRespond|reactionCounterReturn/,
      );
      expect(
        engine.log.some(({ detail }) => detail.startsWith("reactionCounterReturn seat=p2 ")),
      ).toBe(true);
    } finally {
      reg.dismissRoom(roomId, token);
    }
  });

  it("交易挂债和清偿均由事件推进同款珍宝的实例、决策归属和战报", async () => {
    const { reg, roomId, token, engine, summary, submit } = await roomAtPlaying();
    const room = reg.get(roomId)!;
    const seats = [0, 1];
    const online = new Set(seats);
    const buyer = 0;
    const seller = 1;
    const [offered, keptA, keptB, funding] = createTreasureDeck().filter(
      ({ name }) => name === "青囊书残卷",
    );
    try {
      const tile = engine.board.tiles.find(
        ({ propertyId }) => propertyId !== null && engine.findOwner(propertyId) === null,
      )!;
      const property = engine.catalog.get(tile.propertyId)!;
      grantProperty(engine, seller, property.id, property.maxLevel);
      armPhase(engine, { turnPhase: "AwaitingTreasureOwner", activeIndex: buyer });
      armVisitor(engine, property.id, seller);
      giveTreasure(engine, seller, [offered, keptA, keptB]);
      giveTreasure(engine, buyer, [funding]);
      setCash(engine, buyer, 0);
      const before = seats.map((seat) => assembleDownlinkShot(room, online, seat, [], true));
      const replicas = before.map((shot) => new SeatReplica(JSON.parse(shot.snapshot)));
      const sellerCash = replicas[seller].snapshot.players[seller].cash;

      await submit(seller, "成交挂债", {
        type: "resolveTreasureOwner",
        action: { type: "fair", treasureId: offered.id },
      });
      for (const seat of seats) {
        const frame: EventBatchMsg = JSON.parse(
          assembleDownlinkShot(room, online, seat, engine.gameEvents, false).events!,
        );
        expect(frame.events).toContainEqual(
          expect.objectContaining({
            kind: "treasureReserved",
            seat: seller,
            treasureId: offered.id,
          }),
        );
        expect(frame).not.toHaveProperty("escrowTreasure");
        replicas[seat].apply(frame);
        expect(replicas[seat].snapshot.players[seller].treasures).toHaveLength(2);
        expect(replicas[seat].snapshot).toMatchObject({
          decisionOwner: buyer,
          turnPhase: "AwaitingBankruptcySettle",
        });
        expect(replicas[seat].decision.decisionPoint).toBe(summary(seat).decisionPoint);
      }
      const rejoined = new SeatReplica(summary(seller));
      expect(rejoined.snapshot.players[seller].treasures).toHaveLength(2);

      await submit(buyer, "变卖珍宝清偿", {
        type: "confirmBankruptcySettle",
        assets: [{ kind: "treasure", id: funding.id }],
      });
      for (const seat of seats) {
        const frame: EventBatchMsg = JSON.parse(
          assembleDownlinkShot(room, online, seat, engine.gameEvents, false).events!,
        );
        expect(frame.events).toContainEqual(
          expect.objectContaining({
            kind: "treasureTraded",
            fromReserve: true,
            treasureId: offered.id,
            price: 400,
            sellerCashAfter: sellerCash + 400,
          }),
        );
        expect(frame.events).toContainEqual(
          expect.objectContaining({
            kind: "bankruptcySettled",
            creditor: { seat: seller, cashAfter: sellerCash + 400 },
          }),
        );
        const replica = replicas[seat];
        replica.apply(frame);
        expect(replica.snapshot.players[seller].treasures.map(({ id }) => id)).toEqual([
          keptA.id,
          keptB.id,
        ]);
        expect(replica.snapshot.players[buyer].treasures.map(({ id }) => id)).toEqual([offered.id]);
        expect(replica.snapshot.players[buyer].cash).toBe(0);
        expect(replica.snapshot.players[seller].cash).toBe(summary(seat).players[seller].cash);
        expect(replica.snapshot.pendingDebt).toBeNull();
        const { message } = assembleGameLogDelta(engine, before[seat].logCursor, 0);
        if (message === null) throw new Error("清偿后缺少公开日志尾段");
        const log = JSON.parse(JSON.stringify(message));
        expect(replica.appendLog(log)).not.toBeNull();
        expect(replica.appendLog(log)).toBeNull();
        expect(replica.snapshot.log).toEqual(summary(seat).log);
        const trades = readBroadcastHistory(replica.snapshot, engine.board)
          .groups.flatMap((group) => group.actions)
          .filter((action) => action.source.kind === "trade");
        expect(trades).toMatchObject([
          {
            receipts: [
              { kind: "notice", figure: { kind: "money", amount: 400 } },
              { kind: "trade", treasure: { id: offered.id }, price: 400 },
              { kind: "bankruptcy", amountPaid: 400, cashAfter: 0 },
            ],
          },
        ]);
        if (seat === seller) {
          rejoined.apply(frame);
          expect(rejoined.snapshot.players).toEqual(replica.snapshot.players);
        }
      }
    } finally {
      reg.dismissRoom(roomId, token);
    }
  });

  it("选择和作罢主动技只给决策席目标选项，日志保留已发动的技能和目标", async () => {
    const { reg, roomId, token, engine, summary, submit } = await roomAtPlaying();
    try {
      armPhase(engine, { turnPhase: "AwaitingJinnang", activeIndex: 0 });
      engine.gainSkill(0, "huogong");
      const [city] = unownedRoute(engine, 1);
      grantProperty(engine, 1, city.propertyId, 2);
      placePlayer(engine, 0, city.index);
      const skill = { type: "useSkill", skillId: "huogong" } as const;
      const room = reg.get(roomId)!;
      const online = new Set([0, 1]);
      const actor = new SeatReplica(summary(0));
      const shotFor = (seat: number) =>
        assembleDownlinkShot(room, online, seat, engine.gameEvents, false);
      const applyPrivateStep = () => {
        expect(shotFor(1).events).toBeNull();
        actor.apply(JSON.parse(shotFor(0).events!));
        expect(actor.decision.decisionOptions).toEqual({ kind: "playJinnang" });
        expect(actor.snapshot.pendingSkill).toEqual(summary(0).pendingSkill);
      };
      const publicLog = summary(1).log;
      await submit(0, "选择火攻", skill);
      applyPrivateStep();
      expect(actor.snapshot.pendingSkill).toEqual({ skillId: "huogong" });
      const waiting = summary(1);
      expect(waiting.pendingSkill).toBeNull();
      expect(waiting.choices).toEqual([]);
      expect(waiting.log).toEqual(publicLog);
      await submit(0, "作罢火攻", { ...skill, cancel: true });
      applyPrivateStep();
      expect(actor.snapshot.pendingSkill).toBeNull();
      expect(summary(1).log).toEqual(publicLog);
      await submit(0, "重选火攻", skill);
      applyPrivateStep();
      await submit(0, "发动火攻", { ...skill, targets: [city.index] });
      actor.apply(JSON.parse(shotFor(0).events!));
      expect(actor.snapshot.pendingSkill).toBeNull();
      const batch: EventBatchMsg = JSON.parse(shotFor(1).events!);
      expect(batch.events).toContainEqual(
        expect.objectContaining({
          kind: "skillActivated",
          skillId: "huogong",
          targetTileIndex: city.index,
        }),
      );
      expect(summary(1).log.slice(publicLog.length)).toContainEqual(
        expect.objectContaining({
          category: "skill",
          detail: `skillActivate owner=p0 skill=huogong kind=fireBlast target=prop=${city.propertyId} tile=${city.index}`,
        }),
      );
    } finally {
      reg.dismissRoom(roomId, token);
    }
  });
});

describe("assembleDownlinkShot · redaction 必经步(#431)", () => {
  it("未知 kind 带座位装配当场炸(裁剪在装配内部,非调用方自觉)", async () => {
    const { reg, roomId } = await roomAtPlaying();
    const future = {
      kind: "futureKind",
      someField: 1,
      seat: 0,
      round: 1,
      turn: 1,
    } as unknown as GameEvent;
    expect(() =>
      assembleDownlinkShot(reg.get(roomId)!, new Set([0, 1]), 1, [future], true),
    ).toThrow(/未登记隐私档位/);
  });
});

// ──────────────────────────── ③ 全 kind 普查(底册=#430 档位表)────────────────────────────

/** 在公开样本上补齐其余事件，包括两类响应窗。 */
const ALL_KIND_BODIES: GameEventBody[] = [
  { kind: "gameStarted", jinnangDeckCount: 20, openingAssets: [] },
  ...publicEventBodies("huogong"),
  {
    kind: "propertyDefenseRestored",
    level: 1,
    shieldPoints: 0,
    burning: null,
    propertyId: "xuchang",
    defense: 33,
    delta: 1,
  },
  {
    kind: "propertyBurningChanged",
    propertyId: "xuchang",
    burning: { sourceSeat: 1, marks: 2, progress: 0, ignitedTurn: 1 },
  },
  {
    kind: "propertyShieldChanged",
    propertyId: "xuchang",
    reason: "granted",
    amount: 6,
    shield: { points: 6, expiresRound: 2 },
  },
  { kind: "cityDamageBonusChanged", bonus: 1 },
  {
    kind: "propertyBurningTicked",
    propertyId: "xuchang",
    marks: 3,
    actualDamage: 2,
    shieldLoss: 0,
  },
  { kind: "treasureExplored", tileIndex: 17, treasureCount: 1, outcome: { kind: "empty" } },
  { kind: "treasureTradeSkipped", propertyId: "prop-hanzhong" },
  { kind: "treasureReserved", treasureId: "golden-seal-1" },
  { kind: "jinnangTargetStepChanged", pendingJinnang: null },
  { kind: "jinnangPhaseResumed", turnPhase: "Roll" },
  { kind: "skillSwapOpened" },
  { kind: "reactionAnswered", use: false, spentCards: [] },
  { kind: "peekApplied", viewerSeat: 0, targetSeat: 1, cardId: "军情密探", hand: ["兵粮寸断"] },
  {
    kind: "reactionOpened",
    seq: 1,
    view: {
      kind: "jinnang",
      cardId: "横征暴敛",
      userSeat: 2,
      targets: { kind: "seat", ids: [0, 1] },
      queriedBySeat: [0, 1],
      windowMs: 15000,
    },
  },
  {
    kind: "reactionOpened",
    seq: 1,
    view: {
      kind: "march",
      cardId: "半路杀出",
      userSeat: 0,
      ownerSeat: 1,
      tileIndex: 3,
      die: 3,
      totalSteps: 3,
      path: {
        from: 2,
        traversed: [3],
        landIndex: 3,
        passedCapital: false,
        capitalIndex: -1,
        waypoints: [],
      },
      windowMs: 15000,
    },
  },
];

describe("assembleDownlinkShot · 全 kind 普查(#431 防遗漏机器,底册 EVENT_TIERS)", () => {
  it("档位表键域逐个过装配(viewer 模式)不炸;fixture 漏 kind = 运行期红", async () => {
    const { reg, roomId } = await roomAtPlaying();
    const room = reg.get(roomId)!;
    const online = new Set([0, 1]);
    // fixture 对档位表键域穷尽:词汇表新增 kind 未进本普查 = 此行红(强制补 fixture,
    // 补后逐个流经装配的 redaction 必经步)
    const tierKinds = new Set(Object.keys(EVENT_TIERS) as EventKind[]);
    expect(new Set(ALL_KIND_BODIES.map((b) => b.kind))).toEqual(tierKinds);
    for (const body of ALL_KIND_BODIES) {
      const viewer = body.kind === "jinnangTargetStepChanged" ? 0 : 1;
      const shot = assembleDownlinkShot(room, online, viewer, [ev(0, body)], true);
      const msg = JSON.parse(shot.events!) as { type: string; events: GameEvent[] };
      expect(msg.events).toHaveLength(1);
    }
  });
});
