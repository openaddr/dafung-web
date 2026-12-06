import { expect, it } from "bun:test";
import { extractBatchEvents } from "@app/fx/event-extract";
import { present } from "@app/fx/orchestrator";
import { createMemorySink } from "@app/fx/sinks";
import { GameEngine, type GameCommand } from "@dafung/core/engine/authority";
import { loadMap } from "@dafung/core/engine/board-loader";
import { createDice } from "@dafung/core/engine/dice";
import { armPhase, giveJinnang, giveTreasure } from "@dafung/core/engine/planter";
import { TREASURES } from "@dafung/core/engine/treasures";
import { redactEvents } from "@dafung/core/room/seat-projection";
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
    rngState: 1,
    die: 1,
    trail: "treasureGain ",
    sounds: ["treasure"],
  },
  { label: "落空", outcome: "missed", rngState: 45, die: 6, trail: "treasureMiss ", sounds: [] },
])(
  "独立探宝$label时旁观席可读骰点与结果，得印和声音随结算",
  async ({ outcome, rngState, die, trail, sounds }) => {
    const engine = makeEngine();
    engine.beginCapitalSelection();
    for (let i = 0; i < engine.players.length; i++) {
      engine.pickCapital(engine.currentSetupPlayerIndex, engine.offeredCapitals[0]);
    }
    const mark = engine.gameEvents.length;
    engine.dice.setRngState(rngState);
    const explorer = engine.activePlayer;
    engine.drawTreasureAt(explorer, engine.board.at(explorer.position).name);

    const sink = createMemorySink();
    const observer = 1 - engine.activeIndex;
    const announced = redactEvents(engine.gameEvents.slice(mark), observer);
    await present(extractBatchEvents(engine, announced), sink);
    const { calls } = sink;

    expect(calls).toContainEqual(
      expect.objectContaining({
        op: "treasureExploration",
        event: expect.objectContaining({
          seat: engine.activeIndex,
          tileIndex: explorer.position,
          outcome: expect.objectContaining({
            kind: outcome,
            die,
          }),
        }),
      }),
    );
    expect(engine.log.some((line) => line.detail.startsWith(trail))).toBe(true);
    expect(
      calls.flatMap((call) => (call.op === "seal" && call.char === "得" ? [call.sound] : [])),
    ).toEqual([...sounds]);
  },
);

it("窃宝选人无结果声，得印闷拨与被动得银各随结算", async () => {
  const engine = makeEngine();
  armPhase(engine, { phase: "Playing", turnPhase: "AwaitingJinnang", activeIndex: 0 });
  const treasure = TREASURES.find(({ id }) => id === "qingnang")!;
  engine.gainSkill(0, "delongwangshu");
  giveJinnang(engine, 0, ["窃玉偷香"]);
  giveTreasure(engine, 1, [treasure]);

  expect(await playCommand(engine, { type: "useJinnang", cardId: "窃玉偷香" })).toEqual([]);
  const calls = await playCommand(engine, {
    type: "useJinnang",
    cardId: "窃玉偷香",
    targets: [1],
  });

  expect(engine.players[0].treasures).toEqual([treasure]);
  expect(calls.filter((call) => call.op === "seal")).toMatchObject([
    { char: "得", sound: "treasureStolen" },
  ]);
  expect(calls.filter((call) => call.op === "cashFly")).toMatchObject([
    { arrivalCues: [{ event: "coin" }] },
  ]);
  expect(calls.filter((call) => call.op === "sound")).toEqual([]);
});

it("习得技能时，学习声随公开宣告响起", async () => {
  const engine = makeEngine();
  engine.gainSkill(0, "huogong");
  const sink = createMemorySink();
  await present(extractBatchEvents(engine, engine.gameEvents), sink);
  expect(sink.calls.filter(({ op }) => op === "sound")).toEqual([
    { op: "sound", event: "skillLearned" },
  ]);
  expect(sink.calls.filter((call) => call.op === "citySettlement").at(-1)?.readout).toContainEqual(
    expect.objectContaining({ kind: "notice", text: "魏 习得「火攻」" }),
  );
});
