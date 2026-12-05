import { submitCapitalForSetup } from "./room-capitals";
import { describe, it, expect } from "bun:test";
import {
  assembleDownlinkShot,
  assembleGameLogDelta,
  redactEvents,
  clientView,
  seatProgressOf,
  projectSeatSummary,
} from "@dafung/core/room/seat-projection";
import { RoomRegistry } from "@dafung/core/room/room";
import { MAP } from "../../scripts/engine-helpers";
import { MemoryRoomPersistence } from "@dafung/core/room/room-persistence";
import type { LoadedMap } from "@dafung/core/engine/board-loader";
import { GameEngine, type SeatConfig } from "@dafung/core/engine/authority";
import {
  dispatchInbound,
  submissionMsg,
  type PlayerSubmission,
  type PlayerSubmissionRejection,
  type EventBatchMsg,
  type SnapshotMsg,
} from "@dafung/core/protocol/wire";
import {
  beginGameEventBatch,
  type GameEvent,
  type GameEventBody,
} from "@dafung/core/engine/game-events";
import type { MovePath } from "@dafung/core/engine/board";
import { createDice } from "@dafung/core/engine/dice";
import {
  armDebt,
  armLanding,
  armPhase,
  giveJinnang,
  placePlayer,
  setCash,
  setStamina,
} from "@dafung/core/engine/planter";
import { applySeatEventBatch, hydrateSeatReplica } from "@dafung/core/protocol/seat-replica";
import { reactionQueriesSeat } from "@dafung/core/protocol/reaction-choices";
import { applySeatEventsForTest, seatReplicaForTest } from "./seat-replica-fixture";

// ──────────────────────────── ① redactEvents 隐私档位 ────────────────────────────

/** 事件首部三件套(同 event-fold.test 口径)。 */
function ev<B extends GameEventBody>(seat: number | null, body: B): GameEvent {
  return { ...body, seat, round: 1, turn: 1 } as GameEvent;
}

/** 最小 MovePath 形状(透传普查只需字段随类型契约在场)。 */
function path(landIndex: number): MovePath {
  return {
    from: 0,
    traversed: [],
    landIndex,
    passedCapital: false,
    capitalIndex: -1,
    waypoints: [],
  };
}

