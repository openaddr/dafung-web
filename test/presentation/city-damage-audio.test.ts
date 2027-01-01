import { afterEach, expect, it } from "bun:test";
import { withGlobal } from "@sinonjs/fake-timers";
import type { StrikeFrame, StrikePlayback } from "@app/fx/city-strike";
import { readCashVisibility } from "@app/fx/cash-visibility";
import { visibleCityPlayers } from "@app/fx/city-visibility";
import { citySceneOf } from "@app/components/board/city-scene";
import type { SeatPlayer } from "@dafung/core/protocol/seat-record";
import { cardImpactMs, CITY_STRIKE } from "@app/fx/timings";
import { visibleStrikeAction } from "@app/fx/action-visibility";
import { PublicActions, readPublicActions } from "@app/fx/public-actions";
import { createExtractCursors, extractBatchEvents } from "@app/fx/event-extract";
import { queuePendingReceipts, useFxStore } from "@app/fx/fxStore";
import { useNetStore } from "@app/store/netStore";
import { cityChangePreview } from "@app/screens/game/jinnang-play";
import { SnapshotEffects } from "@app/net/snapshot-effects";
import { present, resetFxOrchestration } from "@app/fx/orchestrator";
import { createEngineSink, createMemorySink } from "@app/fx/sinks";
import { setAudio } from "@app/fx/audio";
import type { GameEngine, GameCommand } from "@dafung/core/engine/authority";
import { applyCityDamage } from "@dafung/core/engine/defense";
import { tileIndexOfProperty } from "@dafung/core/engine/board";
import {
  armDebt,
  armFirstTrend,
  armLanding,
  armPhase,
  armStratagem,
  giveJinnang,
  grantProperty,
  pinDice,
  placePlayer,
  setCash,
  setDefense,
  setTreasureDeck,
} from "@dafung/core/engine/planter";
import { TREASURES } from "@dafung/core/engine/treasures";
import { readSeatBoard, readWarReport } from "@dafung/core/protocol/seat-queries";
import { encodeDownlink } from "@dafung/core/protocol/wire";
import { assembleGameLogDelta } from "@dafung/core/room/seat-projection";
import { MAP } from "../../scripts/engine-helpers";
import { broadcastReceipts, recentReceipts } from "../broadcast-receipts";
import { makeFactionGame } from "../guanzhong-opening";
import { finishTurn, finishTurnAndDraft } from "../turn-end";
import { applySeatEventsForTest, seatReplicaForTest } from "../online/seat-replica-fixture";
import { recordAudio } from "../wiring/record-audio";

afterEach(resetFxOrchestration);

const { board, catalog } = MAP;
const JINYANG = "prop-jinyang";
const jinyangIndex = tileIndexOfProperty(board, JINYANG);
const neighbor = board.at(jinyangIndex + 1);
const citySounds = new Set([
  "cityHit",
  "ramHit",
  "fireBlast",
  "shieldHit",
  "fortify",
  "mend",
  "reinforce",
  "purify",
  "fireSweep",
  "cityBreach",
  "cityConquest",
]);

const makeEngine = () => makeFactionGame(["魏", "蜀", "吴"]);

function plaque(players: SeatPlayer[], playback: StrikePlayback, tile: number) {
  const city = readSeatBoard(visibleCityPlayers(players, playback, []), MAP).cities[tile];
  return { ...citySceneOf(city).state, seat: city.owner?.seat };
}

function balance(
  actions: PublicActions,
  players: SeatPlayer[],
  playback: StrikePlayback,
  seat: number,
) {
  const cash = readCashVisibility(actions.store.getState(), players, {
    playback,
    progress: null,
    changes: [],
    supplies: [],
  });
  const held = cash.heldBalances.get(seat);
  return held === undefined ? players[seat].cash : held;
}

function cityReceipts(engine: GameEngine) {
  return recentReceipts(engine).filter((row) => row.kind === "city");
}

async function play(engine: GameEngine) {
  const sink = createMemorySink();
  await present(extractBatchEvents(engine, engine.gameEvents), sink);
  return sink.calls;
}

async function strikeTimeline(events: ReturnType<typeof extractBatchEvents>) {
  const clock = withGlobal(globalThis).install({
    toFake: ["setTimeout", "clearTimeout", "performance"],
  });
  const sounds: [string, number][] = [];
  const frames: { at: number; frame: StrikeFrame }[] = [];
  let restoredAt: number | undefined;
  const stop = useFxStore.subscribe(
    (state) => state.publicCards?.table,
    (table) => {
      if (table?.stage === "restored") restoredAt = clock.now;
    },
  );
  const { showStrike } = createEngineSink();
  try {
    const playback = present(events, {
      ...createMemorySink(),
      playSound(event) {
        sounds.push([event, clock.now]);
      },
      showStrike(frame, hold, signal) {
        if (frame.loss) frames.push({ at: clock.now, frame });
        return showStrike(frame, hold, signal);
      },
    });
    await clock.runAllAsync();
    await playback;
    return { sounds, frames, restoredAt };
  } finally {
    stop();
    clock.uninstall();
  }
}

function prepareCapitalFireBlast(defense: number) {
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
  return { engine, command, capital, propertyId };
}

it("同一击先揭晓空城计保城，再随收牌揭晓草船借箭，查阅不提前显示结果", () => {
  const engine = makeEngine();
  armPhase(engine, { phase: "Playing", activeIndex: 0, turnPhase: "AwaitingJinnang" });
  grantProperty(engine, 1, JINYANG, 1);
  setDefense(engine, 1, JINYANG, 3);
  engine.gainSkill(1, "kongchengji");
  engine.gainSkill(1, "caochuanjiejian");
  giveJinnang(engine, 0, ["投石"]);
  const { submit, replica } = watchJinyang(engine);
  const card = { type: "useJinnang", cardId: "投石" } as const;
  const pending = submit(card, { ...card, targets: [jinyangIndex] }).filter(
    (event) => event.kind === "strikeResult",
  );
  const publicActions = new PublicActions();
  publicActions.accept({ ...replica.snapshot, board }, replica.snapshot.events, pending);
  const action = publicActions.store.getState()[0].actions[0];
  const notices = (hit: boolean, seq: number) =>
    visibleStrikeAction(action, { pending: hit ? [] : pending, frame: null }, seq)
      .receipts.flatMap((row) => (row.kind === "notice" ? [row.title] : []))
      .join(" ");
  expect(notices(false, action.id)).not.toContain("保留 1 点防御值");
  const hit = notices(true, action.strike!.seq);
  expect(hit).toContain("保留 1 点防御值");
  expect(hit).not.toContain("草船借箭");
  expect(notices(true, action.lastSeq)).toContain("草船借箭");
});

it("投石被空城计全部挡下仍公布本城零实扣，不播放退盾或扣防", async () => {
  const engine = makeEngine();
  armPhase(engine, { phase: "Playing", activeIndex: 0, turnPhase: "AwaitingJinnang" });
  grantProperty(engine, 1, JINYANG, 1);
  setDefense(engine, 1, JINYANG, 1);
  engine.gainSkill(1, "kongchengji");
  giveJinnang(engine, 0, ["投石"]);
  const { submit } = watchJinyang(engine);
  const card = { type: "useJinnang", cardId: "投石" } as const;
  const sink = createMemorySink();
  await present(submit(card, { ...card, targets: [jinyangIndex] }), sink);
  expect(sink.calls.filter((call) => call.op === "sound")).toEqual([]);
  expect(
    sink.calls.filter((call) => call.op === "siege" && call.frame.loss !== null),
  ).toMatchObject([
    {
      frame: {
        stage: "target",
        strike: { tileIndex: jinyangIndex },
        loss: { defense: 1, defenseLoss: 0, shieldLoss: 0, rewards: [] },
      },
    },
  ]);
});

