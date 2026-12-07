import { answerRoundSkillDraft } from "./round-skill-answers";
import { createExtractCursors, extractBatchEvents } from "@app/fx/event-extract";
import { afterEach, expect, it } from "bun:test";
import { GameEngine, type GameCommand } from "@dafung/core/engine/authority";
import { tileIndexOfProperty } from "@dafung/core/engine/board";
import { loadMap } from "@dafung/core/engine/board-loader";
import { createDice } from "@dafung/core/engine/dice";
import { defineChoiceEffect, EFFECTS, type EffectCtx } from "@dafung/core/engine/effects";
import {
  armPhase,
  giveJinnang,
  grantProperty,
  pinDice,
  placePlayer,
  setCash,
  setDefense,
  setJinnangPiles,
} from "@dafung/core/engine/planter";
import { SKILLS, type TriggerSkill } from "@dafung/core/engine/skills";
import { readOwnedCities, readSeatBoard } from "@dafung/core/protocol/seat-queries";
import guanzhong from "../packages/core/maps/guanzhong.json";
import { applySeatEventsForTest, seatReplicaForTest } from "./online/seat-replica-fixture";

const MAP = loadMap(guanzhong);
const { board, catalog } = MAP;
const contestedCity = "prop-wujun"; // 吴郡 3000 两，轮末收入 90 两
const roundEndEffect = "test-round-end-choice";
const cityIncomeEffect = "test-city-income-choice";
const offerChoice = (_engine: GameEngine, ctx: EffectCtx) => ({
  skillId: ctx.skillId,
  ownerSeat: ctx.owner,
  subjectSeat: ctx.subject,
});
const chooseAtRoundEnd: TriggerSkill = {
  id: "test-round-end-choice",
  name: "轮末选择",
  desc: "测试轮末续作",
  when: "RoundEnd",
  stage: "during",
  effect: roundEndEffect,
};
const chooseAtIncome: TriggerSkill = {
  ...chooseAtRoundEnd,
  id: "test-income-choice",
  name: "得银选择",
  when: "CashGained",
  effect: cityIncomeEffect,
};
const gainAfterIncome: TriggerSkill = {
  ...chooseAtIncome,
  id: "test-income-after",
  stage: "after",
  effect: "gainCash",
  params: { amount: 7 },
};

afterEach(() => {
  delete EFFECTS[roundEndEffect];
  delete EFFECTS[cityIncomeEffect];
  for (const skill of [chooseAtRoundEnd, chooseAtIncome, gainAfterIncome]) {
    const index = SKILLS.indexOf(skill);
    if (index !== -1) SKILLS.splice(index, 1);
  }
});

function makeEngine({ board, catalog, targetNetWorth } = MAP): GameEngine {
  return new GameEngine(board, catalog, createDice(7), {
    seats: ["魏", "蜀", "吴", "汉"].map((guohao) => ({ name: guohao, guohao, isBot: false })),
    targetNetWorth,
    startingCash: 10000,
    startingTreasures: 0,
  });
}

function submit(e: GameEngine, command: GameCommand): void {
  e.submitCommand(JSON.parse(JSON.stringify(command)));
}

const highPriceMap = loadMap({
  ...guanzhong,
  targetNetWorth: Number.MAX_VALUE,
  tiles: guanzhong.tiles.map((tile) =>
    tile.id === contestedCity ? { ...tile, price: 4e307 } : tile,
  ),
});

it("轮末按大额购入价发放 4 级非都城的守城收益", () => {
  const e = makeEngine(highPriceMap);
  armPhase(e, { phase: "Playing", activeIndex: 3, turnPhase: "AwaitingDecision" });
  grantProperty(e, 0, contestedCity, 4);

  submit(e, { type: "endDecision" });

  expect(e.gameEvents.find((event) => event.kind === "cashChanged")).toMatchObject({
    seat: 0,
    reason: "city-income",
    delta: 2.4e306,
  });
  expect(e.players[0].cash).toBe(2.4e306);
});

it("轮末现金加上守城收益超出有限范围时，到账前报告", () => {
  const e = makeEngine(highPriceMap);
  const cash = 1.78e308;
  armPhase(e, { phase: "Playing", activeIndex: 3, turnPhase: "AwaitingDecision" });
  grantProperty(e, 0, contestedCity, 4);
  setCash(e, 0, cash);

  expect(() => submit(e, { type: "endDecision" })).toThrow(/守城收益.*余额.*有限数/);

  const { players, events } = e.snapshot();
  expect(players[0].cash).toBe(cash);
  expect(
    events.some((event) => event.kind === "cashChanged" && event.reason === "city-income"),
  ).toBe(false);
});