/** 每个透传 kind 的最小事件体(每种一条;redactEvents 只认 kind,字段面不审计)。 */
const PASSTHROUGH_BODIES: GameEventBody[] = [
  { kind: "setupCompleted" },
  { kind: "turnEnded" },
  { kind: "turnStarted" },
  { kind: "roundEnded" },
  { kind: "roundSkillDraftOpened" },
  { kind: "roundStarted", activeIndex: 0 },
  { kind: "gameOver", reason: "aborted", statistics: null },
  { kind: "diceRolled", die: 3 },
  { kind: "marchArrived", tileIndex: 7, path: path(7) },
  {
    kind: "landingResolved",
    turnPhase: "AwaitingDecision",
    pendingLand: { kind: "PropertyAvailable", propertyId: "prop-changan" },
    treasureVisitor: null,
    outcome: {
      kind: "PropertyAvailable",
      propertyId: "prop-changan",
      ownerSeat: null,
      amount: null,
      resupply: null,
      causedBankruptcy: null,
    },
  },
  { kind: "capitalHalt", tileIndex: 5, path: path(5) },
  {
    kind: "capitalSelected",
    tileIndex: 2,
    propertyId: "chengdu",
    cost: 1000,
    holding: {
      propertyId: "chengdu",
      group: "a",
      level: 1,
      defense: 40,
      burning: null,
      damageRanking: [],
    },
  },
  {
    kind: "propertyBought",
    propertyId: "changan",
    price: 4000,
    holding: {
      propertyId: "changan",
      level: 1,
      group: "a",
      defense: 40,
      burning: null,
      damageRanking: [],
    },
  },
  {
    kind: "propertyUpgraded",
    propertyId: "luoyang",
    newLevel: 2,
    holding: {
      propertyId: "luoyang",
      level: 2,
      group: "a",
      defense: 30,
      burning: null,
      damageRanking: [],
    },
  },
  { kind: "propertyRejected", propertyId: "xuchang", reason: "insufficient-cash" },
  {
    kind: "propertyDamaged",
    propertyId: "xuchang",
    previousLevel: 1,
    previousDefense: 40,
    level: 1,
    defense: 40,
    defenseLoss: 0,
    shieldLoss: 3,
    shield: { points: 3, expiresRound: 2 },
    impact: null,
    origin: "jinnang",
    burning: null,
    damageRanking: [{ seat: 1, damage: 3 }],
  },
  { kind: "fireWallImpact", castSeq: 1, propertyId: "xuchang", impact: "conquest" },
  { kind: "cashChanged", delta: -200, reason: "stock", counterpartSeat: 1 },
  {
    kind: "treasureGained",
    treasureId: "golden-seal-1",
    treasure: { id: "golden-seal-1", name: "传国玉玺", level: 1 },
  },
  { kind: "treasureSold", treasureId: "golden-seal-1", amount: 800 },
  { kind: "treasureReturnedToDeck", treasure: { id: "golden-seal-1", name: "传国玉玺", level: 1 } },
  {
    kind: "treasureTraded",
    buyerSeat: 0,
    sellerSeat: 1,
    treasureId: "golden-seal-1",
    price: 900,
    fromReserve: false,
  },
  { kind: "treasureStolen", victimSeat: 1, treasureId: "golden-seal-1", treasureName: "传国玉玺" },
  { kind: "assetLiquidated", asset: { kind: "treasure", id: "golden-seal-1" }, amount: 800 },
  { kind: "bankruptcySettled", cashAfter: 300, creditor: { seat: 1, cashAfter: 1200 } },
  {
    kind: "bankruptcySwept",
    creditor: {
      seat: 1,
      cashAfter: 1200,
      treasures: [{ id: "golden-seal-1", name: "传国玉玺", level: 1 }],
    },
  },
  {
    kind: "assetTransferred",
    propertyId: "changan",
    toSeat: 2,
    holding: {
      propertyId: "changan",
      level: 1,
      group: "a",
      defense: 40,
      burning: null,
      damageRanking: [],
    },
  },
  { kind: "skillGained", skillId: "wusheng", replacedSkillId: null },
  { kind: "playerBankrupt", creditorSeat: 1 },
  { kind: "skillFired", skillId: "wusheng", moment: "TurnStart" },
  { kind: "skillMarksChanged", skillId: "fangzhu", marks: 39 },
  {
    kind: "skillChoiceOpened",
    choice: { skillId: "fangzhu", ownerSeat: 0, subjectSeat: 0 },
    marks: 65,
  },
  {
    kind: "skillChoiceAnswered",
    skillId: "fangzhu",
    targetSeat: 1,
    skipTurns: 1,
    remainingMarks: 0,
    resumePhase: "Land",
  },
  {
    kind: "skillActivated",
    skillId: "qingnang",
    skillKind: "relief",
    targetSeat: 0,
    cost: 100,
  },
  { kind: "jinnangDrawn", count: 1, reason: "turnStart" },
  { kind: "staminaChanged", delta: -15, reason: "damage" },
  { kind: "turnSkipped" },
  {
    kind: "exhaustionResolved",
    sourceSeat: 1,
    downgradedPropertyIds: ["luoyang"],
    lostPropertyIds: [],
    strongestImpact: "demolished",
    restTurns: 2,
  },
  { kind: "jinnangAnnounced", cardId: "横征暴敛", targetSeats: [1, 2] },
  { kind: "reactionAnswered", use: false },
  {
    kind: "duelResolved",
    sides: [
      { seat: 0, roll: 6 },
      { seat: 1, roll: 2 },
    ],
    winnerSeat: 0,
  },
  {
    kind: "jinnangVoided",
    cardId: "横征暴敛",
    result: { kind: "whole", userSeat: 1, verdict: "voided" },
  },
  { kind: "jinnangRestored", cardId: "横征暴敛" },
  { kind: "jinnangInflicted", cardId: "兵粮寸断", targetSeat: 1 },
  { kind: "turnDrawSkipped" },
  { kind: "jinnangReshuffled", count: 3 },
  { kind: "jinnangExhausted" },
];

