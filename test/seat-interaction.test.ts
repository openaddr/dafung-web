import { expect, it } from "bun:test";
import {
  armDebt,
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
import { bankruptcyDecisionOf } from "@dafung/core/room/bankruptcy-decisions";
import { reactionChoicesForSeat } from "@dafung/core/room/reaction-decisions";
import { treasureDecisionOf } from "@dafung/core/room/treasure-decisions";
import { SeatInteraction } from "@dafung/core/protocol/seat-interaction";
import type { PlayerCommand, SeatDecision } from "@dafung/core/protocol/wire";
import { projectSeatSummary } from "@dafung/core/room/seat-projection";
import { autoSetup, createEngine, MAP } from "../scripts/engine-helpers";
import { unownedRoute } from "./city-route";

function playingEngine() {
  const engine = createEngine({
    seats: ["蜀", "吴", "魏"].map((guohao) => ({ name: guohao, guohao, isBot: false })),
    seed: 67,
    targetNetWorth: MAP.targetNetWorth,
    startingCash: MAP.startingCash,
    startingTreasures: 0,
  });
  autoSetup(engine);
  return engine;
}

it("军情密探同决策点重连保留合法草选，换决策点丢弃草选", () => {
  const engine = playingEngine();
  giveJinnang(engine, 0, ["军情密探", "火烧连营", "军情密探"]);
  armPhase(engine, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
  const delivered: { command: PlayerCommand; point: string }[] = [];
  const seat = new SeatInteraction((command, point) => {
    if (command.type !== "useJinnang") throw new Error("本例预期出牌命令");
    delivered.push({ command, point });
    engine.submitCommand(command);
  });
  const frame = (decisionPoint: string) => ({
    snapshot: projectSeatSummary(engine, 0),
    seat: 0,
    interactive: true,
    autopilotOn: false,
    decisionPoint,
    decisionOptions: {
      kind: "playJinnang",
      pendingJinnang: engine.pendingJinnang,
      pendingSkill: engine.pendingSkill,
    } satisfies SeatDecision["decisionOptions"],
  });
  seat.publish(frame("选牌"));
  seat.act({ type: "selectCard", handIndex: 2 });
  expect(delivered).toEqual([]);
  seat.act({ type: "confirm" });
  expect(delivered).toEqual([
    {
      command: { type: "useJinnang", cardId: "军情密探", handIndex: 2 },
      point: "选牌",
    },
  ]);

  seat.publish(frame("原目标段"));
  seat.act({ type: "toggleTarget", id: 1 });
  const next = frame("新目标段");
  seat.publish(next);
  expect(seat.view.jinnang?.targets?.selected).toEqual([]);
  expect(seat.act({ type: "toggleTarget", id: 1 }, "原目标段")).toMatchObject({
    status: "unavailable",
    reason: "决策点已失效",
  });
  expect(seat.view.jinnang?.canConfirm).toBe(false);
  seat.act({ type: "toggleTarget", id: 2 });
  expect(seat.act({ type: "toggleTarget", id: 0 })).toMatchObject({
    status: "unavailable",
    reason: expect.stringContaining("不能指定自己"),
  });
  expect(seat.view.jinnang?.targets?.selected).toEqual([2]);
  seat.publish(next, { reconnect: true });
  expect(JSON.parse(JSON.stringify(seat.view)).jinnang).toMatchObject({
    stage: "target",
    selectedHandIndex: 2,
    canConfirm: true,
    targets: { min: 1, max: 1, selected: [2] },
  });
  expect(delivered).toHaveLength(1);
  seat.publish(
    {
      ...next,
      snapshot: {
        ...next.snapshot,
        choices: next.snapshot.choices.map((choice) =>
          choice.targetSeat === 2 ? { ...choice, available: false, reason: "目标失效" } : choice,
        ),
      },
    },
    { reconnect: true },
  );
  expect(seat.view.jinnang?.targets?.selected).toEqual([]);
  seat.publish(next);
  expect(seat.view.jinnang?.targets?.selected).toEqual([]);
  expect(seat.view.jinnang?.canConfirm).toBe(false);
  seat.act({ type: "cancel" });
  expect(delivered.at(-1)).toEqual({
    command: { type: "useJinnang", cardId: "军情密探", handIndex: 2, cancel: true },
    point: "新目标段",
  });
  expect(engine.players[0].jinnangHand).toEqual(["军情密探", "火烧连营", "军情密探"]);
});

it("单款多件只预选首件，同款改选保留方式，撤销后同一步重连不填回", () => {
  const engine = playingEngine();
  const [city] = unownedRoute(engine, 1);
  grantProperty(engine, 0, city.propertyId, 1);
  armVisitor(engine, city.propertyId, 0);
  armPhase(engine, { activeIndex: 1, turnPhase: "AwaitingTreasureOwner" });
  const items = createTreasureDeck().filter(({ name }) => name === "胡饼");
  giveTreasure(engine, 0, items);
  const seat = new SeatInteraction(() => {
    throw new Error("交易草选不应发送指令");
  });
  const frame = {
    seat: 0,
    snapshot: projectSeatSummary(engine, 0),
    interactive: true,
    autopilotOn: false,
    decisionPoint: "本次交易",
    decisionOptions: treasureDecisionOf(engine),
  };
  seat.publish(frame);
  expect(seat.view.treasure).toMatchObject({
    selectedTreasure: { id: items[0].id },
    mode: null,
    canConfirm: false,
  });
  seat.act({ type: "chooseTreasureMode", mode: "premium" });
  seat.act({ type: "selectTreasure", treasureId: items[1].id });
  seat.publish(frame, { reconnect: true });
  expect(seat.view.treasure).toMatchObject({
    selectedTreasure: { id: items[1].id },
    mode: "premium",
    canConfirm: true,
  });
  expect(seat.act({ type: "back" }).status).toBe("draft");
  seat.publish(frame, { reconnect: true });
  expect(seat.view.treasure).toMatchObject({
    selectedTreasure: null,
    mode: null,
    canConfirm: false,
  });
  expect(seat.act({ type: "confirm" }).status).toBe("unavailable");
});

it("清算摘要按当前库存保留仍可变卖的珍宝实例", () => {
  const engine = playingEngine();
  armPhase(engine, { activeIndex: 0 });
  setCash(engine, 0, 100);
  armDebt(engine, 1000, null);
  const items = createTreasureDeck().filter(({ name }) => name === "小斛");
  giveTreasure(engine, 0, items);
  const seat = new SeatInteraction(() => {
    throw new Error("清算草选不应发送指令");
  });
  const publish = (reconnect: boolean) =>
    seat.publish(
      {
        snapshot: projectSeatSummary(engine, 0),
        seat: 0,
        interactive: true,
        autopilotOn: false,
        decisionPoint: "本次清算",
        decisionOptions: bankruptcyDecisionOf(engine),
      },
      { reconnect },
    );
  publish(false);
  for (const { id } of items)
    expect(seat.act({ type: "addBankruptcyAsset", asset: { kind: "treasure", id } })).toEqual({
      status: "draft",
    });

  giveTreasure(engine, 0, [items[1]]);
  publish(true);
  expect(seat.view.bankruptcy).toMatchObject({
    selected: [{ kind: "treasure", id: items[1].id }],
    selectedValue: 200,
    canConfirm: false,
  });
});

it("每次询问只为受询席草选首张识破，可撤选放行，换选后只扣确认的牌位", () => {
  const engine = playingEngine();
  giveJinnang(engine, 0, ["横征暴敛", "横征暴敛"]);
  giveJinnang(engine, 1, ["冲车", "识破诡计", "修缮", "识破诡计"]);
  giveJinnang(engine, 2, []);
  armPhase(engine, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
  engine.submitCommand({ type: "useJinnang", cardId: "横征暴敛", handIndex: 0 });
  const submitted: PlayerCommand[] = [];
  const seat = new SeatInteraction((command) => {
    if (command.type !== "respondReaction") throw new Error("本例预期反应应答");
    submitted.push(command);
    engine.submitCommand(command);
  });
  const observe = (index: number, point: string | null) =>
    seat.publish({
      snapshot: projectSeatSummary(engine, index),
      seat: index,
      interactive: true,
      autopilotOn: false,
      decisionPoint: point,
      decisionOptions: point === null ? undefined : reactionChoicesForSeat(engine, index),
      reactionDeadlineAt: 4150,
    });
  observe(2, null);
  expect(seat.view.reaction).toMatchObject({
    asked: false,
    playable: [],
    selectedCard: null,
    canRespond: false,
  });
  expect(seat.act({ type: "pass" }).status).toBe("unavailable");
  observe(1, "开窗");
  expect(seat.view.reaction).toMatchObject({
    asked: true,
    answered: false,
    canRespond: true,
    deadlineAt: 4150,
    selectedCard: { cardId: "识破诡计", handIndex: 1 },
    canConfirm: true,
  });
  expect(seat.act({ type: "selectCard", handIndex: 1 }).status).toBe("draft");
  expect(seat.view.reaction).toMatchObject({ selectedCard: null, canConfirm: false });
  expect(seat.act({ type: "confirm" }).status).toBe("unavailable");
  expect(submitted).toHaveLength(0);
  expect(seat.act({ type: "pass" }).status).toBe("submitted");

  engine.submitCommand({ type: "useJinnang", cardId: "横征暴敛", handIndex: 0 });
  observe(1, "再次开窗");
  expect(seat.view.reaction?.selectedCard).toEqual({ cardId: "识破诡计", handIndex: 1 });
  expect(seat.act({ type: "selectCard", handIndex: 3 }).status).toBe("draft");
  expect(seat.act({ type: "confirm" }).status).toBe("submitted");
  expect(submitted).toEqual([
    { type: "respondReaction", seat: 1, use: false },
    {
      type: "respondReaction",
      seat: 1,
      use: true,
      cardId: "识破诡计",
      handIndex: 3,
    },
  ]);
  expect(engine.players[1].jinnangHand).toEqual(["冲车", "识破诡计", "修缮"]);
});

it("拦检返回只撤手选城，撤牌同时清城，同窗重连不恢复已撤草选", () => {
  const engine = playingEngine();
  const [start, first, last] = unownedRoute(engine, 4);
  placePlayer(engine, 0, start.index);
  for (const city of [first, last]) grantProperty(engine, 1, city.propertyId, 1);
  giveJinnang(engine, 1, ["半路杀出"]);
  armPhase(engine, { activeIndex: 0, turnPhase: "Roll" });
  pinDice(engine, "march", [3]);
  engine.rollAndMove();
  const submitted: PlayerCommand[] = [];
  const seat = new SeatInteraction((command) => submitted.push(command));
  const frame = {
    snapshot: projectSeatSummary(engine, 1),
    seat: 1,
    interactive: true,
    autopilotOn: false,
    decisionPoint: "拦检",
    decisionOptions: reactionChoicesForSeat(engine, 1),
  };
  seat.publish(frame);
  const pick = { type: "toggleTarget", id: last.index } as const;
  seat.act(pick);
  expect(seat.act({ type: "back" }).status).toBe("draft");
  seat.publish(frame, { reconnect: true });
  expect(seat.view.reaction).toMatchObject({
    selectedCard: { handIndex: 0 },
    selectedMarchTarget: null,
    canClearMarchTarget: false,
    canConfirm: false,
  });
  seat.act(pick);
  seat.act({ type: "selectCard", handIndex: 0 });
  seat.publish(frame, { reconnect: true });
  expect(seat.view.reaction).toMatchObject({ selectedCard: null, selectedMarchTarget: null });
  expect(seat.act(pick).status).toBe("unavailable");
  seat.act({ type: "selectCard", handIndex: 0 });
  expect(seat.view.reaction).toMatchObject({ selectedMarchTarget: null, canConfirm: false });
  seat.act(pick);
  expect(seat.view.reaction?.canConfirm).toBe(true);
  seat.act({ type: "pass" });
  expect(submitted).toEqual([{ type: "respondReaction", seat: 1, use: false }]);
});