it.each(["点燃", "到期"])("单城%s遇空城计且零实扣，火焰标记照常变化并撤下旧城况", async (step) => {
  const engine = makeEngine();
  armPhase(engine, { phase: "Playing", activeIndex: 0, turnPhase: "AwaitingJinnang", round: 2 });
  grantProperty(engine, 1, JINYANG, 1);
  setDefense(engine, 1, JINYANG, step === "点燃" ? 1 : 4);
  engine.gainSkill(1, "kongchengji");
  placePlayer(engine, 0, jinyangIndex);
  giveJinnang(engine, 0, ["火烧连营"]);
  const { submit, replica } = watchJinyang(engine);
  const card = { type: "useJinnang", cardId: "火烧连营" } as const;
  let batch = submit(card, { ...card, targets: [jinyangIndex] });
  if (step === "到期") {
    for (let i = 0; i < 4; i++) {
      armPhase(engine, { turnPhase: "AwaitingDecision" });
      batch = submit({ type: "endDecision" });
    }
  }
  queuePendingReceipts(batch, false);
  expect(
    plaque(replica.snapshot.players, useFxStore.getState().strike, jinyangIndex),
  ).toMatchObject({
    fireMarks: step === "点燃" ? 0 : 3,
  });
  const { frames, sounds } = await strikeTimeline(batch);
  expect(sounds).toEqual([]);
  expect(useFxStore.getState().strike.pending).toBeEmpty();
  expect(frames).toMatchObject([
    {
      frame: {
        strike: { tileIndex: jinyangIndex },
        loss: {
          defense: 1,
          defenseLoss: 0,
          shieldLoss: 0,
          burning: { marks: step === "点燃" ? 3 : 2 },
        },
      },
    },
  ]);
});

it.each(["播放", "静显"])("火攻命中零防都城，跨批%s公开目标与零实扣，无声收尾", async (mode) => {
  const { engine, command, capital } = prepareCapitalFireBlast(0);
  const { submit, replica } = watchJinyang(engine);
  submit({ ...command, targets: [capital] });
  const state = { ...replica.snapshot, board };
  const positions = state.players.map(({ position }) => position);
  const fx = new SnapshotEffects(
    () => state,
    () => 2,
  );
  const sounds = recordAudio();
  const clock = withGlobal(globalThis).install({
    toFake: ["setTimeout", "clearTimeout", "performance"],
  });
  try {
    for (const batch of [state.events.slice(0, 1), state.events.slice(1)]) {
      useNetStore.getState().pushEventBatch(batch);
      fx.play(positions);
    }
    if (mode === "静显") {
      expect(useFxStore.getState().alignStrikes("reduce")).toEqual([]);
      expect(useFxStore.getState().strike.pending).toEqual([]);
      expect(useFxStore.getState().publicCards?.table).toMatchObject({
        kind: "skill",
        root: { seat: 0, skillId: "huogong" },
        targets: { ids: [capital] },
        stage: "played",
      });
    }
    await clock.runAllAsync();
    expect(useFxStore.getState().strike).toMatchObject({
      pending: [],
      frame: {
        stage: "target",
        strike: { cardId: "huogong", tileIndex: capital },
        loss: { defense: 0, defenseLoss: 0, shieldLoss: 0, rewards: [] },
      },
    });
    expect(useFxStore.getState().publicCards).toBeNull();
    expect(sounds).toEqual([]);
  } finally {
    fx.resetEventFace();
    clock.uninstall();
    setAudio(null);
  }
});

it.each([
  { defense: 20, sound: "fireBlast", cashAward: 50 },
  { defense: 1, sound: "cityBreach", cashAward: 55 },
])("火攻把都城防御值从 $defense 扣低，回都只恢复零防", async ({ defense, sound, cashAward }) => {
  const { engine, command, capital, propertyId } = prepareCapitalFireBlast(defense);
  const { submit, replica } = watchJinyang(engine);
  const events = submit({ ...command, targets: [capital] });
  const sink = createMemorySink();
  await present(events, sink);
  const { calls } = sink;
  if (defense === 1) {
    const pending = events.filter((event) => event.kind === "strikeResult");
    const publicActions = new PublicActions();
    publicActions.accept({ ...replica.snapshot, board }, replica.snapshot.events, pending);
    expect(balance(publicActions, replica.snapshot.players, { pending, frame: null }, 1)).toBe(101);
    const frames = calls.flatMap((call) => (call.op === "siege" ? [call.frame] : []));
    expect(frames.map(({ stage }) => stage)).toEqual([
      "source",
      "card",
      "target",
      "defense",
      "retained",
      "paid",
    ]);
    const retained = frames.find(({ stage }) => stage === "retained")!;
    expect(plaque(replica.snapshot.players, { pending, frame: retained }, capital)).toMatchObject({
      isCapital: true,
      ownerGuohao: "蜀",
      level: 1,
      defense: 0,
    });
    expect(retained.loss).toMatchObject({
      takeover: null,
      capitalLoss: { amount: 50, cashAfter: 51, toTreasury: false },
      rewards: [{ seat: 0, amount: 55 }],
    });
    expect(balance(publicActions, replica.snapshot.players, { pending, frame: retained }, 1)).toBe(
      51,
    );
    expect(replica.snapshot.players[1]).toMatchObject({ capitalIndex: capital, cash: 51 });
    const action = publicActions.store.getState()[0].actions[0];
    expect(visibleStrikeAction(action, { pending, frame: retained }).receipts).toContainEqual(
      expect.objectContaining({
        kind: "city",
        cash: [{ seat: 1, amount: -50, kind: "capitalLoss", toTreasury: false }],
      }),
    );
  }
  expect(calls.filter((call) => call.op === "sound" || call.op === "cashFly")).toMatchObject([
    { op: "sound", event: sound },
    ...(defense === 1 ? [{ op: "sound", event: "pay" }] : []),
    { op: "cashFly", amount: cashAward },
    { op: "sound", event: "coin" },
  ]);
  expect(engine.findOwner(propertyId)).toBe(engine.players[1]);

  armPhase(engine, { activeIndex: 1, turnPhase: "Roll" });
  placePlayer(engine, 1, (capital + board.count - 1) % board.count);
  pinDice(engine, "march", [3]);
  const returning = watchJinyang(engine);
  const positions = returning.replica.snapshot.players.map(({ position }) => position);
  const arrival = returning.submit({ type: "rollAndMove" });
  const restored = arrival.filter((event) => event.kind === "strikeResult");
  if (defense === 1) {
    expect(returning.replica.snapshot.players[1]).toMatchObject({
      capitalIndex: capital,
      cash: 1051,
      properties: [{ propertyId, defense: 40, damageRanking: [] }],
    });
    expect(arrival.find((event) => event.kind === "marchReadout")).toMatchObject({
      readout: { tileIndex: capital, capitalHalt: true },
    });
    const state = { ...returning.replica.snapshot, board };
    const idle = Promise.withResolvers<void>();
    const fx = new SnapshotEffects(
      () => state,
      () => 2,
      idle.resolve,
    );
    try {
      useNetStore.getState().pushEventBatch(state.events);
      fx.play(positions);
      useFxStore.getState().alignStrikes();
      await idle.promise;
      expect(useFxStore.getState().strike.frame).toMatchObject({
        aligned: true,
        stage: "restore",
        strike: { tileIndex: capital },
        loss: { owner: 1, beforeDefense: 0, restored: 40, rankingCleared: true },
      });
    } finally {
      fx.resetEventFace();
    }
  } else {
    expect(restored).toEqual([]);
  }
});

it("火烧连营误伤己都城，碎石后才揭晓零实扣，不响付款", async () => {
  const engine = makeEngine();
  engine.beginCapitalSelection();
  while (engine.phase === "Setup")
    engine.pickCapital(engine.currentSetupPlayerIndex, engine.firstAvailableCapitalIndex());
  const owner = 1;
  const tile = engine.players[owner].capitalIndex;
  setDefense(engine, owner, board.at(tile).propertyId, 1);
  setCash(engine, owner, 1);
  armPhase(engine, { activeIndex: owner, turnPhase: "AwaitingJinnang" });
  for (const seat of engine.players.keys())
    giveJinnang(engine, seat, seat === owner ? ["火烧连营"] : []);
  const card = { type: "useJinnang", cardId: "火烧连营" } as const;
  const { submit } = watchJinyang(engine);
  const { sounds, frames } = await strikeTimeline(submit(card, { ...card, targets: [tile] }));
  const retained = frames.find(({ frame }) => frame.stage === "retained")!;
  expect(retained.frame.loss).toMatchObject({ owner, defense: 0, capitalLoss: null });
  expect(sounds.map(([sound]) => sound)).toEqual(["fireSweep", "cityBreach"]);
  expect(retained.at).toBeGreaterThan(sounds[1][1]);
});

