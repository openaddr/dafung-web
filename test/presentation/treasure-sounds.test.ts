import { expect, it } from "bun:test";
import { readBroadcastHistory } from "@app/fx/recent-broadcast";
import { extractBatchEvents } from "@app/fx/event-extract";
import { present } from "@app/fx/orchestrator";
import { publicExploration } from "@app/fx/public-cards";
import { createMemorySink } from "@app/fx/sinks";
import { GameEngine, type GameCommand } from "@dafung/core/engine/authority";
import { loadMap } from "@dafung/core/engine/board-loader";
import { createDice } from "@dafung/core/engine/dice";
import {
  armPhase,
  filterTreasureDeckByLevel,
  giveJinnang,
  giveTreasure,
  pinDice,
} from "@dafung/core/engine/planter";
import { TREASURES } from "@dafung/core/engine/treasures";
import { redactEvents } from "@dafung/core/room/seat-projection";
import { applySeatEventsForTest, seatReplicaForTest } from "../online/seat-replica-fixture";
import guanzhongData from "../../packages/core/maps/guanzhong.json";

const MAP = loadMap(guanzhongData);

function makeEngine(seed = 7) {
  return new GameEngine(MAP.board, MAP.catalog, createDice(seed), {
    seats: [
      { name: "甲", isBot: false, guohao: "魏" },
      { name: "乙", isBot: false, guohao: "蜀" },
    ],
    targetNetWorth: 30_000,
    startingCash: 10_000,
    startingTreasures: 0,
  });
}

async function playCommand(engine: GameEngine, command: GameCommand) {
  const positions = engine.players.map((player) => player.position);
  engine.submitCommand(command);
  const sink = createMemorySink();
  await present(extractBatchEvents(engine, engine.gameEvents, positions), sink);
  return sink.calls;
}

it.each([
  {
    label: "成功",
    outcome: "gained",
    level: 1,
    rngState: 1,
    die: 1,
    trail: "treasureGain ",
    sounds: ["stamp"],
  },
  {
    label: "落空",
    outcome: "missed",
    level: 7,
    rngState: 45,
    die: 6,
    trail: "treasureMiss ",
    sounds: [],
  },
])(
  "寻宝 $label 紧接行军时旁观席可读骰点与结果，得印和声音留在探宝城",
  async ({ outcome, level, rngState, die, trail, sounds }) => {
    const engine = makeEngine();
    engine.beginCapitalSelection();
    for (let i = 0; i < engine.players.length; i++) {
      engine.pickCapital(engine.currentSetupPlayerIndex, engine.offeredCapitals[0]);
    }
    const seat = engine.activeIndex;
    armPhase(engine, { turnPhase: "AwaitingJinnang" });
    giveJinnang(engine, seat, ["寻宝"]);
    filterTreasureDeckByLevel(engine, level);
    engine.dice.setRngState(rngState);
    const positions = engine.players.map((player) => player.position);
    engine.submitCommand({ type: "useJinnang", cardId: "寻宝", handIndex: 0 });
    const exploration = engine.gameEvents;
    expect(engine.turnPhase).toBe("Roll");
    pinDice(engine, "march", [1]);
    engine.submitCommand({ type: "rollAndMove" });

    const sink = createMemorySink();
    const announced = redactEvents([...exploration, ...engine.gameEvents], 1 - seat);
    await present(extractBatchEvents(engine, announced, positions), sink);
    const { calls } = sink;

    expect(calls).toContainEqual(
      expect.objectContaining({
        op: "treasureExploration",
        event: expect.objectContaining({
          seat,
          tileIndex: positions[seat],
          outcome: expect.objectContaining({
            kind: outcome,
            die,
          }),
        }),
      }),
    );
    expect(engine.log.some((line) => line.detail.startsWith(trail))).toBe(true);
    const stamps = calls.filter((call) => call.op === "seal").filter((call) => call.char === "得");
    expect(stamps.map((call) => call.sound)).toEqual([...sounds]);
    for (const stamp of stamps) expect(stamp.tileIndex).toBe(positions[seat]);
  },
);