it("轮末按易主后归属及降级后等级逐城发银，跳过者照领，最高现金并列拼点", () => {
  const e = makeEngine();
  armPhase(e, { phase: "Playing", activeIndex: 2, turnPhase: "AwaitingJinnang" });
  grantProperty(e, 3, "prop-xiapi", 3); // 下邳 3000 两，休整降为 2 级，当轮领 120 两
  grantProperty(e, 3, "prop-youzhou", 2); // 幽州 1800 两，休整降为 1 级，当轮领 54 两
  e.damageStamina(3, 100, null);
  expect(e.players[3].properties).toMatchObject([
    { propertyId: "prop-xiapi", level: 2 },
    { propertyId: "prop-youzhou", level: 1 },
  ]);
  grantProperty(e, 1, contestedCity, 1);
  setDefense(e, 1, contestedCity, 1);
  const tile = tileIndexOfProperty(board, contestedCity);
  placePlayer(e, 2, tile);
  e.gainSkill(2, "huogong");
  submit(e, { type: "useSkill", skillId: "huogong" });
  submit(e, { type: "useSkill", skillId: "huogong", targets: [tile] });
  expect(e.findOwner(contestedCity)).toBe(e.players[2]);

  setCash(e, 0, 30000);
  setCash(e, 2, 29940);
  setCash(e, 3, 29856);
  pinDice(e, "duel", [2, 5]);
  armPhase(e, { turnPhase: "AwaitingDecision" });
  const replica = seatReplicaForTest(e, 2);
  submit(e, { type: "endDecision" });
  applySeatEventsForTest(replica, e, 2);

  for (const state of [e.snapshot(), replica.snapshot]) {
    expect(state.players.map(({ cash }) => cash)).toEqual([30000, 10000, 30030, 30030]);
    expect(state.winner).toBe(state.players[3].id);
    const queried = readSeatBoard(state.players, { board, catalog });
    expect(
      readOwnedCities(queried, 3).map(({ tile, owner }) => [tile.propertyId, owner.currentIncome]),
    ).toEqual([
      ["prop-youzhou", 54],
      ["prop-xiapi", 120],
    ]);
    expect(queried.cities[tileIndexOfProperty(board, "prop-kuiji")]).toMatchObject({
      owner: null,
      income: 90,
    });
  }
  expect(
    e.gameEvents.filter((ev) => ev.kind === "cashChanged" && ev.reason === "city-income"),
  ).toMatchObject([
    { seat: 2, delta: 90 },
    { seat: 3, delta: 120 },
    { seat: 3, delta: 54 },
  ]);
  expect(e.gameEvents.map((ev) => ev.kind)).toEqual([
    "turnEnded",
    "turnSkipped",
    "roundEnded",
    "cashChanged",
    "cashChanged",
    "cashChanged",
    "duelResolved",
    "gameOver",
  ]);
});

it("结束实际回合后，下一轮所有诸侯休整也立即按本轮守城收益判胜", () => {
  const e = makeEngine();
  armPhase(e, { phase: "Playing", activeIndex: 3, turnPhase: "Roll" });
  grantProperty(e, 0, "prop-youzhou", 2); // 降为 1 级后仍保有幽州，收入 54 两
  setCash(e, 0, 29946);

  for (const seat of [0, 1, 2, 3]) e.damageStamina(seat, 100, null);

  expect(e.players[0].cash).toBe(30000);
  expect(e.winner).toBe(e.players[0]);
  expect(e.round).toBe(1);
  expect(e.gameEvents.filter((event) => event.kind === "roundEnded")).toHaveLength(1);
  expect(e.gameEvents.filter((event) => event.kind === "turnSkipped")).toHaveLength(0);
});

it("全席休整时恢复轮末选择，守城收益达标就在本轮终局", () => {
  SKILLS.push(chooseAtRoundEnd);
  const e = makeEngine();
  armPhase(e, { phase: "Playing", activeIndex: 3, turnPhase: "Roll" });
  giveJinnang(e, 0, []);
  grantProperty(e, 0, "prop-youzhou", 2);
  setCash(e, 0, 29900);
  EFFECTS[roundEndEffect] = defineChoiceEffect("RoundEnd", offerChoice);
  e.gainSkill(0, chooseAtRoundEnd.id);

  for (const seat of [0, 1, 2, 3]) e.damageStamina(seat, 100, null);
  submit(e, { type: "respondSkillChoice", seat: 0, use: false });
  expect(e.round).toBe(2);
  expect(e.players[0].cash).toBe(29954);
  answerRoundSkillDraft(e);
  expect(e.turnPhase).toBe("AwaitingSkillChoice");

  const restored = makeEngine();
  restored.restoreFromSnapshot(JSON.parse(JSON.stringify(e.snapshot())));
  submit(restored, { type: "respondSkillChoice", seat: 0, use: false });
  expect(restored.players[0].cash).toBe(30008);
  expect(restored.round).toBe(2);
  expect(restored.winner).toBe(restored.players[0]);
  expect(restored.turnPhase).toBe("GameOver");
  expect(restored.gameEvents.some((event) => event.kind === "roundSkillDraftOpened")).toBe(false);
});

