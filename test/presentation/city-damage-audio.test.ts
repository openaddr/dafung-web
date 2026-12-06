import { expect, it } from "bun:test";
import { createExtractCursors, extractBatchEvents } from "@app/fx/event-extract";
import { present } from "@app/fx/orchestrator";
import { createMemorySink } from "@app/fx/sinks";
import { GameEngine, type GameCommand } from "@dafung/core/engine/authority";
import { loadMap } from "@dafung/core/engine/board-loader";
import { createDice } from "@dafung/core/engine/dice";
import { beginGameEventBatch } from "@dafung/core/engine/game-events";
import {
  armDebt,
  armPhase,
  giveJinnang,
  grantProperty,
  placePlayer,
  setCash,
  setDefense,
} from "@dafung/core/engine/planter";
import { readWarReport } from "@dafung/core/protocol/seat-queries";
import { appendSeatReplicaLog } from "@dafung/core/protocol/seat-replica";
import { encodeDownlink } from "@dafung/core/protocol/wire";
import { assembleGameLogDelta } from "@dafung/core/room/seat-projection";
import guanzhong from "../../packages/core/maps/guanzhong.json";
import { applySeatEventsForTest, seatReplicaForTest } from "../online/seat-replica-fixture";
import { answerRoundSkillDraft } from "../round-skill-answers";

const { board, catalog } = loadMap(guanzhong);
const JINYANG = "prop-jinyang";
const YOUZHOU = "prop-youzhou";
const citySounds = new Set(["cityHit", "cityBreach", "cityConquest"]);

function makeEngine(): GameEngine {
  return new GameEngine(board, catalog, createDice(7), {
    seats: ["魏", "蜀", "吴"].map((guohao) => ({ name: guohao, guohao, isBot: false })),
    targetNetWorth: 30000,
    startingCash: 10000,
    startingTreasures: 0,
  });
}

async function play(engine: GameEngine) {
  const sink = createMemorySink();
  await present(extractBatchEvents(engine, engine.gameEvents), sink);
  return sink.calls;
}