it("火烧连营攻陷都城时，结算与战报显示实扣、即时奖励和座次分银", async () => {
  const engine = makeEngine();
  engine.beginCapitalSelection();
  const owner = 1;
  while (engine.phase === "Setup") {
    const seat = engine.currentSetupPlayerIndex;
    const choice = engine.offeredCapitals.find(
      (index) =>
        seat !== owner ||
        [1, 2].every((step) => engine.findOwner(board.at(index + step).propertyId) === null),
    )!;
    expect(engine.pickCapital(seat, choice).ok).toBe(true);
  }
  for (const seat of engine.players.keys()) giveJinnang(engine, seat, []);
  const { capitalIndex } = engine.players[owner];
  // 火源都城和另一座有主城同拍受击，触发群攻的破防与留城演出。
  grantProperty(engine, 2, board.at(capitalIndex + 1).propertyId, 1);
  const { propertyId } = engine.board.at(capitalIndex);
  setDefense(engine, owner, propertyId, 6);
  setCash(engine, owner, 11);
  armPhase(engine, { activeIndex: 2, turnPhase: "AwaitingJinnang" });
  giveJinnang(engine, 2, ["投石"]);
  engine.submitCommand({ type: "useJinnang", cardId: "投石" });
  engine.submitCommand({ type: "useJinnang", cardId: "投石", targets: [capitalIndex] });

  armPhase(engine, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
  placePlayer(engine, 0, capitalIndex);
  giveJinnang(engine, 0, ["火烧连营"]);
  engine.submitCommand({ type: "useJinnang", cardId: "火烧连营" });
  const replica = seatReplicaForTest(engine, 2);
  const logCursor = { rawOffset: engine.log.length, publicOffset: replica.snapshot.logCount };
  engine.submitCommand({ type: "useJinnang", cardId: "火烧连营", targets: [capitalIndex] });
  applySeatEventsForTest(replica, engine, 2);
  const { message } = assembleGameLogDelta(engine, logCursor, 0);
  if (message === null) throw new Error("火烧连营缺少公开战报");
  replica.appendLog(JSON.parse(encodeDownlink(message)));

  const row = cityReceipts(engine).find((entry) => entry.tileIndex === capitalIndex);
  const online = extractBatchEvents({ ...replica.snapshot, board }, replica.snapshot.events);
  const history = readPublicActions(replica.snapshot, board, 1);
  const restored = broadcastReceipts(history).find(
    (entry) =>
      entry.kind === "city" && entry.origin === "fireWall" && entry.tileIndex === capitalIndex,
  );
  for (const receipt of [row, restored]) {
    expect(receipt).toMatchObject({
      tileIndex: capitalIndex,
      origin: "fireWall",
      holding: { seat: owner, defense: 0 },
      cash: [
        { seat: owner, amount: -5, kind: "capitalLoss" },
        { seat: 0, amount: 15, kind: "damage" },
        { seat: 0, amount: 3, kind: "pool" },
        { seat: 2, amount: 2, kind: "pool" },
      ],
    });
  }
  const { sounds, frames } = await strikeTimeline(online);
  const pending = online.filter((event) => event.kind === "strikeResult");
  const breach = frames.find(({ frame }) => frame.stage === "capitalBreach")!;
  const retained = frames.find(({ frame }) => frame.stage === "retained")!;
  expect(sounds).toEqual([
    ["fireSweep", frames[0].at],
    ["cityBreach", breach.at],
    ["pay", retained.at],
  ]);
  const publicActions = new PublicActions();
  publicActions.accept({ ...replica.snapshot, board }, replica.snapshot.events, pending);
  const cash = (frame: StrikeFrame) =>
    balance(publicActions, replica.snapshot.players, { pending, frame }, owner);
  expect(cash(breach.frame)).toBe(11);
  expect(cash(retained.frame)).toBe(6);
  expect(retained.at).toBeGreaterThan(breach.at);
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
  ["降级", 3, 1, "cityBreach"],
  ["攻陷", 1, 1, "cityConquest"],
] as const)("投石%s播放对应的城池受击声", async (_result, level, defense, sound) => {
  const engine = makeEngine();
  armPhase(engine, { phase: "Playing", activeIndex: 0, turnPhase: "AwaitingJinnang" });
  grantProperty(engine, 1, JINYANG, level);
  setDefense(engine, 1, JINYANG, defense);
  giveJinnang(engine, 0, ["投石"]);
  const { submit, replica } = watchJinyang(engine);
  const card = { type: "useJinnang", cardId: "投石" } as const;
  const playback = submit(card, { ...card, targets: [jinyangIndex] });
  const sink = createMemorySink();
  await present(playback, sink);
  const { calls } = sink;
  if (level === 3) {
    const pending = playback.filter((event) => event.kind === "strikeResult");
    const plaques = calls.flatMap((call) =>
      call.op === "siege" && call.frame.loss !== null
        ? [plaque(replica.snapshot.players, { pending, frame: call.frame }, jinyangIndex)]
        : [],
    );
    expect(plaques.slice(0, 3)).toMatchObject([
      { level: 3, defense: 0 },
      { level: 2, defense: 0 },
      { level: 2, defense: 28 },
    ]);
  }
  expect(calls.filter((call) => call.op === "sound" && citySounds.has(call.event))).toEqual([
    { op: "sound", event: sound },
  ]);
});

it("富甲天下直接对齐城况时，旁观席仍能看见处变不惊的实际得银", async () => {
  const engine = makeEngine();
  armPhase(engine, { phase: "Playing", activeIndex: 2, round: 7 });
  armFirstTrend(engine, "富甲天下");
  finishTurn(engine);
  armPhase(engine, { turnPhase: "AwaitingJinnang" });
  grantProperty(engine, 1, JINYANG, 2);
  engine.gainSkill(1, "chubianbujing");
  giveJinnang(engine, 0, ["投石"]);
  const { submit, replica } = watchJinyang(engine);
  const card = { type: "useJinnang", cardId: "投石" } as const;
  const events = submit(card, { ...card, targets: [jinyangIndex] });
  const sink = createMemorySink();
  await present(events, sink, { strikeSignal: AbortSignal.abort() });
  expect(replica.snapshot.players[1].cash).toBe(10015);
  expect(useFxStore.getState().seatSkills.get(1)).toMatchObject({
    skillId: "chubianbujing",
    cash: 15,
  });
  expect(sink.calls.some(({ op }) => op === "cashFly")).toBe(false);
});

function attackJinyang(hand: string[], counter = false) {
  const engine = makeEngine();
  armPhase(engine, { phase: "Playing", activeIndex: 0 });
  finishTurn(engine);
  grantProperty(engine, 1, JINYANG, 3);
  giveJinnang(engine, 1, ["布防"]);
  armPhase(engine, { phase: "Playing", activeIndex: 1, turnPhase: "AwaitingJinnang" });
  engine.submitCommand({ type: "useJinnang", cardId: "布防" });
  engine.submitCommand({ type: "useJinnang", cardId: "布防", targets: [jinyangIndex] });

  placePlayer(engine, 0, board.at(jinyangIndex - 1).index);
  giveJinnang(engine, 0, hand);
  if (counter) giveJinnang(engine, 1, ["识破诡计"]);
  armPhase(engine, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
  return watchJinyang(engine);
}

function watchJinyang(engine: GameEngine) {
  const observer = 2;
  const replica = seatReplicaForTest(engine, observer);
  const cursors = createExtractCursors();
  const submit = (...commands: GameCommand[]) => {
    const before = replica.snapshot;
    const events = commands.flatMap((command) => {
      expect(engine.submitCommand(command)).toBeUndefined();
      return [...engine.gameEvents];
    });
    applySeatEventsForTest(replica, engine, observer, events);
    return extractBatchEvents(
      { ...replica.snapshot, board, previousPlayers: before.players },
      replica.snapshot.events,
      before.players.map(({ position }) => position),
      observer,
      cursors,
      null,
      before.pendingReaction,
    );
  };
  return { engine, replica, submit };
}

it("旁观席听到两次临阵磨枪，随后投石只响命中", async () => {
  const engine = makeEngine();
  armPhase(engine, { phase: "Playing", activeIndex: 0, turnPhase: "AwaitingJinnang" });
  grantProperty(engine, 1, JINYANG, 2);
  giveJinnang(engine, 0, ["临阵磨枪", "临阵磨枪", "投石"]);
  const { submit } = watchJinyang(engine);
  const hone = { type: "useJinnang", cardId: "临阵磨枪", handIndex: 0 } as const;
  const hit = { type: "useJinnang", cardId: "投石" } as const;
  const events = submit(hone, hone, hit, { ...hit, targets: [jinyangIndex] });
  const { sounds } = await strikeTimeline(events);
  expect(sounds.map(([event]) => event)).toEqual(["cityDamageBonus", "cityDamageBonus", "cityHit"]);
});

it("急行令紧接寻宝，旁观席在探宝判词接手时听到一次令箭", async () => {
  const engine = makeEngine();
  armPhase(engine, { phase: "Playing", activeIndex: 0, turnPhase: "AwaitingJinnang" });
  giveJinnang(engine, 0, ["急行令", "寻宝"]);
  setTreasureDeck(
    engine,
    TREASURES.filter(({ level }) => level === 7),
  );
  engine.dice.setRngState(45);
  const events = watchJinyang(engine).submit(
    { type: "useJinnang", cardId: "急行令" },
    { type: "useJinnang", cardId: "寻宝" },
  );
  const sounds = recordAudio();
  const clock = withGlobal(globalThis).install({
    toFake: ["setTimeout", "clearTimeout", "performance"],
  });
  try {
    await present(events, createEngineSink());
    expect(useFxStore.getState().treasureExploration?.outcome.kind).toBe("missed");
    expect(sounds).toEqual(["marchBonus"]);
    await clock.runAllAsync();
    expect(sounds).toEqual(["marchBonus"]);
  } finally {
    clock.uninstall();
    setAudio(null);
  }
});

function fortifyTwice(second: number) {
  const engine = makeEngine();
  armPhase(engine, { phase: "Playing", activeIndex: 1, turnPhase: "AwaitingJinnang" });
  const targets = [jinyangIndex, second];
  for (const tile of new Set(targets)) grantProperty(engine, 1, board.at(tile).propertyId, 1);
  placePlayer(engine, 1, jinyangIndex);
  giveJinnang(engine, 1, ["布防", "布防"]);
  const card = { type: "useJinnang", cardId: "布防", handIndex: 0 } as const;
  for (const tile of targets) {
    expect(engine.submitCommand(card)).toBeUndefined();
    expect(engine.submitCommand({ ...card, targets: [tile] })).toBeUndefined();
  }
  armPhase(engine, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
  placePlayer(engine, 0, jinyangIndex);
  return engine;
}

it("火攻只退盾，落线前续选直接揭晓格挡，不播器械或奖励", async () => {
  const engine = fortifyTwice(jinyangIndex);
  engine.gainSkill(0, "huogong");
  giveJinnang(engine, 0, ["急行令"]);
  const skill = { type: "useSkill", skillId: "huogong" } as const;
  const events = watchJinyang(engine).submit(skill, { ...skill, targets: [jinyangIndex] });
  const sounds = recordAudio();
  try {
    queuePendingReceipts(events, false);
    const playback = present(events, createEngineSink(), {
      strikeSignal: useFxStore.getState().strikeAbort.signal,
    });
    expect(useFxStore.getState().alignStrikes("input")).toEqual([]);
    await playback;
    expect(useFxStore.getState().strike.frame).toMatchObject({
      stage: "shield",
      loss: { beforeShield: 12, shield: 2, defenseLoss: 0 },
    });
    expect(sounds).toEqual(["shieldHit"]);
  } finally {
    setAudio(null);
  }
});

it("火烧连营两城只退盾，接着选牌仍先掠火再合响一次格挡", async () => {
  const engine = fortifyTwice(neighbor.index);
  giveJinnang(engine, 0, ["火烧连营", "投石"]);
  const { submit } = watchJinyang(engine);
  const fire = { type: "useJinnang", cardId: "火烧连营" } as const;
  const events = submit(fire, { ...fire, targets: [jinyangIndex] });
  const sounds = recordAudio();
  const clock = withGlobal(globalThis).install({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    queuePendingReceipts(events, false);
    useFxStore.getState().alignStrikes("input");
    expect(sounds).toEqual(["fireSweep"]);
    await clock.runAllAsync();
    expect(sounds).toEqual(["fireSweep", "shieldHit"]);
  } finally {
    clock.uninstall();
    setAudio(null);
  }
});

it("草选修缮只补本城缺口，连续布防从上一张实际留下的盾开始", () => {
  const engine = makeEngine();
  armPhase(engine, { phase: "Playing", activeIndex: 0, turnPhase: "AwaitingJinnang" });
  grantProperty(engine, 0, JINYANG, 3);
  giveJinnang(engine, 0, ["布防", "布防", "修缮"]);
  const preview = (cardId: string) => {
    const { snapshot } = seatReplicaForTest(engine, 0);
    const city = readSeatBoard(snapshot.players, { board, catalog }).cities[jinyangIndex];
    return cityChangePreview(cardId, city, snapshot)!.reading;
  };
  setDefense(engine, 0, JINYANG, 19);
  expect(preview("修缮")).toContain("19→20");
  setDefense(engine, 0, JINYANG, 8);
  expect(preview("修缮")).toContain("8→17");
  expect(preview("布防")).toContain("0→6");
  const card = { type: "useJinnang", cardId: "布防", handIndex: 0 } as const;
  engine.submitCommand(card);
  engine.submitCommand({ ...card, targets: [jinyangIndex] });
  expect(preview("布防")).toContain("6→12");
  expect(engine.players[0].jinnangHand).toEqual(["布防", "修缮"]);
});

it("坚壁清野下同批布防再修缮，补满前只剩两点额外恢复，盾不变", () => {
  const engine = makeEngine();
  armPhase(engine, { phase: "Playing", round: 8, activeIndex: 0, turnPhase: "AwaitingJinnang" });
  armFirstTrend(engine, "坚壁清野");
  grantProperty(engine, 0, JINYANG, 3);
  setDefense(engine, 0, JINYANG, 9);
  placePlayer(engine, 0, jinyangIndex);
  giveJinnang(engine, 0, ["布防", "修缮", "急行令"]);
  const { submit } = watchJinyang(engine);
  const shield = { type: "useJinnang", cardId: "布防", handIndex: 0 } as const;
  const repair = { ...shield, cardId: "修缮" };
  const events = submit(shield, { ...shield, targets: [jinyangIndex] }, repair, {
    ...repair,
    targets: [jinyangIndex],
  });
  expect(events.filter((event) => event.kind === "strikeResult")).toMatchObject([
    { loss: { origin: "fortify", shield: 6 } },
    {
      loss: {
        origin: "restore",
        recovery: { normal: 9, bonus: 2, full: true },
        restored: 11,
        defense: 20,
        shield: 6,
      },
    },
  ]);
});

it("同批布防叠加再增援，把净化当布防时也随实增护盾响一次", async () => {
  const engine = makeEngine();
  armPhase(engine, { phase: "Playing", activeIndex: 0 });
  finishTurn(engine);
  armPhase(engine, { activeIndex: 1, turnPhase: "AwaitingJinnang" });
  grantProperty(engine, 1, JINYANG, 3);
  setDefense(engine, 1, JINYANG, 19);
  armStratagem(engine, "布防");
  giveJinnang(engine, 1, ["布防", "净化", "增援", "投石"]);
  const { submit, replica } = watchJinyang(engine);
  const cards = [{ cardId: "布防" }, { cardId: "净化", asCardId: "布防" }, { cardId: "增援" }];
  const events = submit(
    ...cards.flatMap((play) => {
      const card = { type: "useJinnang", ...play, handIndex: 0 } as const;
      return [card, { ...card, targets: [jinyangIndex] }];
    }),
  );
  const pending = events.filter((event) => event.kind === "strikeResult");
  expect(plaque(replica.snapshot.players, { pending, frame: null }, jinyangIndex)).toMatchObject({
    defense: 19,
    shieldPoints: 0,
  });
  const publicActions = new PublicActions();
  publicActions.accept({ ...replica.snapshot, board }, replica.snapshot.events, pending);
  const fortify = publicActions.store
    .getState()[0]
    .actions.find(({ source }) => source.kind === "jinnang" && source.cardId === "布防")!;
  expect(visibleStrikeAction(fortify, { pending, frame: null }).receipts).not.toContainEqual(
    fortify.receipts.at(-1),
  );
  const { frames, sounds } = await strikeTimeline(events);
  expect(sounds).toEqual([
    ["fortify", frames[0].at],
    ["fortify", frames[1].at],
    ["reinforce", frames[2].at],
  ]);
  expect(frames.map(({ frame }) => frame)).toMatchObject([
    {
      stage: "fortify",
      loss: {
        beforeShield: 0,
        shield: 6,
        defense: 19,
        shieldBatches: [{ points: 6, expiresRound: 4 }],
      },
    },
    {
      stage: "fortify",
      loss: {
        beforeShield: 6,
        shield: 12,
        defense: 19,
        shieldBatches: [{ points: 12, expiresRound: 4 }],
      },
    },
    { stage: "restore", loss: { beforeDefense: 19, defense: 20, restored: 1, shield: 12 } },
  ]);
  expect(frames[0].at).toBeLessThan(frames[1].at);
  expect(frames[1].at).toBeLessThan(frames[2].at);
  expect(
    plaque(replica.snapshot.players, { pending, frame: frames[0].frame }, jinyangIndex),
  ).toMatchObject({
    defense: 19,
    shieldPoints: 6,
  });
});

it.each(["本席续选", "旁观席收到下一批"])(
  "他城实补一点，锤落前%s只交接一次修缮声",
  async (action) => {
    const engine = makeEngine();
    armPhase(engine, { phase: "Playing", activeIndex: 1, turnPhase: "AwaitingJinnang" });
    grantProperty(engine, 0, JINYANG, 3);
    setDefense(engine, 0, JINYANG, 19);
    placePlayer(engine, 1, jinyangIndex);
    giveJinnang(engine, 1, ["修缮", "急行令"]);
    const repair = { type: "useJinnang", cardId: "修缮" } as const;
    const { submit } = watchJinyang(engine);
    const events = submit(repair, { ...repair, targets: [jinyangIndex] });
    const sounds = recordAudio();
    const clock = withGlobal(globalThis).install({
      toFake: ["setTimeout", "clearTimeout", "performance"],
    });
    try {
      queuePendingReceipts(events, false);
      const playback = present(events, createEngineSink());
      await clock.tickAsync(cardImpactMs(true));
      await playback;
      expect(useFxStore.getState().strike.frame).toMatchObject({
        stage: "restore",
        loss: { restored: 1 },
      });
      expect(sounds).toEqual([]);
      if (action === "本席续选") useFxStore.getState().alignStrikes("input");
      else await present(submit({ type: "useJinnang", cardId: "急行令" }), createEngineSink());
      expect(sounds).toEqual(["mend"]);
      await clock.runAllAsync();
      expect(sounds).toEqual(action === "本席续选" ? ["mend"] : ["mend", "marchBonus"]);
    } finally {
      clock.uninstall();
      setAudio(null);
    }
  },
);

it.each([21, 11])("晋阳升级继承 %i 点防御值，同批后续修缮才回填", async (defense) => {
  const engine = makeEngine();
  armPhase(engine, { phase: "Playing", activeIndex: 0, turnPhase: "AwaitingDecision" });
  grantProperty(engine, 0, JINYANG, 2);
  setDefense(engine, 0, JINYANG, defense);
  placePlayer(engine, 0, jinyangIndex);
  armLanding(engine, { kind: "OwnProperty", propertyId: JINYANG });
  giveJinnang(engine, 1, ["修缮"]);
  const { submit, replica } = watchJinyang(engine);
  const repair = { type: "useJinnang", cardId: "修缮" } as const;
  const sink = createMemorySink();
  const events = submit(
    { type: "upgradeProperty" },
    ...(defense === 11 ? [repair, { ...repair, targets: [jinyangIndex] }] : []),
  );
  const publicActions = new PublicActions();
  const pending = events.filter((event) => event.kind === "strikeResult");
  publicActions.accept({ ...replica.snapshot, board }, replica.snapshot.events, pending);
  if (defense === 11) {
    const action = publicActions.store.getState()[0].actions[0];
    expect(action.receipts.at(-1)).toMatchObject({
      kind: "notice",
      text: expect.stringContaining("恢复 9 点"),
    });
    expect(visibleStrikeAction(action, { pending, frame: null }).receipts).not.toContainEqual(
      action.receipts.at(-1),
    );
  }
  await present(events, sink);
  expect(sink.calls.filter((call) => call.op === "sound" && citySounds.has(call.event))).toEqual(
    defense === 11 ? [{ op: "sound", event: "mend" }] : [],
  );
  const upgrade = broadcastReceipts(publicActions.store.getState()).find(
    (entry) => entry.kind === "city",
  );
  expect(upgrade).toMatchObject({
    previous: { level: 2, defense },
    holding: { level: 3, defense: defense === 21 ? 20 : 11 },
  });
  expect(
    sink.calls.flatMap((call) =>
      call.op === "siege" && call.frame.loss !== null ? [call.frame] : [],
    ),
  ).toMatchObject([
    {
      stage: "upgrade",
      loss: {
        beforeLevel: 2,
        level: 3,
        beforeDefense: defense,
        defense: defense === 21 ? 20 : 11,
        defenseLoss: 0,
      },
    },
    ...(defense === 11
      ? [{ stage: "restore", loss: { level: 3, beforeDefense: 11, defense: 20, restored: 9 } }]
      : []),
  ]);
});

it.each([
  { cardId: "投石", shieldLoss: 3, defenseLoss: 0, reward: 0, sound: "shieldHit" },
  { cardId: "冲车", shieldLoss: 6, defenseLoss: 3, reward: 15, sound: "ramHit" },
])("$cardId 按实际扣盾与扣防播放攻城回执和战报", async (hit) => {
  const { engine, submit } = attackJinyang([hit.cardId]);
  const play = { type: "useJinnang", cardId: hit.cardId } as const;
  const sink = createMemorySink();
  await present(submit(play, { ...play, targets: [jinyangIndex] }), sink);
  const { calls } = sink;
  if (hit.cardId === "冲车") {
    expect(calls.filter((call) => call.op === "cashFly")).toMatchObject([
      { from: { tileIndex: jinyangIndex }, playerId: engine.players[0].id, amount: 15 },
    ]);
    expect(
      calls.flatMap((call) => {
        if (call.op === "siege") return [call.frame.stage];
        if (call.op === "sound") return [call.event];
        if (call.op === "cashFly") return [call.op];
        return [];
      }),
    ).toEqual([
      "source",
      "card",
      "target",
      hit.sound,
      "shield",
      "defense",
      "cashFly",
      "paid",
      "coin",
    ]);
  } else {
    expect(
      calls.filter(
        (call) =>
          call.op === "sound" ||
          call.op === "cashFly" ||
          (call.op === "siege" && call.frame.loss !== null),
      ),
    ).toMatchObject([
      { op: "sound", event: hit.sound },
      {
        op: "siege",
        frame: { stage: "shield", loss: { beforeShield: 6, shield: 3, defense: 20, rewards: [] } },
      },
    ]);
  }
  const loss = `扣盾 ${hit.shieldLoss} 点，扣防 ${hit.defenseLoss} 点`;
  expect(cityReceipts(engine)).toMatchObject([
    {
      tileIndex: jinyangIndex,
      change: expect.stringContaining(loss),
      cash: hit.reward === 0 ? [] : [{ seat: 0, amount: hit.reward, kind: "damage" }],
    },
  ]);
  expect(engine.log.find((row) => row.detail.includes(`card=${hit.cardId} victim=`))).toMatchObject(
    {
      brief: expect.stringContaining(loss),
      detail: expect.stringContaining(
        `shieldLoss=${hit.shieldLoss} defenseLoss=${hit.defenseLoss}`,
      ),
    },
  );
});

it("魏攻陷蜀的晋阳，吴接城后原城同时向魏、吴归账，重连不重播", async () => {
  const engine = makeEngine();
  armPhase(engine, { phase: "Playing", activeIndex: 0 });
  finishTurn(engine);
  armPhase(engine, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
  grantProperty(engine, 1, JINYANG, 1);
  applyCityDamage(engine, engine.players[1], JINYANG, 24, engine.players[2]);
  applyCityDamage(engine, engine.players[1], JINYANG, 14, engine.players[0]);
  giveJinnang(engine, 0, ["投石"]);
  const card = { type: "useJinnang", cardId: "投石" } as const;
  engine.submitCommand(card);
  const seats = engine.players.map((_, seat) => seatReplicaForTest(engine, seat));
  const before = seats[2].snapshot;
  const positions = before.players.map(({ position }) => position);
  expect(engine.submitCommand({ ...card, targets: [jinyangIndex] })).toBeUndefined();
  for (const [seat, replica] of seats.entries()) {
    applySeatEventsForTest(replica, engine, seat);
    const { events, players } = replica.snapshot;
    expect(events.find((event) => event.kind === "propertyDamaged")).toMatchObject({
      seat: 1,
      sourceSeat: 0,
      defenseLoss: 2,
      damageRanking: [
        { seat: 2, damage: 24 },
        { seat: 0, damage: 16 },
      ],
    });
    expect(events.find((event) => event.kind === "assetTransferred")).toMatchObject({
      seat: 1,
      toSeat: 2,
      succession: "highestDamage",
    });
    expect(players.map((player) => player.cash)).toEqual([10145, 10000, 10090]);
    expect(players[2].properties).toMatchObject([{ propertyId: JINYANG, level: 1, defense: 40 }]);
  }
  const state = { ...seats[2].snapshot, board };
  // 24 对 16 的原榜没有同分者，错报「同分先达到」时不得只画接城人。
  const invalidTie = state.events.map((event) =>
    event.kind === "assetTransferred" ? { ...event, succession: "firstToReach" as const } : event,
  );
  expect(() => extractBatchEvents(state, invalidTie, positions, 2)).toThrow("同分接城缺少对照");
  const fx = new SnapshotEffects(
    () => state,
    () => 2,
  );
  const current = () => useFxStore.getState().strike;
  const receipts = () =>
    visibleStrikeAction(fx.publicActions.store.getState()[0].actions[0], current()).receipts.filter(
      (row) => row.kind === "city",
    );
  const sounds = recordAudio();
  const clock = withGlobal(globalThis).install({
    toFake: ["setTimeout", "clearTimeout", "performance"],
  });
  try {
    useNetStore.getState().pushEventBatch(state.events);
    fx.play(positions, null, null, before);
    expect(receipts()).toEqual([]);
    expect(plaque(state.players, current(), jinyangIndex)).toMatchObject({
      ownerGuohao: "蜀",
      defense: 2,
    });
    // 交接前一刻，旧印退色，城匾仍按蜀的席色保留一级与零防。
    await clock.tickAsync(
      CITY_STRIKE.source(false) +
        CITY_STRIKE.card(false) +
        CITY_STRIKE.line(false) +
        CITY_STRIKE.breachMs +
        CITY_STRIKE.vacateMs -
        1,
    );
    expect(plaque(state.players, current(), jinyangIndex)).toMatchObject({
      ownerGuohao: "蜀",
      ownerColorIndex: state.players[1].colorIndex,
      seat: 1,
      level: 1,
      defense: 0,
    });
    expect(receipts()).toEqual([]);
    await clock.tickAsync(1);
    expect(plaque(state.players, current(), jinyangIndex)).toMatchObject({
      ownerGuohao: "吴",
      ownerColorIndex: state.players[2].colorIndex,
      seat: 2,
      level: 1,
      defense: 40,
    });
    await clock.runAllAsync();
    expect(receipts()).toMatchObject([
      {
        actorSeat: 0,
        conquest: {
          formerOwner: 1,
          previousDefense: 2,
          decision: { ownerDamage: 24, sourceDamage: 16 },
        },
        holding: { seat: 2, level: 1, defense: 40 },
        cash: [],
      },
    ]);
    expect([0, 2].map((seat) => balance(fx.publicActions, state.players, current(), seat))).toEqual(
      [10000, 10000],
    );
    const flights = useFxStore.getState().cashFlies;
    expect(flights).toMatchObject([
      { from: { tileIndex: jinyangIndex }, playerId: state.players[0].id, amount: 145 },
      { from: { tileIndex: jinyangIndex }, playerId: state.players[2].id, amount: 90 },
    ]);
    // 两枚铜钱的 animationend 可能分开发送，声音和两席实收都在收齐时交接。
    useFxStore.getState().removeCashFly(flights[1].id)!.onArrival!();
    await clock.runAllAsync();
    expect(sounds).toEqual(["stoneFlight", "cityConquest"]);
    expect(receipts()).toMatchObject([{ cash: [] }]);
    useFxStore.getState().removeCashFly(flights[0].id)!.onArrival!();
    await clock.runAllAsync();
    expect(current().pending).toEqual([]);
    expect(receipts()).toMatchObject([
      {
        cash: [
          { seat: 0, kind: "damage", amount: 10 },
          { seat: 0, kind: "conquest", amount: 75 },
          { seat: 0, kind: "pool", amount: 60 },
          { seat: 2, kind: "pool", amount: 90 },
        ],
      },
    ]);
    fx.resetEventFace();
    for (const flight of flights) flight.onArrival!();
    await clock.runAllAsync();
    expect(current()).toEqual({ pending: [], frame: null });
    expect(sounds).toEqual(["stoneFlight", "cityConquest", "coin"]);
  } finally {
    fx.resetEventFace();
    clock.uninstall();
    setAudio(null);
  }
});

it("魏误烧晋阳回到无主，合批后蜀的购地奖励仍只随购地入账", () => {
  const engine = makeEngine();
  armPhase(engine, { phase: "Playing", round: 8, activeIndex: 0, turnPhase: "AwaitingJinnang" });
  grantProperty(engine, 0, JINYANG, 1);
  setDefense(engine, 0, JINYANG, 2);
  armFirstTrend(engine, "开疆拓土");
  giveJinnang(engine, 0, ["火烧连营"]);
  placePlayer(engine, 0, jinyangIndex);
  placePlayer(engine, 1, jinyangIndex - 1);
  pinDice(engine, "march", [1, 1]);
  const { submit } = watchJinyang(engine);
  const fire = { type: "useJinnang", cardId: "火烧连营" } as const;
  const events = submit(
    fire,
    { ...fire, targets: [jinyangIndex] },
    { type: "rollAndMove" },
    { type: "endDecision" },
    { type: "useJinnang", cardId: null },
    { type: "rollAndMove" },
    { type: "buyProperty" },
  );
  expect(events.filter((event) => event.kind === "strikeResult")).toMatchObject([
    { loss: { takeover: { toSeat: null }, rewards: [] } },
  ]);
  expect(events.filter((event) => event.kind === "cashDelta")).toMatchObject([
    { playerId: engine.players[1].id, amount: 500 },
  ]);
  const groups = readPublicActions(seatReplicaForTest(engine, 2).snapshot, board, 1);
  expect(broadcastReceipts(groups).filter((row) => row.kind === "city")).toMatchObject([
    { actorSeat: 1, cash: [{ kind: "purchase" }, { seat: 1, kind: "expansion", amount: 500 }] },
    { actorSeat: 0, holding: null, cash: [] },
  ]);
});

it("同批连发冲车，先保留初值，主动查阅只吸附至末次实收，旧回调不能改回", async () => {
  const { submit, replica } = attackJinyang(["冲车", "冲车"]);
  const before = replica.snapshot;
  const card = { type: "useJinnang", cardId: "冲车", handIndex: 0 } as const;
  const use = [card, { ...card, targets: [jinyangIndex] }];
  submit(...use, ...use);
  const state = { ...replica.snapshot, board };
  const fx = new SnapshotEffects(
    () => state,
    () => 2,
  );
  const clock = withGlobal(globalThis).install({
    toFake: ["setTimeout", "clearTimeout", "performance"],
  });
  const current = () => useFxStore.getState().strike;
  const cityReceipts = () =>
    fx.publicActions.store
      .getState()[0]
      .actions.flatMap((action) =>
        visibleStrikeAction(action, current()).receipts.filter((row) => row.kind === "city"),
      );
  const closeFlight = () => {
    const [flight] = useFxStore.getState().cashFlies;
    if (!flight?.onArrival) throw new Error("晋阳冲车缺少归账铜钱");
    return flight;
  };
  try {
    useNetStore.getState().pushEventBatch(state.events);
    fx.play(
      before.players.map(({ position }) => position),
      null,
      null,
      before,
    );
    expect(state.players[0].cash).toBe(10060);
    expect(plaque(state.players, current(), jinyangIndex)).toMatchObject({
      defense: 20,
      shieldPoints: 6,
    });
    expect(balance(fx.publicActions, state.players, current(), 0)).toBe(10000);
    expect(cityReceipts()).toEqual([]);
    await clock.tickAsync(1000);
    expect(plaque(state.players, current(), jinyangIndex)).toMatchObject({
      defense: 17,
      shieldPoints: 0,
    });
    expect(balance(fx.publicActions, state.players, current(), 0)).toBe(10000);
    expect(cityReceipts()).toMatchObject([{ cash: [] }]);
    const first = closeFlight();
    expect(first.amount).toBe(15);
    useFxStore.getState().removeCashFly(first.id);
    first.onArrival!();
    await clock.tickAsync(1000);
    expect(balance(fx.publicActions, state.players, current(), 0)).toBe(10015);
    const second = closeFlight();
    expect(second.amount).toBe(45);
    useFxStore.getState().alignStrikes();
    second.onArrival!();
    first.onArrival!();
    await clock.tickAsync(1000);
    expect(cityReceipts()).toMatchObject([{ cash: [{ amount: 45 }] }, { cash: [{ amount: 15 }] }]);
    expect(useFxStore.getState()).toMatchObject({
      strike: {
        pending: [],
        frame: { stage: "paid", loss: { defense: 8, rewards: [{ amount: 45 }] } },
      },
      cashFlies: [],
    });
  } finally {
    fx.resetEventFace();
    clock.uninstall();
  }
});

it.each([
  ["冲车", jinyangIndex],
  ["投石", jinyangIndex],
  ["火烧连营", board.at(jinyangIndex - 1).index], // 前一座无主城作火源，只有晋阳受击。
] as const)("%s待定指向指定城，作废后无命中或发银", async (cardId, tileIndex) => {
  const { submit, replica } = attackJinyang([cardId], true);
  const card = { type: "useJinnang", cardId, handIndex: 0 } as const;
  const sink = createMemorySink();
  await present(submit(card, { ...card, targets: [tileIndex] }), sink);
  expect(sink.calls.filter((call) => call.op === "siege").at(-1)).toMatchObject({
    frame: {
      stage: "target",
      strike: { seat: 0, tileIndex },
      loss: null,
    },
  });
  const clock = withGlobal(globalThis).install({
    toFake: ["setTimeout", "clearTimeout", "performance"],
  });
  try {
    const answer = submit({
      type: "respondReaction",
      seat: 1,
      use: true,
      handIndex: 0,
      cardId: "识破诡计",
    });
    const playback = present(answer, sink);
    await clock.tickAsync(800);
    await playback;
    expect(sink.calls.filter((call) => call.op === "siege").at(-1)).toMatchObject({
      frame: { stage: "voided", loss: null },
    });
    expect(useFxStore.getState().publicCards?.table).toMatchObject({
      root: { seat: 0, cardId },
      targets: { kind: "city", ids: [jinyangIndex] },
      responses: [{ seat: 1, cardId: "识破诡计" }],
      stage: "voided",
    });
    await clock.tickAsync(3_000);
    expect(useFxStore.getState().publicCards).toBeNull();
    expect(sink.calls.filter((call) => call.op === "cashFly" || call.op === "sound")).toEqual([
      { op: "sound", event: "jinnangCountered" },
    ]);
    expect(replica.snapshot.players[0].cash).toBe(10000);
    expect(replica.snapshot.players[1].properties[0]).toMatchObject({
      defense: 20,
      shield: [{ points: 6 }],
    });
  } finally {
    clock.uninstall();
  }
});

it("放行冲车后先从待定转入实线，穿盾扣防只在触门退盾时撞木一次", async () => {
  const { submit } = attackJinyang(["冲车"], true);
  const card = { type: "useJinnang", cardId: "冲车", handIndex: 0 } as const;
  submit(card, { ...card, targets: [jinyangIndex] });
  const { frames, sounds } = await strikeTimeline(
    submit({ type: "respondReaction", seat: 1, use: false }),
  );
  expect(frames[0].frame.stage).toBe("shield");
  expect(frames[0].at).toBeGreaterThan(0);
  expect(sounds).toEqual([["ramHit", frames[0].at]]);
  expect(frames[1].at).toBeGreaterThan(frames[0].at);
});

it.each(["冲车", "火烧连营"] as const)("反识破恢复%s，回音与晋阳降级的碎石分开", async (cardId) => {
  const engine = makeEngine();
  armPhase(engine, { phase: "Playing", activeIndex: 0, turnPhase: "AwaitingJinnang" });
  placePlayer(engine, 0, jinyangIndex);
  grantProperty(engine, 1, JINYANG, 3);
  setDefense(engine, 1, JINYANG, 1);
  giveJinnang(engine, 0, [cardId, "识破诡计"]);
  giveJinnang(engine, 1, ["识破诡计"]);
  const { submit } = watchJinyang(engine);
  const play = { type: "useJinnang", cardId } as const;
  const counter = { type: "respondReaction", use: true, cardId: "识破诡计" } as const;
  submit(play, { ...play, targets: [jinyangIndex] }, { ...counter, seat: 1 });
  const events = submit({ ...counter, seat: 0 });
  const { sounds, frames, restoredAt } = await strikeTimeline(events);
  const defense = frames.find(({ frame }) => frame.stage === "defense")!;
  const lowered = frames.find(({ frame }) => frame.stage === "lowered")!;
  expect(defense.at).toBeGreaterThan(restoredAt!);
  if (cardId === "火烧连营") {
    expect(sounds).toEqual([
      ["jinnangRestored", restoredAt!],
      ["fireSweep", defense.at],
      ["cityBreach", lowered.at],
    ]);
  } else {
    expect(sounds).toEqual([
      ["jinnangRestored", defense.at],
      ["cityBreach", lowered.at],
    ]);
  }
  expect(lowered.at).toBeGreaterThan(defense.at);
});

it.each([
  { resolution: "放行", countered: false },
  { resolution: "反识破恢复", countered: true },
])("冲车 $resolution 后，重连与在线回执均归原出牌诸侯", ({ countered }) => {
  const engine = makeEngine();
  armPhase(engine, { phase: "Playing", activeIndex: 0, turnPhase: "AwaitingJinnang" });
  placePlayer(engine, 0, board.at(jinyangIndex - 1).index);
  placePlayer(engine, 1, board.at(jinyangIndex + 4).index);
  grantProperty(engine, 1, JINYANG, 1);
  giveJinnang(engine, 0, ["冲车", "识破诡计"]);
  giveJinnang(engine, 1, ["识破诡计"]);

  const cursors = createExtractCursors();
  const publicActions = new PublicActions();
  function submit(command: GameCommand) {
    const reaction = engine.pendingReaction;
    expect(engine.submitCommand(command)).toBeUndefined();
    publicActions.accept(engine, engine.gameEvents);
    return extractBatchEvents(engine, engine.gameEvents, undefined, null, cursors, null, reaction);
  }
  submit({ type: "useJinnang", cardId: "冲车", handIndex: 0 });
  const announced = submit({
    type: "useJinnang",
    cardId: "冲车",
    handIndex: 0,
    targets: [jinyangIndex],
  });
  const line = announced.find((event) => event.kind === "jinnangPlayed")?.lines[0];
  expect(line).toMatchObject({ to: { tileIndex: jinyangIndex } });

  if (countered)
    submit({ type: "respondReaction", seat: 1, use: true, cardId: "识破诡计", handIndex: 0 });
  const reaction = engine.pendingReaction;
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
    expect(events.find((event) => event.kind === "strikeResult")?.strike).toMatchObject({
      seat: 0,
      tileIndex: jinyangIndex,
    });
  }
  const history = readPublicActions(seatReplicaForTest(engine, 2).snapshot, board, 1);
  for (const groups of [publicActions.store.getState(), history]) {
    expect(groups[0].actions[0].receipts.find((row) => row.kind === "city")).toMatchObject({
      actorSeat: 0,
      tileIndex: jinyangIndex,
      origin: "jinnang",
      change: "防御 40 → 31 · 扣防 9 点",
      cash: [{ seat: 0, amount: 45, kind: "damage" }],
    });
  }
});

it("燃烧按临阵磨枪与布防的实扣逐城结算，只有实际降级响碎石", async () => {
  const engine = makeEngine();
  // 第 3 轮不选技，城主不会在燃烧到期前学到空城计。
  armPhase(engine, { phase: "Playing", round: 2, activeIndex: 0, turnPhase: "AwaitingJinnang" });
  grantProperty(engine, 1, JINYANG, 2);
  setDefense(engine, 1, JINYANG, 5);
  grantProperty(engine, 2, neighbor.propertyId, 1);
  setDefense(engine, 2, neighbor.propertyId, 6);
  placePlayer(engine, 0, jinyangIndex);
  giveJinnang(engine, 0, ["火烧连营"]);
  engine.submitCommand({ type: "useJinnang", cardId: "火烧连营" });
  engine.submitCommand({ type: "useJinnang", cardId: "火烧连营", targets: [jinyangIndex] });

  finishTurn(engine);
  finishTurn(engine);
  const other = board.at(jinyangIndex + 2);
  grantProperty(engine, 2, other.propertyId, 1);
  giveJinnang(engine, 2, ["布防", "布防", "布防"]);
  armPhase(engine, { turnPhase: "AwaitingJinnang" });
  for (const tile of [neighbor, neighbor, other]) {
    engine.submitCommand({ type: "useJinnang", cardId: "布防" });
    engine.submitCommand({ type: "useJinnang", cardId: "布防", targets: [tile.index] });
  }
  finishTurn(engine);
  giveJinnang(engine, 0, ["临阵磨枪"]);
  armPhase(engine, { turnPhase: "AwaitingJinnang" });
  expect(engine.submitCommand({ type: "useJinnang", cardId: "临阵磨枪" })).toBeUndefined();
  finishTurn(engine);

  const calls = await play(engine);
  expect({
    ticks: engine.gameEvents.filter((event) => event.kind === "propertyBurningTicked"),
    damage: engine.gameEvents.filter((event) => event.kind === "propertyDamaged"),
    effects: calls.filter(
      (call) => call.op === "burningPulse" || (call.op === "sound" && citySounds.has(call.event)),
    ),
    cities: cityReceipts(engine),
  }).toMatchObject({
    ticks: [
      { propertyId: JINYANG, actualDamage: 2, shieldLoss: 0 },
      { propertyId: neighbor.propertyId, actualDamage: 0, shieldLoss: 2 },
    ],
    damage: [
      { propertyId: JINYANG, impact: "demolished", defenseLoss: 2, shieldLoss: 0 },
      { propertyId: neighbor.propertyId, impact: null, defenseLoss: 0, shieldLoss: 2 },
    ],
    effects: [
      { op: "burningPulse", tileIndex: jinyangIndex, actualDamage: 2 },
      { op: "sound", event: "cityBreach" },
    ],
    cities: [
      {
        tileIndex: jinyangIndex,
        actorSeat: 0,
        change: "燃烧到期，2 → 1 级 · 扣防 2 点",
        previous: { level: 2, defense: 2 },
        holding: { level: 1, defense: 40 },
        cash: [{ seat: 0, amount: 10, kind: "damage" }],
      },
      {
        tileIndex: neighbor.index,
        change: "燃烧到期，扣盾 2 点，扣防 0 点",
        holding: { defense: 3, shield: [{ points: 10 }], burning: { marks: 2 } },
        cash: [],
      },
    ],
  });
  expect(engine.log.filter(({ detail }) => detail.startsWith("cityBurningTick "))).toMatchObject([
    { brief: expect.stringContaining("燃烧到期，扣防 2 点") },
    { brief: expect.stringContaining("燃烧到期，扣盾 2 点，扣防 0 点") },
  ]);
  expect(
    engine.players[2].properties.find((holding) => holding.propertyId === neighbor.propertyId),
  ).toMatchObject({
    defense: 3,
    burning: { marks: 2, progress: 0 },
  });

  finishTurn(engine);
  giveJinnang(engine, 2, ["布防"]);
  armPhase(engine, { turnPhase: "AwaitingJinnang" });
  expect(engine.submitCommand({ type: "useJinnang", cardId: "布防" })).toBeUndefined();
  expect(
    engine.submitCommand({ type: "useJinnang", cardId: "布防", targets: [neighbor.index] }),
  ).toBeUndefined();
  // 第 3 轮补的盾留到第 6 轮。再烧两次后，第 5 轮只撤下第 2 轮的余盾。
  for (let turn = 1; turn < engine.players.length * 2; turn++) finishTurnAndDraft(engine);
  const previousPlayers = seatReplicaForTest(engine, 2).snapshot.players;
  finishTurn(engine);
  const events = extractBatchEvents({ ...engine, board, previousPlayers }, engine.gameEvents);
  const pending = events.filter((event) => event.kind === "strikeResult");
  const sink = createMemorySink();
  await present(events, sink);
  const expired = sink.calls;
  expect(
    expired.filter(
      (call) => call.op === "siege" || (call.op === "sound" && citySounds.has(call.event)),
    ),
  ).toMatchObject([
    {
      op: "siege",
      frame: {
        stage: "expired",
        group: {
          cities: [
            {
              strike: { tileIndex: neighbor.index },
              loss: { beforeShield: 14, shield: 6, shieldLoss: 0, defenseLoss: 0 },
            },
            {
              strike: { tileIndex: other.index },
              loss: { beforeShield: 6, shield: 0, shieldLoss: 0, defenseLoss: 0 },
            },
          ],
        },
      },
    },
  ]);
  const frame = expired.find((call) => call.op === "siege")!.frame;
  const players = seatReplicaForTest(engine, 2).snapshot.players;
  expect(plaque(players, { pending, frame: null }, neighbor.index)).toMatchObject({
    shieldPoints: 14,
    shieldExpiry: expect.stringContaining("第 5 轮 8 点、第 6 轮 6 点"),
  });
  expect(plaque(players, { pending, frame }, neighbor.index)).toMatchObject({
    shieldPoints: 6,
    shieldExpiry: "第 6 轮轮到吴时到期",
  });
  expect(plaque(players, { pending, frame }, other.index)).toMatchObject({
    shieldPoints: 0,
    shieldExpiry: null,
  });
  expect(engine.log.find((row) => row.detail.includes("reason=expired amount=8"))).toMatchObject({
    brief: expect.stringContaining(`「${neighbor.name}」护盾到期，清除 8 点，剩余 6 点`),
  });
  expect(engine.matchStatistics.seats[2].city).toMatchObject({ blocked: 4, taken: 3 });
});

it("破产使城池回到无主并播放倒旗演出", async () => {
  const engine = makeEngine();
  armPhase(engine, { phase: "Playing", activeIndex: 0, turnPhase: "AwaitingJinnang" });
  grantProperty(engine, 0, JINYANG, 2);
  giveJinnang(engine, 0, ["布防"]);
  engine.submitCommand({ type: "useJinnang", cardId: "布防" });
  engine.submitCommand({ type: "useJinnang", cardId: "布防", targets: [jinyangIndex] });
  armDebt(engine, 20000, 1);
  engine.submitCommand({ type: "declareBankruptcy" });

  const calls = await play(engine);
  expect(
    calls.filter(
      (call) =>
        call.op === "siege" ||
        call.op === "announceTile" ||
        call.op === "bankruptCeremony" ||
        (call.op === "sound" && citySounds.has(call.event)),
    ),
  ).toMatchObject([
    {
      op: "announceTile",
      tileIndex: jinyangIndex,
      level: null,
      ownerChanged: true,
      ownerColorIndex: null,
    },
    { op: "bankruptCeremony", playerId: engine.players[0].id },
  ]);
  expect(
    engine.log.find((row) => row.detail.includes("reason=ownershipChanged amount=6")),
  ).toMatchObject({ brief: expect.stringContaining("「晋阳」归属变更，清除 6 点护盾") });
  expect(engine.matchStatistics.seats[0].city.blocked).toBe(0);
});
