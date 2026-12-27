import { answerRoundSkillDraft } from "./round-skill-answers";
import { RecentBroadcast } from "@app/fx/recent-broadcast";
import { afterEach, expect, it } from "bun:test";
import { GameEngine, type GameCommand } from "@dafung/core/engine/authority";
import { tileIndexOfProperty } from "@dafung/core/engine/board";
import { loadMap } from "@dafung/core/engine/board-loader";
import { createDice } from "@dafung/core/engine/dice";
import { applyCityDamage } from "@dafung/core/engine/defense";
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
const contestedCity = "prop-wujun"; // 吴郡 2300 两，轮末收入 115 两
const roundBonus: TriggerSkill = {
  id: "test-round-end-bonus",
  name: "轮末测试技",
  desc: "轮末得银 3 两",
  when: "RoundEnd",
  stage: "during",
  effect: "gainCash",
  params: { amount: 3 },
};
const incomeBonus: TriggerSkill = {
  ...roundBonus,
  id: "test-income-bonus",
  name: "得银测试技",
  desc: "得银时再获 7 两",
  when: "CashGained",
  stage: "after",
  params: { amount: 7 },
};

afterEach(() => {
  for (const skill of [roundBonus, incomeBonus]) {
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
    tile.id === contestedCity ? { ...tile, price: 5e307 } : tile,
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
    delta: 7.5e306,
  });
  expect(e.players[0].cash).toBe(7.5e306);
});