describe("redactEvents · 逐 kind 隐私档位(#381)", () => {
  it("透传 kind:任意座位视角逐字相等(全桌公开面零裁剪)", () => {
    const god = PASSTHROUGH_BODIES.map((b, i) => ev(i % 3, b));
    for (const seat of [0, 1, 2]) {
      expect(JSON.stringify(redactEvents(god, seat))).toBe(JSON.stringify(god));
    }
  });

  it("jinnang 窗 queriedSeats:身份匿名、数量保留、自己座位保留", () => {
    // 三席被询问 [0,1,2],viewer=1 → 自己在列可见,他人全匿
    const opened = ev(3, {
      kind: "reactionOpened",
      seq: 1,
      view: {
        kind: "jinnang",
        cardId: "横征暴敛",
        userSeat: 3,
        targets: { kind: "seat", ids: [0, 1, 2] },
        queriedBySeat: [0, 1, 2],
        windowMs: 15000,
      },
    });
    const view1 = redactEvents([opened], 1)[0]!;
    expect(view1).toMatchObject({
      seq: 1,
      view: {
        targets: { kind: "seat", ids: [0, 1, 2] },
        queriedBySeat: [-1, 1, -1],
      },
    });
    // viewer 不在列:全匿,数量不动
    const viewer9 = redactEvents([opened], 9)[0] as Extract<GameEvent, { kind: "reactionOpened" }>;
    expect(viewer9.view).toMatchObject({ queriedBySeat: [-1, -1, -1] });
    // 单人窗:被询问者见 [自己]
    const solo = redactEvents(
      [
        ev(3, {
          kind: "reactionOpened",
          seq: 1,
          view: {
            kind: "jinnang",
            cardId: "兵粮寸断",
            userSeat: 3,
            targets: { kind: "seat", ids: [1] },
            queriedBySeat: [1],
            windowMs: 15000,
          },
        }),
      ],
      1,
    )[0] as Extract<GameEvent, { kind: "reactionOpened" }>;
    expect(solo.view).toMatchObject({ queriedBySeat: [1] });
  });

  it("march 窗原样透传(城主归属棋盘可推导,全公开)", () => {
    const opened = ev(0, {
      kind: "reactionOpened",
      seq: 1,
      view: {
        kind: "march",
        cardId: "半路杀出",
        userSeat: 0,
        ownerSeat: 1,
        tileIndex: 11,
        windowMs: 15000,
      },
    });
    for (const seat of [0, 1, 2]) {
      expect(redactEvents([opened], seat)).toEqual([opened]);
    }
  });

  it("未知 kind 当场炸(零兜底:新增事件必须先登记隐私档位)", () => {
    const future = {
      kind: "futureKind",
      someField: 1,
      seat: 0,
      round: 1,
      turn: 1,
    } as unknown as GameEvent;
    expect(() => redactEvents([future], 0)).toThrow(/未登记隐私档位/);
  });

  it("纯函数:不改输入批", () => {
    const batch = [
      ev(0, { kind: "jinnangAnnounced", cardId: "横征暴敛", targetSeats: [1] }),
      ev(0, {
        kind: "reactionOpened",
        seq: 1,
        view: {
          kind: "jinnang",
          cardId: "横征暴敛",
          userSeat: 0,
          targets: { kind: "seat", ids: [1, 2] },
          queriedBySeat: [1, 2],
          windowMs: 15000,
        },
      }),
    ];
    const before = JSON.stringify(batch);
    redactEvents(batch, 2);
    expect(JSON.stringify(batch)).toBe(before);
  });
});

