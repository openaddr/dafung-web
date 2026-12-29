import { expect, it } from "bun:test";
import type { GameEngine } from "@dafung/core/engine/authority";
import { tileIndexOfProperty } from "@dafung/core/engine/board";
import { applyCityDamage } from "@dafung/core/engine/defense";
import { SKILLS, type TriggerSkill } from "@dafung/core/engine/skills";
import {
  armBankrupt,
  armFirstTrend,
  armLanding,
  armPhase,
  giveJinnang,
  grantProperty,
  pinDice,
  placePlayer,
  setCash,
  setDefense,
} from "@dafung/core/engine/planter";
import { finishSetup, makeFactionGame } from "./guanzhong-opening";
import { MAP } from "../scripts/engine-helpers";
import { applySeatEventsForTest, seatReplicaForTest } from "./online/seat-replica-fixture";

const CITY = "prop-wujun"; // 购入价 2300，两项攻陷奖励各按此计价。
const TILE = tileIndexOfProperty(MAP.board, CITY);

const makeEngine = () => makeFactionGame(["魏", "蜀", "吴", "汉", "晋"]);

function makeCapitalEngine(): GameEngine {
  const e = makeEngine();
  finishSetup(e);
  for (const [seat] of e.players.entries()) giveJinnang(e, seat, []);
  return e;
}

function playCityCard(e: GameEngine, seat: number, cardId: string, tileIndex: number): void {
  armPhase(e, { activeIndex: seat, turnPhase: "AwaitingJinnang" });
  giveJinnang(e, seat, [cardId]);
  expect(e.submitCommand({ type: "useJinnang", cardId })).toBeUndefined();
  expect(e.submitCommand({ type: "useJinnang", cardId, targets: [tileIndex] })).toBeUndefined();
}

function burnCity(e: GameEngine, seat: number): void {
  placePlayer(e, seat, TILE);
  armPhase(e, { phase: "Playing", activeIndex: seat, turnPhase: "AwaitingJinnang" });
  giveJinnang(e, seat, ["火烧连营"]);
  e.submitCommand({ type: "useJinnang", cardId: "火烧连营" });
  e.submitCommand({ type: "useJinnang", cardId: "火烧连营", targets: [TILE] });
}