it("投石攻陷高价城时，发放攻陷奖励并按 1 比 39 分配结算奖励", () => {
  const e = makeEngine(highPriceMap);
  armPhase(e, { phase: "Playing", activeIndex: 0, turnPhase: "AwaitingJinnang" });
  grantProperty(e, 1, contestedCity, 1);
  applyCityDamage(e, e.players[1], contestedCity, 39, e.players[2]);
  giveJinnang(e, 0, ["投石"]);
  submit(e, { type: "useJinnang", cardId: "投石" });
  submit(e, {
    type: "useJinnang",
    cardId: "投石",
    targets: [tileIndexOfProperty(e.board, contestedCity)],
  });

  expect(e.gameEvents.filter((event) => event.kind === "cashChanged")).toMatchObject([
    { seat: 0, reason: "city-damage", delta: 5 },
    { seat: 0, reason: "city-conquest", delta: 2.5e306 },
    { seat: 0, reason: "city-conquest-pool", delta: 1.25e305 },
    { seat: 2, reason: "city-conquest-pool", delta: 4.875e306 },
  ]);
  expect(e.players[0].cash).toBe(2.625e306);
  expect(e.players[2].cash).toBe(4.875e306);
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

it("轮末按易主后归属及降级后等级逐城发银，最高现金并列拼点", () => {
  const e = makeEngine();
  armPhase(e, { phase: "Playing", activeIndex: 2, turnPhase: "AwaitingJinnang" });
  grantProperty(e, 3, "prop-xiapi", 3); // 下邳 2300 两，降为 2 级后领 161 两
  grantProperty(e, 3, "prop-youzhou", 2); // 幽州 1800 两，降为 1 级后领 90 两
  giveJinnang(e, 2, ["投石", "投石"]);
  for (const propertyId of ["prop-xiapi", "prop-youzhou"]) {
    setDefense(e, 3, propertyId, 1);
    submit(e, { type: "useJinnang", cardId: "投石" });
    submit(e, {
      type: "useJinnang",
      cardId: "投石",
      targets: [tileIndexOfProperty(board, propertyId)],
    });
  }
  expect(e.players[3].properties).toMatchObject([
    { propertyId: "prop-xiapi", level: 2 },
    { propertyId: "prop-youzhou", level: 1 },
  ]);
  grantProperty(e, 1, contestedCity, 1);
  setDefense(e, 1, contestedCity, 1);
  const tile = tileIndexOfProperty(board, contestedCity);
  placePlayer(e, 2, tile);
  e.gainSkill(2, "huogong");
  armPhase(e, { turnPhase: "AwaitingJinnang" });
  submit(e, { type: "useSkill", skillId: "huogong" });
  submit(e, { type: "useSkill", skillId: "huogong", targets: [tile] });
  expect(e.findOwner(contestedCity)).toBe(e.players[2]);
  armPhase(e, { turnPhase: "AwaitingDecision" });
  submit(e, { type: "endDecision" });
  expect(e.activeIndex).toBe(3);

  const target = e.targetNetWorth;
  setCash(e, 0, target);
  setCash(e, 2, target - 85);
  setCash(e, 3, target - 221);
  pinDice(e, "duel", [2, 5]);
  armPhase(e, { turnPhase: "AwaitingDecision" });
  const replica = seatReplicaForTest(e, 2);
  submit(e, { type: "endDecision" });
  applySeatEventsForTest(replica, e, 2);

  for (const state of [e.snapshot(), replica.snapshot]) {
    expect(state.players.map(({ cash }) => cash)).toEqual([
      target,
      10000,
      target + 30,
      target + 30,
    ]);
    expect(state.winner).toBe(state.players[3].id);
    const queried = readSeatBoard(state.players, { board, catalog });
    expect(
      readOwnedCities(queried, 3).map(({ tile, owner }) => [tile.propertyId, owner.currentIncome]),
    ).toEqual([
      ["prop-youzhou", 90],
      ["prop-xiapi", 161],
    ]);
    expect(queried.cities[tileIndexOfProperty(board, "prop-kuiji")]).toMatchObject({
      owner: null,
      income: 115,
    });
  }
  expect(
    e.gameEvents.filter((ev) => ev.kind === "cashChanged" && ev.reason === "city-income"),
  ).toMatchObject([
    { seat: 2, delta: 115 },
    { seat: 3, delta: 161 },
    { seat: 3, delta: 90 },
  ]);
  expect(e.gameEvents.map((ev) => ev.kind)).toEqual([
    "turnEnded",
    "roundEnded",
    "cashChanged",
    "cashChanged",
    "cashChanged",
    "duelResolved",
    "gameOver",
  ]);
});

it("轮末技能、守城收益、得银技能依序结清，轮首从锚点开回合", () => {
  const skills = [roundBonus, incomeBonus];
  SKILLS.push(...skills);
  const e = makeEngine();
  e.beginCapitalSelection();
  while (e.phase === "Setup")
    e.pickCapital(e.currentSetupPlayerIndex, e.firstAvailableCapitalIndex());
  const anchor = e.roundAnchor;
  const mover = (anchor + 3) % e.players.length;
  const later = (anchor + 1) % e.players.length;
  armPhase(e, { activeIndex: mover, turnPhase: "AwaitingJinnang" });
  const eligibleCities = e.board.tiles
    .map(({ propertyId }) => propertyId)
    .filter((id) => e.findOwner(id) === null && e.catalog.get(id)!.tier === "县");
  expect(eligibleCities.length).toBeGreaterThanOrEqual(2);
  grantProperty(e, anchor, eligibleCities[0], 1);
  grantProperty(e, later, eligibleCities[1], 3);
  const cashBefore = e.players.map(({ cash }) => cash);
  for (const [seat] of e.players.entries()) giveJinnang(e, seat, []);
  setJinnangPiles(e, ["横征暴敛"], []);

  for (const skill of skills) e.gainSkill(anchor, skill.id);
  armPhase(e, { turnPhase: "AwaitingDecision" });
  const replica = seatReplicaForTest(e, anchor);
  submit(e, { type: "endDecision" });
  applySeatEventsForTest(replica, e, anchor);
  expect(e.players[anchor].cash).toBe(cashBefore[anchor] + 100);
  expect(e.players[later].cash).toBe(cashBefore[later] + 180);
  expect(e.round).toBe(2);
  const broadcast = new RecentBroadcast();
  broadcast.accept({ board, ...replica.snapshot }, replica.snapshot.events);
  const settlement = broadcast.store
    .getState()
    .find(({ kind }) => kind === "roundEnd")
    ?.actions.flatMap(({ receipts }) => receipts)
    .find((entry) => entry.kind === "round");
  expect(settlement).toMatchObject({
    kind: "round",
    number: 1,
    complete: true,
    cash: [
      { seat: anchor, amount: 90, tileIndex: tileIndexOfProperty(board, eligibleCities[0]) },
      { seat: later, amount: 180, tileIndex: tileIndexOfProperty(board, eligibleCities[1]) },
    ],
  });
  expect(e.gameEvents.map((ev) => ev.kind)).toEqual([
    "turnEnded",
    "roundEnded",
    "cashChanged",
    "skillFired",
    "cashChanged",
    "cashChanged",
    "skillFired",
    "cashChanged",
    "roundSkillDraftOpened",
  ]);
  answerRoundSkillDraft(e);
  expect(e.activeIndex).toBe(anchor);
  expect(e.turnNumber).toBe(2);
  expect(
    e.gameEvents
      .filter(
        (event) =>
          event.kind !== "skillGained" &&
          event.kind !== "skillFired" &&
          !(event.kind === "cashChanged" && event.reason === "skill"),
      )
      .map((event) => event.kind),
  ).toEqual(["roundStarted", "turnStarted", "jinnangDrawn", "jinnangPhaseResumed"]);
});