// ──────────────────────────── ② 摘要/校准投影复活路径 ────────────────────────────

const VALID_MAP_IDS = new Set(["guanzhong"]);
const testMapProvider = (_id: string): LoadedMap => MAP;

/** 开一局已进 Playing 的双人类房(seat0=host / seat1=guest;发牌在 finishSetup)。 */
async function roomAtPlaying() {
  const reg = new RoomRegistry(new MemoryRoomPersistence());
  const created = reg.createRoom({
    seatCount: 2,
    botIdx: new Set(),
    hostConfig: { seed: 42 },
  });
  const roomId = created.room.roomId;
  reg.joinSeat(roomId);
  reg.setMap(roomId, "guanzhong", created.token, VALID_MAP_IDS);
  await reg.startGame(roomId, created.token, undefined, testMapProvider);
  const e = reg.get(roomId)!.engine!;
  for (let i = 0; i < 20 && e.phase === "Setup"; i++)
    await submitCapitalForSetup(reg, roomId, e.currentSetupPlayerIndex, e.offeredCapitals[0]);
  // 保证 host 手牌有内容可断言(起手 1 张之外再补)
  e.drawJinnang(0, 2);
  return { reg, roomId, token: created.token };
}

describe("clientView 带座位 · 摘要/校准投影复活(#381)", () => {
  it("guest 摘要:无 host 手牌内容、有 count;牌库只给数量;god-view 对照仍全量", async () => {
    const { reg, roomId } = await roomAtPlaying();
    const room = reg.get(roomId)!;
    const online = new Set([0, 1]);
    const guestSummary = clientView(room, online, 1) as Record<string, any>;
    const hostSummary = clientView(room, online, 0) as Record<string, any>;
    const god = room.engine!.snapshot();
    // 他人(座位 0)手牌内容不出网:guest/host 视角互裁,god-view 照旧(重放/调试语义)
    expect(guestSummary.players[0].jinnangHand).toEqual([]);
    expect(hostSummary.players[1].jinnangHand).toEqual([]);
    expect(god.players[0].jinnangHand.length).toBeGreaterThan(0);
    // 数量走引擎态照发(公开信息)
    expect(guestSummary.players[0].jinnangHandCount).toBe(god.players[0].jinnangHand.length);
    // 自己恒全量
    expect(guestSummary.players[1].jinnangHand).toEqual(god.players[1].jinnangHand);
    // 牌库牌序只裁不给,剩余数照发;弃牌堆(明置)原样
    expect(guestSummary).not.toHaveProperty("jinnangDeck");
    expect(guestSummary.jinnangDeckCount).toBe(god.jinnangDeckCount);
    expect(guestSummary.jinnangDeckCount).toBeGreaterThan(0);
    expect(guestSummary.jinnangDiscard).toEqual(god.jinnangDiscard);
    // 房间字段随车(客户端从任一消息得到完整房间态)
    expect(guestSummary.type).toBe("snapshot");
    expect(guestSummary.seatCount).toBe(2);
  });

  it("同名持技与换技从房间事件同步到两席，重连摘要给出同一份公开结果", async () => {
    const { reg, roomId, token } = await roomAtPlaying();
    const room = reg.get(roomId)!;
    const engine = room.engine!;
    const seats = new Set([0, 1]);
    try {
      const replicas = [...seats].map((seat) =>
        hydrateSeatReplica(JSON.parse(assembleDownlinkShot(room, seats, seat, [], true).snapshot)),
      );
      beginGameEventBatch(engine);
      engine.gainSkill(0, "yingzi");
      engine.gainSkill(1, "yingzi");
      engine.replaceSkill(0, "yingzi", "huogong");
      const expected = [
        [{ skillId: "huogong", lastFiredRound: null, marks: 0 }],
        [{ skillId: "yingzi", lastFiredRound: null, marks: 0 }],
      ];
      for (const [seat, replica] of replicas.entries()) {
        const shot = assembleDownlinkShot(room, seats, seat, engine.gameEvents, true);
        if (shot.events === null) throw new Error("持技变动没有下发事件");
        applySeatEventBatch(replica, JSON.parse(shot.events));
        expect(replica.snapshot.players.map((p) => p.heldSkills)).toEqual(expected);
        const reconnected = hydrateSeatReplica(JSON.parse(shot.snapshot));
        expect(reconnected.snapshot.players.map((p) => p.heldSkills)).toEqual(expected);
        expect(reconnected.snapshot).not.toHaveProperty("rngState");
        expect(reconnected.snapshot.players[1 - seat]).not.toHaveProperty("learnedSkillIds");
      }
    } finally {
      reg.dismissRoom(roomId, token);
    }
  });

  it("座位摘要与日志尾段隐去暗牌操作及询问身份，保留公开结算和行序", () => {
    const game = makeEngine();
    armPhase(game, { phase: "Playing", turnPhase: "AwaitingJinnang", activeIndex: 0 });
    giveJinnang(game, 0, ["连环计", "横征暴敛"]);
    giveJinnang(game, 1, ["识破诡计"]);
    const offset = game.log.length;

    game.submitCommand({ type: "useJinnang", cardId: "连环计" });
    game.submitCommand({ type: "useJinnang", cardId: "连环计", targets: [1] });
    game.submitCommand({ type: "useJinnang", cardId: "连环计" });
    game.submitCommand({ type: "useJinnang", cardId: "连环计", cancel: true });
    game.submitCommand({ type: "useJinnang", cardId: "横征暴敛" });
    game.submitCommand({
      type: "respondReaction",
      seat: 1,
      use: true,
      cardId: "半路杀出",
    });
    game.submitCommand({ type: "respondReaction", seat: 1, use: false });
    game.submitCommand({ type: "useJinnang", cardId: null });

    const snapshot = projectSeatSummary(game, 2);
    const delta = assembleGameLogDelta(
      game,
      { rawOffset: offset, publicOffset: offset },
      123,
    ).message;
    if (delta === null) throw new Error("命令后缺少日志尾段");
    expect(delta.offset).toBe(offset);
    expect(delta.lines).toEqual(snapshot.log.slice(offset));
    expect(
      delta.lines.filter((line) => line.category === "cmd").map((line) => JSON.parse(line.detail)),
    ).toEqual([
      { type: "respondReaction", use: true },
      { type: "respondReaction", use: false },
    ]);
    const visible = JSON.stringify(snapshot.log);
    expect(visible).not.toContain("连环计");
    expect(visible).not.toContain("半路杀出");
    expect(visible).not.toContain("queried=p1");
    expect(visible).toContain("queriedCount=1");
    expect(visible).not.toContain("jinnangCancel");
    expect(visible).toContain("jinnangPass player=p0");
    expect(visible).toContain("[警告] 命令与当前操作步骤不符");
    expect(visible).toContain("jinnangUse player=p0 card=横征暴敛");
    const authority = JSON.stringify(game.log);
    expect(authority).toContain("warn: 目标段命令与载荷不符:连环计");
    expect(authority).toContain("半路杀出");
    expect(authority).toContain("queried=p1");
  });

  it("座位提交返回公开的权威拒绝理由并保留局面与日志", async () => {
    const { reg, roomId, token } = await roomAtPlaying();
    const room = reg.get(roomId)!;
    const game = room.engine!;

    async function expectSubmissionRejection(
      cmd: PlayerSubmission["cmd"],
      requestId: number,
      reasonCode: PlayerSubmissionRejection["reasonCode"],
      reason: string,
    ): Promise<void> {
      const seat = game.decisionOwner;
      const { decisionPoint } = assembleDownlinkShot(
        room,
        new Set(),
        seat,
        [],
        false,
      ).decisionCursor;
      if (decisionPoint === null) throw new Error("拒绝用例缺少决策点");
      const submissionId = `拒绝-${requestId}`;
      const rawOffset = game.log.length;
      const observer = 1 - seat;
      const publicLog = projectSeatSummary(game, observer).log;
      const receipts: unknown[] = [];
      const result = await dispatchInbound(
        submissionMsg({ roomId, seat, submissionId, decisionPoint, cmd }, requestId),
        {
          submit: (message) => reg.submitFromSeat(roomId, seat, message),
        },
        { sendCommandResult: (raw) => receipts.push(JSON.parse(raw) as unknown) },
      );
      expect(result).toEqual({ ok: true, requestId });
      expect(receipts).toEqual([
        {
          type: "submissionResult",
          requestId,
          submissionId,
          outcome: "rejected",
          reasonCode,
          reason,
        },
      ]);
      expect(game.log).toHaveLength(rawOffset);
      expect(projectSeatSummary(game, observer).log).toEqual(publicLog);
      expect(
        assembleGameLogDelta(game, { rawOffset, publicOffset: publicLog.length }, 15).message,
      ).toBeNull();
    }

    try {
      const buyerSeat = game.activeIndex;
      const turnNumber = game.turnNumber;
      const city = MAP.properties.find(
        ({ id, purchasePrice }) => purchasePrice > 0 && game.findOwner(id) === null,
      );
      if (city === undefined) throw new Error("缺少可用于购地的无主城");
      setCash(game, buyerSeat, 0);
      placePlayer(game, buyerSeat, game.tileIndexOfProperty(city.id));
      armPhase(game, { turnPhase: "AwaitingDecision" });
      armLanding(game, { kind: "PropertyAvailable", propertyId: city.id });
      await expectSubmissionRejection({ type: "buyProperty" }, 85, "insufficientFunds", "银两不足");
      expect(game.findOwner(city.id)).toBeNull();
      expect(game.players[buyerSeat].cash).toBe(0);
      expect(game.pendingLand).toEqual({ kind: "PropertyAvailable", propertyId: city.id });
      expect(game.activeIndex).toBe(buyerSeat);
      expect(game.turnNumber).toBe(turnNumber);

      const seat = game.activeIndex;
      game.gainSkill(seat, "fangzhu");
      setStamina(game, seat, 30);
      await expectSubmissionRejection(
        { type: "respondSkillChoice", seat, use: true, targetSeat: game.players.length },
        86,
        "invalidCandidate",
        "本次技能没有此候选目标",
      );
      expect(game.turnPhase).toBe("AwaitingSkillChoice");
      game.respondSkillChoice(seat, false);

      const capitalId = game.board.at(game.activePlayer.capitalIndex).propertyId;
      if (capitalId === null) throw new Error("开局后缺少都城");
      armDebt(game, game.activePlayer.cash + 1, null);
      await expectSubmissionRejection(
        { type: "confirmBankruptcySettle", assets: [{ kind: "property", id: capitalId }] },
        87,
        "invalidCandidate",
        "都城不可变卖",
      );
      expect(game.turnPhase).toBe("AwaitingBankruptcySettle");
    } finally {
      reg.dismissRoom(roomId, token);
    }
  });

  it("座位日志仅保留公开命令字段，权威警告原文留在服务器", () => {
    const game = makeEngine();
    game.beginCapitalSelection();
    const offset = game.log.length;
    const seat = game.currentSetupPlayerIndex;
    const tileIndex = game.offeredCapitals[0];
    expect(game.pickCapital(seat, tileIndex).ok).toBe(true);
    armPhase(game, { phase: "Playing", turnPhase: "Roll", activeIndex: 0 });
    const trade = {
      type: "resolveTreasureOwner",
      action: { type: "fair", treasureId: "seal-1", token: "nested-extra-field" },
      wsUrl: "command-extra-field",
    } as const;
    game.submitCommand(trade);
    game.submitCommand({
      type: "resolveTreasureOwner",
      action: { type: "premium", treasureId: "unrecognized-treasure" },
    });
    game.submitCommand({
      type: "useSkill",
      skillId: "unrecognized-skill",
    });
    game.submitCommand({ type: "useSkill", skillId: "huogong" });
    game.submitCommand({
      type: "confirmBankruptcySettle",
      assets: [
        { kind: "treasure", id: "unrecognized-treasure" },
        { kind: "treasure", id: "seal-1" },
        { kind: "property", id: "unrecognized-property" },
      ],
    });
    game.warn("AI 无可选都城,跳过");

    const projected = projectSeatSummary(game, 1).log.slice(offset);
    expect(
      assembleGameLogDelta(game, { rawOffset: offset, publicOffset: offset }, 10).message?.lines,
    ).toEqual(projected);
    expect(projected).toHaveLength(game.log.length - offset - 2);
    expect(
      projected.filter((line) => line.category === "cmd").map((line) => JSON.parse(line.detail)),
    ).toEqual([
      { type: "pickCapital", seat, tileIndex },
      { type: "resolveTreasureOwner", action: { type: "fair", treasureId: "seal-1" } },
      { type: "resolveTreasureOwner", action: { type: "premium" } },
      {
        type: "confirmBankruptcySettle",
        assets: [{ kind: "treasure" }, { kind: "treasure", id: "seal-1" }, { kind: "property" }],
      },
    ]);
    const warnings = projected.filter((line) => line.brief.startsWith("[警告]"));
    expect(warnings.at(-1)).toMatchObject({
      category: "system",
      brief: "[警告] 对局产生警告，原文见服务器日志",
    });
    const authority = JSON.stringify(game.log);
    expect(authority).toContain("nested-extra-field");
    expect(authority).toContain("unrecognized-skill");
    expect(game.log.at(-1)?.detail).toBe("warn: AI 无可选都城,跳过");
  });
});