it("开疆拓土中都城攻陷只扣 101 两的一半按扣盾扣防分银，回城后重算贡献", () => {
  const e = makeCapitalEngine();
  armPhase(e, { round: 8 });
  armFirstTrend(e, "开疆拓土");
  const owner = 2;
  const { capitalIndex } = e.players[owner];
  const { propertyId } = e.board.at(capitalIndex);
  playCityCard(e, owner, "布防", capitalIndex);
  setDefense(e, owner, propertyId, 2);
  playCityCard(e, 4, "投石", capitalIndex);
  playCityCard(e, 1, "投石", capitalIndex);
  armBankrupt(e, 4);
  e.gainSkill(3, "yuli");
  setCash(e, owner, 101);
  const before = e.players.map(({ cash }) => cash);

  giveJinnang(e, 0, ["投石"]);
  armPhase(e, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
  e.submitCommand({ type: "useJinnang", cardId: "投石" });
  const replica = seatReplicaForTest(e, owner);
  e.submitCommand({ type: "useJinnang", cardId: "投石", targets: [capitalIndex] });
  applySeatEventsForTest(replica, e, owner);

  for (const state of [e.snapshot(), replica.snapshot]) {
    expect(state.players.map(({ cash }, seat) => cash - before[seat])).toEqual([
      30, 30, -50, 20, 0,
    ]);
    expect(state.players[owner].properties).toContainEqual(
      expect.objectContaining({
        propertyId,
        defense: 0,
        damageRanking: [
          { seat: 4, damage: 3 },
          { seat: 1, damage: 3 },
          { seat: 0, damage: 2 },
        ],
      }),
    );
  }
  expect(
    e.gameEvents.filter((event) => event.kind === "cashChanged" && event.seat !== 3),
  ).toMatchObject([
    { seat: owner, delta: -50 },
    { seat: 0, reason: "city-damage", delta: 10 },
    { seat: 0, reason: "city-conquest-pool", delta: 20 },
    { seat: 1, reason: "city-conquest-pool", delta: 30 },
  ]);

  armPhase(e, { activeIndex: owner, turnPhase: "Roll" });
  placePlayer(e, owner, MAP.board.at(capitalIndex - 1).index);
  pinDice(e, "march", [1]);
  e.submitCommand({ type: "rollAndMove" });
  setDefense(e, owner, propertyId, 2);
  setCash(e, owner, 21);
  playCityCard(e, 1, "投石", capitalIndex);

  expect(e.players[owner].cash).toBe(11);
  expect(
    e.gameEvents.filter(
      (event) => event.kind === "cashChanged" && event.reason === "city-conquest-pool",
    ),
  ).toMatchObject([{ seat: 1, delta: 10 }]);

  setCash(e, owner, 30001);
  armPhase(e, { turnPhase: "EndTurn" });
  e.endTurn();
  expect(seatReplicaForTest(e, owner).snapshot.statistics?.seats).toMatchObject([
    { city: { breached: 1, captured: 0 } },
    { city: { breached: 1, captured: 0 } },
    { city: { breached: 0, captured: 0 } },
    { city: { breached: 0, captured: 0 } },
    { city: { breached: 0, captured: 0 } },
  ]);
});

it.each([
  { cash: 101, remaining: 51, loss: 50, yuli: 20 },
  { cash: 1, remaining: 1, loss: 0, yuli: 0 },
])("火烧连营误伤己都城，现金 $cash 两实扣 $loss 两归国库", ({ cash, remaining, loss, yuli }) => {
  const e = makeCapitalEngine();
  // 火源前方两格都无主，排除误伤其他都城带来的即时奖励。
  const owner = e.players.findIndex(
    ({ capitalIndex }, seat) =>
      seat !== 0 &&
      [1, 2].every((step) => e.findOwner(e.board.at(capitalIndex + step).propertyId) === null),
  );
  expect(owner).toBeGreaterThan(0);
  const { capitalIndex } = e.players[owner];
  const { propertyId } = e.board.at(capitalIndex);
  armPhase(e, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
  setDefense(e, owner, propertyId, 1);
  setCash(e, owner, cash);
  e.gainSkill(0, "yuli");
  const before = e.players[0].cash;

  playCityCard(e, owner, "火烧连营", capitalIndex);

  expect(e.players[owner].cash).toBe(remaining);
  expect(e.players[0].cash).toBe(before + yuli);
  expect(e.players[owner].properties).toContainEqual(
    expect.objectContaining({ propertyId, defense: 0 }),
  );
  const losses = e.gameEvents.filter(
    (event) => event.kind === "cashChanged" && event.reason === "capital-conquest-loss",
  );
  expect(losses).toMatchObject(
    loss === 0 ? [] : [{ seat: owner, delta: -50, cityCashLoss: { propertyId, toTreasury: true } }],
  );

  playCityCard(e, owner, "火烧连营", capitalIndex);
  expect(e.players[owner].cash).toBe(remaining);
  expect(
    e.gameEvents.some(
      (event) => event.kind === "cashChanged" && event.reason === "capital-conquest-loss",
    ),
  ).toBe(false);
});

it("开疆拓土中魏打出最后一击，蜀接城获奖，分池照常且收尾才判胜", () => {
  const bonus: TriggerSkill = {
    id: "expansion-bonus",
    name: "得银测试技",
    desc: "每次得银后获得 2 两",
    when: "CashGained",
    stage: "after",
    effect: "gainCash",
    params: { amount: 2 },
  };
  SKILLS.push(bonus);
  try {
    const e = makeEngine();
    grantProperty(e, 2, CITY, 1);
    setDefense(e, 2, CITY, 5);
    armPhase(e, { phase: "Playing", round: 8 });
    armFirstTrend(e, "开疆拓土");
    playCityCard(e, 1, "投石", TILE);
    expect(e.players[1].cash).toBe(10015);
    // 蜀的分池与活动奖励各触发一次得银，最后一笔触发后恰好达标。
    setCash(e, 1, e.targetNetWorth - 642);
    e.gainSkill(1, bonus.id);
    playCityCard(e, 0, "投石", TILE);
    expect(e.findOwner(CITY)).toBe(e.players[1]);
    expect(e.gameEvents.filter((event) => event.kind === "cashChanged")).toMatchObject([
      { seat: 0, reason: "city-damage", delta: 10 },
      { seat: 0, reason: "city-conquest", delta: 115 },
      { seat: 0, reason: "city-conquest-pool", delta: 92 },
      { seat: 1, reason: "city-conquest-pool", delta: 138 },
      { seat: 1, reason: "skill", delta: 2 },
      { seat: 1, reason: "trend-expansion", delta: 500 },
      { seat: 1, reason: "skill", delta: 2 },
    ]);
    expect(e.players[1].cash).toBe(e.targetNetWorth);
    expect(e.winner).toBeNull();
    armPhase(e, { turnPhase: "AwaitingDecision" });
    expect(e.submitCommand({ type: "endDecision" })).toBeUndefined();
    expect(e.winner).toBe(e.players[1]);
  } finally {
    SKILLS.splice(SKILLS.indexOf(bonus), 1);
  }
});

it("预告轮买入后夺回旧城不领奖，同一座城可让不同玩家获奖，领过后再接手不重发", () => {
  const e = makeEngine();
  armPhase(e, { phase: "Playing", round: 7, activeIndex: 4, turnPhase: "AwaitingDecision" });
  armFirstTrend(e, "开疆拓土");
  armLanding(e, { kind: "PropertyAvailable", propertyId: CITY });
  expect(e.submitCommand({ type: "buyProperty" })).toBeUndefined();
  expect(e.players[4].cash).toBe(7815); // 仅付城价 2300，轮末领守城收益 115。
  expect(e.trend).toMatchObject({ phase: "active", startRound: 8, endRound: 9 });

  const take = (from: number, to: number) => {
    setDefense(e, from, CITY, 1);
    const before = e.players[from].cash;
    playCityCard(e, to, "投石", TILE);
    expect(e.players[from].cash).toBe(before);
    expect(e.findOwner(CITY)).toBe(e.players[to]);
    return e.gameEvents
      .filter((event) => event.kind === "cashChanged" && event.reason === "trend-expansion")
      .map((event) => event.seat);
  };
  expect(take(4, 1)).toEqual([1]);
  expect(take(1, 0)).toEqual([0]);
  expect(take(0, 4)).toEqual([]);
  armPhase(e, { turnPhase: "AwaitingDecision" });
  expect(e.submitCommand({ type: "endDecision" })).toBeUndefined();
  expect(e.round).toBe(9);
  expect(take(4, 1)).toEqual([]);
  armPhase(e, { activeIndex: 4, turnPhase: "AwaitingDecision" });
  armLanding(e, { kind: "PropertyAvailable", propertyId: "prop-hanzhong" });
  expect(e.submitCommand({ type: "buyProperty" })).toBeUndefined();
  expect(e.players[4].properties).toHaveLength(1);
  expect(e.gameEvents).toContainEqual(
    expect.objectContaining({ kind: "cashChanged", reason: "trend-expansion", seat: 4 }),
  );
});

it("火攻打空后先达到同伤害者接城，最后一击独得攻陷奖励，事件批同步归属和分银", () => {
  const e = makeEngine();
  grantProperty(e, 2, CITY, 1);
  setDefense(e, 2, CITY, 10);
  // 种攻陷前的伤害记录，银两断言只核对下面的实际火攻。
  for (const seat of [4, 4, 4, 4, 4, 1, 0, 1, 0]) {
    applyCityDamage(e, e.players[2], CITY, 1, e.players[seat]);
  }
  armBankrupt(e, 4);

  armPhase(e, { activeIndex: 3, turnPhase: "AwaitingJinnang" });
  placePlayer(e, 3, TILE);
  e.gainSkill(3, "huogong");
  e.submitCommand({ type: "useSkill", skillId: "huogong" });
  const replica = seatReplicaForTest(e, 3);
  e.submitCommand({ type: "useSkill", skillId: "huogong", targets: [TILE] });
  applySeatEventsForTest(replica, e, 3);
  expect(replica.snapshot.events.find((event) => event.kind === "assetTransferred")).toMatchObject({
    toSeat: 1,
    succession: "firstToReach",
  });

  for (const state of [e.snapshot(), replica.snapshot]) {
    expect(
      state.players.find((player) =>
        player.properties.some(({ propertyId }) => propertyId === CITY),
      ),
    ).toBe(state.players[1]);
    expect(state.players[1].properties).toEqual([
      expect.objectContaining({ propertyId: CITY, level: 1, defense: 40, damageRanking: [] }),
    ]);
    expect(state.players.map((player) => player.cash)).toEqual([10092, 10092, 10000, 10166, 10000]);
  }
  expect(e.gameEvents.filter((event) => event.kind === "cashChanged")).toMatchObject([
    { seat: 3, reason: "city-damage", delta: 5 },
    { seat: 3, reason: "city-conquest", delta: 115 },
    { seat: 3, reason: "city-conquest-pool", delta: 46 },
    { seat: 0, reason: "city-conquest-pool", delta: 92 },
    { seat: 1, reason: "city-conquest-pool", delta: 92 },
  ]);
});

it("火烧连营误伤己城，无合格接城者时回到无主且无人领赏", () => {
  const e = makeEngine();
  grantProperty(e, 2, CITY, 1);
  setDefense(e, 2, CITY, 1);
  armPhase(e, { phase: "Playing", activeIndex: 2, turnPhase: "AwaitingJinnang" });
  placePlayer(e, 2, TILE);
  giveJinnang(e, 2, ["火烧连营"]);
  e.submitCommand({ type: "useJinnang", cardId: "火烧连营" });
  const replica = seatReplicaForTest(e, 1);
  e.submitCommand({ type: "useJinnang", cardId: "火烧连营", targets: [TILE] });
  applySeatEventsForTest(replica, e, 1);
  const { events, players } = replica.snapshot;
  expect(
    events.filter((event) => event.kind === "assetTransferred" || event.kind === "cashChanged"),
  ).toMatchObject([
    { kind: "assetTransferred", seat: 2, toSeat: null, holding: null, succession: "unowned" },
  ]);
  expect(players[2].properties).toEqual([]);
});

it("己方火烧攻陷时按存活敌方的既有伤害接城，从当前席依次分满 230 两", () => {
  const e = makeEngine();
  grantProperty(e, 2, CITY, 1);
  setDefense(e, 2, CITY, 8);
  for (const seat of [0, 1, 3, 0, 1, 3, 3]) {
    applyCityDamage(e, e.players[2], CITY, 1, e.players[seat]);
  }

  burnCity(e, 2);

  expect(e.findOwner(CITY)).toBe(e.players[3]);
  expect(e.gameEvents.filter((event) => event.kind === "cashChanged")).toMatchObject([
    { seat: 3, reason: "city-conquest-pool", delta: 99 },
    { seat: 0, reason: "city-conquest-pool", delta: 66 },
    { seat: 1, reason: "city-conquest-pool", delta: 65 },
  ]);
  expect(e.players.map((player) => player.cash)).toEqual([10066, 10065, 10000, 10099, 10000]);
});

it("燃烧攻陷时从当前行动席位起发攻陷奖金和分池", () => {
  const e = makeEngine();
  grantProperty(e, 2, CITY, 1);
  setDefense(e, 2, CITY, 5);
  applyCityDamage(e, e.players[2], CITY, 1, e.players[0]);

  burnCity(e, 1);
  for (let turn = 1; turn <= 4; turn++) {
    expect(e.activeIndex).toBe(turn);
    armPhase(e, { turnPhase: "AwaitingDecision" });
    e.submitCommand({ type: "endDecision" });
  }

  const rewards = e.gameEvents.filter(
    (event) =>
      event.kind === "cashChanged" &&
      (event.reason === "city-conquest" || event.reason === "city-conquest-pool"),
  );
  expect(rewards).toMatchObject([
    { seat: 0, reason: "city-conquest-pool", delta: 46 },
    { seat: 1, reason: "city-conquest", delta: 115 },
    { seat: 1, reason: "city-conquest-pool", delta: 184 },
  ]);
});