it("旁观席在寻宝活窗只见原骰，略胜一筹改判后重新归座仍见同一次得宝", () => {
  const engine = makeEngine();
  engine.beginCapitalSelection();
  while (engine.phase === "Setup")
    engine.pickCapital(engine.currentSetupPlayerIndex, engine.offeredCapitals[0]);
  armPhase(engine, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
  giveJinnang(engine, 0, ["寻宝", "略胜一筹", "急行令", "兵粮寸断"]);
  filterTreasureDeckByLevel(engine, 7);
  engine.dice.setRngState(45);
  engine.submitCommand({ type: "useJinnang", cardId: "寻宝", handIndex: 0 });

  const observer = seatReplicaForTest(engine, 1);
  expect(observer.snapshot.pendingReaction?.view).toMatchObject({
    queriedBySeat: [],
    preview: { kind: "treasure", rolls: [{ seat: 0, roll: 6 }], treasure: { level: 7 } },
  });
  expect(observer.snapshot.lastExploration).toBeNull();
  engine.submitCommand({
    type: "respondReaction",
    seat: 0,
    use: true,
    cardId: "略胜一筹",
    handIndex: 0,
  });
  applySeatEventsForTest(observer, engine, 1);
  expect(observer.snapshot.lastExploration).toMatchObject({
    seat: 0,
    treasureCount: 1,
    outcome: { kind: "gained", die: 6, bonus: 1, treasure: { level: 7 } },
  });
  const resumed = seatReplicaForTest(engine, 1);
  expect(resumed.snapshot.lastExploration).toEqual(observer.snapshot.lastExploration);
  expect(resumed.snapshot.players[0].treasures).toHaveLength(1);
  expect(extractBatchEvents(engine, resumed.snapshot.events)).toEqual([]);
  // 私下进入目标段不撤下公开判词，旁观席不能靠重连得知这次选牌。
  engine.submitCommand({ type: "useJinnang", cardId: "兵粮寸断", handIndex: 1 });
  expect(redactEvents(engine.gameEvents, 1)).toEqual([]);
  // 改变当前持有，恢复判词和历史播报仍应保留当次件数。
  giveTreasure(engine, 0, []);
  const restored = makeEngine();
  restored.restoreFromSnapshot(JSON.parse(JSON.stringify(engine.snapshot())));
  const snapshot = seatReplicaForTest(restored, 1).snapshot;
  expect(snapshot.lastExploration).toEqual(resumed.snapshot.lastExploration);
  expect(publicExploration(snapshot, null)?.treasureCount).toBe(1);
  engine.submitCommand({ type: "useJinnang", cardId: "兵粮寸断", handIndex: 1, targets: [1] });
  applySeatEventsForTest(resumed, engine, 1);
  expect(resumed.snapshot.lastExploration).toBeNull();
  const history = readBroadcastHistory(seatReplicaForTest(engine, 1).snapshot, MAP.board);
  const explorations = history.groups
    .flatMap((group) => group.actions)
    .filter((action) => action.exploration !== null);
  expect(explorations).toMatchObject([
    {
      source: { kind: "jinnang", cardId: "寻宝" },
      exploration: { treasureCount: 1, outcome: { kind: "gained", die: 6, bonus: 1 } },
    },
  ]);
});

function theftScene() {
  const engine = makeEngine();
  armPhase(engine, { phase: "Playing", turnPhase: "AwaitingJinnang", activeIndex: 0 });
  const treasure = TREASURES.find(({ id }) => id === "qingnang")!;
  const play = { type: "useJinnang", cardId: "窃玉偷香" } as const;
  engine.gainSkill(0, "delongwangshu");
  giveJinnang(engine, 0, [play.cardId]);
  giveTreasure(engine, 1, [treasure]);
  return { engine, treasure, play };
}

it("窃玉偷香同批缺少得宝回执时拒绝提取", () => {
  const { engine, treasure, play } = theftScene();
  engine.submitCommand(play);
  engine.submitCommand({ ...play, targets: [1] });
  const events = redactEvents(engine.gameEvents, 1).filter(({ kind }) => kind !== "treasureGained");
  expect(() => extractBatchEvents(engine, events)).toThrow(`夺宝缺少得宝回执：${treasure.id}`);
});

it("窃得珍宝时得印静音，被动得银沿用归账声", async () => {
  const { engine, treasure, play } = theftScene();
  expect(await playCommand(engine, play)).toEqual([]);
  const calls = await playCommand(engine, { ...play, targets: [1] });

  expect(engine.players[0].treasures).toEqual([treasure]);
  const { groups } = readBroadcastHistory(seatReplicaForTest(engine, 1).snapshot, MAP.board);
  expect(groups[0].actions[0].receipts).toContainEqual(
    expect.objectContaining({ kind: "notice", text: `魏 窃得蜀的「${treasure.name}」` }),
  );
  expect(calls.filter((call) => call.op === "seal")).toMatchObject([{ char: "得", sound: null }]);
  expect(calls.filter((call) => call.op === "cashFly")).toMatchObject([
    { arrivalCues: [{ event: "coin" }] },
  ]);
  expect(calls.filter((call) => call.op === "sound")).toEqual([]);
});