it("轮末与首笔得银各自应答后续发，跨过跳行动的轮次锚点并进入下一回合", () => {
  const skills = [chooseAtRoundEnd, chooseAtIncome, gainAfterIncome];
  SKILLS.push(...skills);
  const e = makeEngine();
  e.beginCapitalSelection();
  while (e.phase === "Setup")
    e.pickCapital(e.currentSetupPlayerIndex, e.firstAvailableCapitalIndex());
  const anchor = e.roundAnchor;
  const mover = (anchor + 3) % e.players.length;
  const later = (anchor + 1) % e.players.length;
  armPhase(e, { activeIndex: mover, turnPhase: "AwaitingJinnang" });
  e.damageStamina(anchor, 100, null);
  const eligibleCities = ["prop-jinyang", "prop-youzhou", "prop-liaodong", "prop-shangshi"].filter(
    (propertyId) => e.findOwner(propertyId) == null,
  );
  expect(eligibleCities.length).toBeGreaterThanOrEqual(2);
  grantProperty(e, anchor, eligibleCities[0], 1);
  grantProperty(e, later, eligibleCities[1], 1);
  const cashBefore = e.players.map(({ cash }) => cash);
  const cursors = createExtractCursors();

  for (const [seat] of e.players.entries()) giveJinnang(e, seat, []);
  setJinnangPiles(e, ["横征暴敛"], []);
  expect(e.players[anchor].skipTurns).toBe(2);

  EFFECTS[roundEndEffect] = defineChoiceEffect("RoundEnd", offerChoice);
  EFFECTS[cityIncomeEffect] = defineChoiceEffect("CashGained", offerChoice);
  for (const skill of skills) e.gainSkill(anchor, skill.id);
  armPhase(e, { turnPhase: "AwaitingDecision" });
  const replica = seatReplicaForTest(e, anchor);
  const readSettlement = (engine: GameEngine) => {
    applySeatEventsForTest(replica, engine, anchor);
    return extractBatchEvents(
      { board, ...replica.snapshot },
      replica.snapshot.events,
      undefined,
      null,
      cursors,
    )
      .filter((event) => event.kind === "citySettlement")
      .at(-1)
      ?.readout?.filter((entry) => entry.kind === "round")
      .at(-1);
  };
  submit(e, { type: "endDecision" });
  expect(e.turnPhase).toBe("AwaitingSkillChoice");
  expect(e.players.map(({ cash }) => cash)).toEqual(cashBefore);
  expect(e.gameEvents.filter((ev) => ev.kind === "roundEnded")).toHaveLength(1);
  expect(readSettlement(e)).toBeUndefined();

  submit(e, { type: "respondSkillChoice", seat: anchor, use: false });
  expect(e.turnPhase).toBe("AwaitingSkillChoice");
  expect(e.players[anchor].cash).toBe(cashBefore[anchor] + 54);
  expect(e.players[later].cash).toBe(cashBefore[later]);
  expect(readSettlement(e)).toMatchObject({
    kind: "round",
    number: 1,
    complete: false,
    cash: [{ seat: anchor, amount: 54, tileIndex: tileIndexOfProperty(board, eligibleCities[0]) }],
  });

  const restored = makeEngine();
  restored.restoreFromSnapshot(JSON.parse(JSON.stringify(e.snapshot())));
  submit(restored, { type: "respondSkillChoice", seat: anchor, use: false });
  expect(restored.players[anchor].cash).toBe(cashBefore[anchor] + 61);
  expect(restored.players[later].cash).toBe(cashBefore[later] + 54);
  expect(restored.round).toBe(2);
  expect(readSettlement(restored)).toMatchObject({
    kind: "round",
    number: 1,
    complete: true,
    cash: [
      { seat: anchor, amount: 54, tileIndex: tileIndexOfProperty(board, eligibleCities[0]) },
      { seat: later, amount: 54, tileIndex: tileIndexOfProperty(board, eligibleCities[1]) },
    ],
  });
  expect(restored.gameEvents.map((ev) => ev.kind)).toEqual([
    "skillChoiceAnswered",
    "cashChanged",
    "skillFired",
    "cashChanged",
    "roundSkillDraftOpened",
  ]);
  answerRoundSkillDraft(restored);
  expect(restored.activeIndex).toBe(later);
  expect(restored.players[anchor].skipTurns).toBe(1);
  expect(
    restored.gameEvents
      .filter((event) => event.kind !== "skillGained" && event.kind !== "skillFired")
      .map((event) => event.kind),
  ).toEqual(["roundStarted", "turnSkipped", "turnStarted", "jinnangDrawn", "jinnangPhaseResumed"]);
});