// ──────────────────────────── ③ 过滤 × 折叠咬合 ────────────────────────────

/** 三席副本引擎(同 event-fold.test 口径;三席为造 AOE 双询问窗:user 与被询问者分离)。 */
function makeEngine(targetNetWorth = 30000): GameEngine {
  const seats: SeatConfig[] = [
    { name: "A", isBot: false, guohao: "魏" },
    { name: "B", isBot: false, guohao: "蜀" },
    { name: "C", isBot: false, guohao: "吴" },
  ];
  return new GameEngine(MAP.board, MAP.catalog, createDice(7), {
    seats,
    targetNetWorth,
    startingCash: 10000,
    startingTreasures: 0,
  });
}

it("副本保留房间送达的选项，当次窥探不留牌面", async () => {
  const { reg, roomId, token } = await roomAtPlaying();
  const room = reg.get(roomId)!;
  const authority = room.engine!;
  try {
    armPhase(authority, { phase: "Playing", activeIndex: 0, turnPhase: "AwaitingJinnang" });
    giveJinnang(authority, 0, ["连环计", "火烧连营", "连环计"]);
    giveJinnang(authority, 1, ["识破诡计"]);
    const incoming: SnapshotMsg = JSON.parse(
      assembleDownlinkShot(room, new Set([0, 1]), 0, [], true).snapshot,
    );
    if (incoming.decisionOptions?.kind !== "playJinnang") throw new Error("缺少出牌授权");
    // 替代权威本次只授予「连环计」右牌位和跳过。
    const choices = incoming.choices.filter(
      (option) => option.handIndex === 2 || option.id === "pass",
    );
    const decisionOptions = { ...incoming.decisionOptions, choices };
    const replica = hydrateSeatReplica({ ...incoming, choices, decisionOptions });
    const peek = ev(0, {
      kind: "peekApplied",
      viewerSeat: 0,
      targetSeat: 1,
      cardId: "军情密探",
      hand: ["识破诡计"],
    });
    const frame: EventBatchMsg = {
      type: "events",
      progress: seatProgressOf(authority),
      decisionPoint: incoming.decisionPoint,
      decisionOptions,
      decisionDetails: { choices, roundSkillDraft: null },
      events: [peek],
    };
    expect(replica.snapshot.choices).toEqual(choices);
    applySeatEventBatch(replica, frame);

    expect(replica.snapshot.choices).toEqual(choices);
    expect(replica.decision.decisionOptions).toEqual(decisionOptions);
    expect(replica.snapshot.events).toMatchObject([
      { kind: "peekApplied", targetSeat: 1, hand: [] },
    ]);
    expect(replica.snapshot.players[1].jinnangHand).toEqual([]);
    expect(replica.snapshot).not.toHaveProperty("rngState");
  } finally {
    reg.dismissRoom(roomId, token);
  }
});