it.each([
  { defense: 20, sound: "cityHit", cashAward: 50 },
  { defense: 1, sound: "cityBreach", cashAward: 55 },
])("火攻把都城防御值从 $defense 扣低时播放 $sound", async ({ defense, sound, cashAward }) => {
  const engine = makeEngine();
  engine.beginCapitalSelection();
  while (engine.phase === "Setup")
    engine.pickCapital(engine.currentSetupPlayerIndex, engine.firstAvailableCapitalIndex());
  const capital = engine.players[1].capitalIndex;
  const propertyId = engine.board.at(capital).propertyId!;
  armPhase(engine, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
  engine.gainSkill(0, "huogong");
  placePlayer(engine, 0, capital);
  setDefense(engine, 1, propertyId, defense);
  setCash(engine, 1, 101);

  const command = { type: "useSkill", skillId: "huogong" } as const;
  engine.submitCommand(command);
  engine.submitCommand({ ...command, targets: [capital] });
  const calls = await play(engine);
  expect(calls.filter((call) => call.op === "sound" || call.op === "cashFly")).toMatchObject([
    { op: "sound", event: sound },
    ...(defense === 1 ? [{ op: "sound", event: "pay" }] : []),
    { op: "cashFly", amount: cashAward, arrivalCues: [{ event: "coin" }] },
  ]);
  expect(engine.findOwner(propertyId)).toBe(engine.players[1]);
});

it("火烧连营攻陷都城时，结算与战报显示实扣、即时奖励和座次分银", async () => {
  const engine = makeEngine();
  engine.beginCapitalSelection();
  while (engine.phase === "Setup")
    engine.pickCapital(engine.currentSetupPlayerIndex, engine.firstAvailableCapitalIndex());
  for (const [seat] of engine.players.entries()) giveJinnang(engine, seat, []);

  const owner = 1;
  const { capitalIndex } = engine.players[owner];
  const { propertyId } = engine.board.at(capitalIndex);
  setDefense(engine, owner, propertyId, 6);
  setCash(engine, owner, 11);
  armPhase(engine, { activeIndex: 2, turnPhase: "AwaitingJinnang" });
  giveJinnang(engine, 2, ["投石"]);
  engine.submitCommand({ type: "useJinnang", cardId: "投石" });
  engine.submitCommand({ type: "useJinnang", cardId: "投石", targets: [capitalIndex] });

  armPhase(engine, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
  giveJinnang(engine, 0, ["火烧连营"]);
  engine.submitCommand({ type: "useJinnang", cardId: "火烧连营" });
  const replica = seatReplicaForTest(engine, 2);
  const logCursor = { rawOffset: engine.log.length, publicOffset: replica.snapshot.logCount };
  engine.submitCommand({ type: "useJinnang", cardId: "火烧连营", targets: [capitalIndex] });
  applySeatEventsForTest(replica, engine, 2);
  const { message } = assembleGameLogDelta(engine, logCursor, 0);
  if (message === null) throw new Error("火烧连营缺少公开战报");
  appendSeatReplicaLog(replica, JSON.parse(encodeDownlink(message)));

  const calls = await play(engine);
  const readout = calls.filter((call) => call.op === "citySettlement").at(-1)?.readout;
  const row = readout?.find((entry) => entry.kind === "city" && entry.tileIndex === capitalIndex);
  expect(row).toMatchObject({
    origin: "fireWall",
    holding: { seat: owner, defense: 0 },
    cash: [
      { seat: owner, amount: -5, kind: "capitalLoss" },
      { seat: 0, amount: 15, kind: "damage" },
      { seat: 0, amount: 3, kind: "pool" },
      { seat: 2, amount: 2, kind: "pool" },
    ],
  });
  const online = extractBatchEvents({ ...replica.snapshot, board }, replica.snapshot.events);
  expect(online.filter((event) => event.kind === "citySettlement").at(-1)?.readout).toEqual(
    readout,
  );
  for (const log of [
    engine.log.slice(logCursor.rawOffset),
    replica.snapshot.log.slice(logCursor.publicOffset),
  ]) {
    const report = readWarReport(log).flatMap(({ offset, player }) => {
      const { detail, amount } = log[offset];
      if (amount === undefined || !detail.includes(`property=${propertyId} `)) return [];
      const [reason] = detail.split(" ", 1);
      return [{ reason, player, amount }];
    });
    expect(report).toEqual([
      { reason: "capitalConquestLoss", player: "蜀", amount: -5 },
      { reason: "cityDamageReward", player: "魏", amount: 15 },
      { reason: "cityConquestPoolReward", player: "魏", amount: 3 },
      { reason: "cityConquestPoolReward", player: "吴", amount: 2 },
    ]);
  }
});

it.each([
  ["扣防", 1, 6, "cityHit"],
  ["降级", 2, 1, "cityBreach"],
  ["攻陷", 1, 1, "cityConquest"],
] as const)("投石%s播放对应的城池受击声", async (_result, level, defense, sound) => {
  const engine = makeEngine();
  armPhase(engine, { phase: "Playing", activeIndex: 0, turnPhase: "AwaitingJinnang" });
  grantProperty(engine, 1, JINYANG, level);
  setDefense(engine, 1, JINYANG, defense);
  giveJinnang(engine, 0, ["投石"]);
  engine.submitCommand({ type: "useJinnang", cardId: "投石" });
  engine.submitCommand({ type: "useJinnang", cardId: "投石", targets: [1] });

  const calls = await play(engine);
  expect(calls.filter((call) => call.op === "sound" && citySounds.has(call.event))).toEqual([
    { op: "sound", event: sound },
  ]);
});

it.each([
  { cardId: "投石", shieldLoss: 3, defenseLoss: 0, reward: 0, sound: "jinnangAnnounce" },
  { cardId: "冲车", shieldLoss: 6, defenseLoss: 3, reward: 15, sound: "cityHit" },
])("$cardId 按实际扣盾与扣防播放攻城回执和战报", async (hit) => {
  const engine = makeEngine();
  grantProperty(engine, 1, JINYANG, 3);
  giveJinnang(engine, 1, ["布防"]);
  armPhase(engine, { phase: "Playing", activeIndex: 1, turnPhase: "AwaitingJinnang" });
  engine.submitCommand({ type: "useJinnang", cardId: "布防" });
  engine.submitCommand({ type: "useJinnang", cardId: "布防", targets: [1] });

  giveJinnang(engine, 0, [hit.cardId]);
  armPhase(engine, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
  engine.submitCommand({ type: "useJinnang", cardId: hit.cardId });
  engine.submitCommand({ type: "useJinnang", cardId: hit.cardId, targets: [1] });

  const calls = await play(engine);
  const readout = calls.filter((call) => call.op === "citySettlement").at(-1)?.readout;
  const loss = `扣盾 ${hit.shieldLoss} 点，扣防 ${hit.defenseLoss} 点`;
  expect(readout?.filter((entry) => entry.kind === "city")).toMatchObject([
    {
      tileIndex: 1,
      change: expect.stringContaining(loss),
      cash: hit.reward === 0 ? [] : [{ seat: 0, amount: hit.reward, kind: "damage" }],
    },
  ]);
  expect(calls.filter((call) => call.op === "sound")).toEqual([{ op: "sound", event: hit.sound }]);
  expect(engine.log.find((row) => row.detail.includes(`card=${hit.cardId} victim=`))).toMatchObject(
    {
      brief: expect.stringContaining(loss),
      detail: expect.stringContaining(
        `shieldLoss=${hit.shieldLoss} defenseLoss=${hit.defenseLoss}`,
      ),
    },
  );
});

it.each([
  { resolution: "放行", countered: false },
  { resolution: "反识破恢复", countered: true },
])("冲车 $resolution 后，重连与在线回执均归原出牌诸侯", ({ countered }) => {
  const engine = makeEngine();
  armPhase(engine, { phase: "Playing", activeIndex: 0, turnPhase: "AwaitingJinnang" });
  placePlayer(engine, 0, 0);
  placePlayer(engine, 1, 5);
  grantProperty(engine, 1, JINYANG, 1);
  giveJinnang(engine, 0, ["冲车", "识破诡计"]);
  giveJinnang(engine, 1, ["识破诡计"]);

  const cursors = createExtractCursors();
  function submit(command: GameCommand) {
    const reaction = engine.pendingReaction?.view ?? null;
    expect(engine.submitCommand(command)).toBeUndefined();
    return extractBatchEvents(engine, engine.gameEvents, undefined, null, cursors, null, reaction);
  }
  submit({ type: "useJinnang", cardId: "冲车", handIndex: 0 });
  const announced = submit({ type: "useJinnang", cardId: "冲车", handIndex: 0, targets: [1] });
  const line = announced.find((event) => event.kind === "jinnangPlayed")?.lines[0];
  const city = board.positionOf(1);
  expect(line).toMatchObject({ x2: city.x, y2: city.y });

  if (countered)
    submit({ type: "respondReaction", seat: 1, use: true, cardId: "识破诡计", handIndex: 0 });
  const reaction = engine.pendingReaction?.view ?? null;
  const settled = submit(
    countered
      ? { type: "respondReaction", seat: 0, use: true, cardId: "识破诡计", handIndex: 0 }
      : { type: "respondReaction", seat: 1, use: false },
  );
  const resumed = extractBatchEvents(
    engine,
    engine.gameEvents,
    undefined,
    null,
    createExtractCursors(),
    null,
    reaction,
  );
  for (const events of [settled, resumed]) {
    const readout = events.filter((event) => event.kind === "citySettlement").at(-1)?.readout;
    const receipt = readout
      ?.filter((entry) => entry.kind === "city")
      .find((entry) => entry.tileIndex === 1);
    const actor = receipt?.actorSeat == null ? null : engine.players[receipt.actorSeat].guohao;
    expect({ actor, receipt }).toMatchObject({
      actor: "魏",
      receipt: {
        origin: "jinnang",
        change: "防御 40 → 31 · 扣防 9 点",
        cash: [{ seat: 0, amount: 45, kind: "damage" }],
      },
    });
  }
});

it("燃烧按攻坚令与布防的实扣逐城结算，只有实际降级响碎石", async () => {
  const engine = makeEngine();
  armPhase(engine, { phase: "Playing", activeIndex: 0, turnPhase: "AwaitingJinnang" });
  grantProperty(engine, 1, JINYANG, 2);
  setDefense(engine, 1, JINYANG, 5);
  grantProperty(engine, 2, YOUZHOU, 1);
  setDefense(engine, 2, YOUZHOU, 6);
  giveJinnang(engine, 0, ["火烧连营"]);
  engine.submitCommand({ type: "useJinnang", cardId: "火烧连营" });
  engine.submitCommand({ type: "useJinnang", cardId: "火烧连营", targets: [1] });

  function finishTurn() {
    armPhase(engine, { turnPhase: "AwaitingDecision" });
    expect(engine.submitCommand({ type: "endDecision" })).toBeUndefined();
  }
  finishTurn();
  finishTurn();
  giveJinnang(engine, 2, ["布防", "布防"]);
  armPhase(engine, { turnPhase: "AwaitingJinnang" });
  for (let i = 0; i < 2; i++) {
    engine.submitCommand({ type: "useJinnang", cardId: "布防" });
    engine.submitCommand({ type: "useJinnang", cardId: "布防", targets: [2] });
  }
  finishTurn();
  answerRoundSkillDraft(engine);
  giveJinnang(engine, 0, ["攻坚令"]);
  armPhase(engine, { turnPhase: "AwaitingJinnang" });
  expect(engine.submitCommand({ type: "useJinnang", cardId: "攻坚令" })).toBeUndefined();
  finishTurn();

  const calls = await play(engine);
  const readout = calls.filter((call) => call.op === "citySettlement").at(-1)?.readout;
  expect({
    ticks: engine.gameEvents.filter((event) => event.kind === "propertyBurningTicked"),
    damage: engine.gameEvents.filter((event) => event.kind === "propertyDamaged"),
    effects: calls.filter(
      (call) => call.op === "burningPulse" || (call.op === "sound" && citySounds.has(call.event)),
    ),
    cities: readout?.filter((entry) => entry.kind === "city"),
  }).toMatchObject({
    ticks: [
      { propertyId: JINYANG, actualDamage: 2, shieldLoss: 0 },
      { propertyId: YOUZHOU, actualDamage: 0, shieldLoss: 2 },
    ],
    damage: [
      { propertyId: JINYANG, impact: "demolished", defenseLoss: 2, shieldLoss: 0 },
      { propertyId: YOUZHOU, impact: null, defenseLoss: 0, shieldLoss: 2 },
    ],
    effects: [
      { op: "burningPulse", tileIndex: 1, actualDamage: 2 },
      { op: "sound", event: "cityBreach" },
    ],
    cities: [
      {
        tileIndex: 1,
        change: "燃烧到期，2 → 1 级 · 扣防 2 点",
        cash: [{ seat: 0, amount: 10, kind: "damage" }],
      },
      {
        tileIndex: 2,
        change: "燃烧到期，扣盾 2 点，扣防 0 点",
        holding: { defense: 3, shield: { points: 10 }, burning: { marks: 2 } },
        cash: [],
      },
    ],
  });
  expect(engine.log.filter(({ detail }) => detail.startsWith("cityBurningTick "))).toMatchObject([
    { brief: expect.stringContaining("燃烧到期，扣防 2 点") },
    { brief: expect.stringContaining("燃烧到期，扣盾 2 点，扣防 0 点") },
  ]);
  expect(
    engine.players[2].properties.find((holding) => holding.propertyId === YOUZHOU),
  ).toMatchObject({
    defense: 3,
    burning: { marks: 2, progress: 0 },
  });

  finishTurn();
  const expiry = (await play(engine)).filter((call) => call.op === "citySettlement").at(-1);
  expect(expiry?.readout).toContainEqual(
    expect.objectContaining({ kind: "notice", text: "「幽州」护盾到期，清除 10 点" }),
  );
  expect(engine.log.find((row) => row.detail.includes("reason=expired amount=10"))).toMatchObject({
    brief: expect.stringContaining("「幽州」护盾到期，清除 10 点"),
  });
  expect(engine.matchStatistics.seats[2].city).toMatchObject({ blocked: 2, taken: 3 });
});

it("破产使城池回到无主并播放倒旗演出", async () => {
  const engine = makeEngine();
  armPhase(engine, { phase: "Playing", activeIndex: 0, turnPhase: "AwaitingJinnang" });
  grantProperty(engine, 0, JINYANG, 2);
  giveJinnang(engine, 0, ["布防"]);
  engine.submitCommand({ type: "useJinnang", cardId: "布防" });
  engine.submitCommand({ type: "useJinnang", cardId: "布防", targets: [1] });
  const granted = (await play(engine)).filter((call) => call.op === "citySettlement").at(-1);
  expect(granted?.readout).toContainEqual(
    expect.objectContaining({ kind: "notice", text: "「晋阳」获得 6 点护盾，现有 6 点" }),
  );

  armDebt(engine, 20000, 1);
  engine.submitCommand({ type: "declareBankruptcy" });

  const calls = await play(engine);
  expect(
    calls.filter(
      (call) =>
        call.op === "announceTile" ||
        call.op === "bankruptCeremony" ||
        (call.op === "sound" && citySounds.has(call.event)),
    ),
  ).toMatchObject([
    { op: "announceTile", tileIndex: 1, level: null, ownerChanged: true, ownerColorIndex: null },
    { op: "bankruptCeremony", playerId: engine.players[0].id },
  ]);
  expect(calls.filter((call) => call.op === "citySettlement").at(-1)?.readout).toContainEqual(
    expect.objectContaining({ kind: "notice", text: "「晋阳」归属变更，清除 6 点护盾" }),
  );
  expect(
    engine.log.find((row) => row.detail.includes("reason=ownershipChanged amount=6")),
  ).toMatchObject({ brief: expect.stringContaining("「晋阳」归属变更，清除 6 点护盾") });
  expect(engine.matchStatistics.seats[0].city.blocked).toBe(0);
});

it("外敌乘虚的城损回执、战报和奖励取自同一笔扣盾与扣防", async () => {
  const engine = makeEngine();
  grantProperty(engine, 1, JINYANG, 3);
  giveJinnang(engine, 1, ["布防"]);
  armPhase(engine, { phase: "Playing", activeIndex: 1, turnPhase: "AwaitingJinnang" });
  engine.submitCommand({ type: "useJinnang", cardId: "布防" });
  engine.submitCommand({ type: "useJinnang", cardId: "布防", targets: [1] });

  armPhase(engine, { activeIndex: 0 });
  beginGameEventBatch(engine);
  engine.damageStamina(1, 100, 0);

  const loss = "扣盾 6 点，扣防 14 点";
  const readout = (await play(engine))
    .filter((call) => call.op === "citySettlement")
    .at(-1)?.readout;
  expect(readout?.filter((entry) => entry.kind === "city")).toMatchObject([
    {
      tileIndex: 1,
      change: expect.stringContaining(loss),
      cash: [{ seat: 0, amount: 70, kind: "damage" }],
    },
  ]);
  expect(engine.log.find((row) => row.detail.startsWith("cityExhaustionDamage "))).toMatchObject({
    brief: expect.stringContaining(loss),
    detail: expect.stringContaining("shieldLoss=6 defenseLoss=14"),
  });
});