it("开局事件只给本席起手牌面，起手珍宝和手牌张数公开", async () => {
  const { reg, roomId, token } = await roomAtPlaying();
  const room = reg.get(roomId)!;
  try {
    for (const seat of [0, 1]) {
      const frame: EventBatchMsg = JSON.parse(
        assembleDownlinkShot(room, new Set([0, 1]), seat, room.engine!.gameEvents, false).events!,
      );
      const opened = frame.events.find((event) => event.kind === "gameStarted");
      if (opened === undefined) throw new Error("缺少开局事件");
      expect(opened.openingAssets[seat].jinnangHand).toHaveLength(
        opened.openingAssets[seat].jinnangHandCount,
      );
      expect(opened.openingAssets[1 - seat]).not.toHaveProperty("jinnangHand");
      expect(opened.openingAssets[1 - seat].jinnangHandCount).toBeGreaterThan(0);
      expect(opened.openingAssets[1 - seat].treasures).toEqual(
        room.engine!.players[1 - seat].treasures,
      );
    }
  } finally {
    reg.dismissRoom(roomId, token);
  }
});

it("反应窗跨两次应答与重新水合保持逐席可见性", () => {
  const engine = makeEngine();
  armPhase(engine, { phase: "Playing", turnPhase: "AwaitingJinnang", activeIndex: 2 });
  giveJinnang(engine, 2, ["横征暴敛"]);
  for (const seat of [0, 1]) giveJinnang(engine, seat, ["识破诡计"]);
  engine.submitCommand({ type: "useJinnang", cardId: "横征暴敛" });
  const mine = seatReplicaForTest(engine, 1);
  const spectator = seatReplicaForTest(engine, 2);
  const myWindow = mine.snapshot.pendingReaction!.view;
  expect(myWindow).toMatchObject({ queriedBySeat: [-1, 1] });
  expect([1, 0, -1].map((seat) => reactionQueriesSeat(myWindow, seat))).toEqual([
    true,
    false,
    false,
  ]);
  expect(spectator.snapshot.pendingReaction?.view).toMatchObject({ queriedBySeat: [-1, -1] });
  expect(reactionQueriesSeat(spectator.snapshot.pendingReaction!.view, 2)).toBe(false);

  engine.submitCommand({ type: "respondReaction", seat: 0, use: false });
  applySeatEventsForTest(mine, engine, 1);
  applySeatEventsForTest(spectator, engine, 2);
  expect(mine.snapshot.pendingReaction?.answers).toEqual([{ seat: 0, use: false }]);
  expect(spectator.snapshot.pendingReaction?.answers).toEqual([{ seat: 0, use: false }]);
  const rejoined = seatReplicaForTest(engine, 1);
  expect(rejoined.snapshot.pendingReaction?.answers).toEqual(
    mine.snapshot.pendingReaction?.answers,
  );

  engine.submitCommand({ type: "respondReaction", seat: 1, use: false });
  applySeatEventsForTest(rejoined, engine, 1);
  expect(rejoined.snapshot.pendingReaction).toBeNull();
});
