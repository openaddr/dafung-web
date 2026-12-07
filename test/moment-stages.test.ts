import { applySeatEventsForTest, seatReplicaForTest } from "./online/seat-replica-fixture";
import { afterEach, expect, it } from "bun:test";
import { GameEngine, type GameCommand } from "@dafung/core/engine/authority";
import { loadMap } from "@dafung/core/engine/board-loader";
import { fullDefenseOf } from "@dafung/core/engine/defense";
import { createDice } from "@dafung/core/engine/dice";
import { EFFECTS } from "@dafung/core/engine/effects";
import { armPhase, giveJinnang, grantProperty, setDefense } from "@dafung/core/engine/planter";
import { SKILLS, type TriggerSkill } from "@dafung/core/engine/skills";
import guanzhong from "../packages/core/maps/guanzhong.json";

const { board, catalog } = loadMap(guanzhong);
const cityBefore: TriggerSkill = {
  id: "city-demolished-before",
  name: "城池受损前测试技",
  desc: "得到银两",
  when: "PropertyDemolished",
  stage: "before",
  effect: "gainCash",
  params: { amount: 7 },
};
const cityDuring: TriggerSkill = {
  id: "city-demolished-during",
  name: "城池受损时测试技",
  desc: "得到银两",
  when: "PropertyDemolished",
  stage: "during",
  effect: "gainCash",
  params: { amount: 9 },
};
const cityAfter: TriggerSkill = {
  id: "city-demolished-after",
  name: "城池受损后测试技",
  desc: "得到银两",
  when: "PropertyDemolished",
  stage: "after",
  effect: "gainCash",
  params: { amount: 11 },
};
const cityLost: TriggerSkill = {
  id: "city-lost",
  name: "失城测试技",
  desc: "得到银两",
  when: "PropertyLost",
  stage: "during",
  effect: "gainCash",
  params: { amount: 17 },
};
const cityReward: TriggerSkill = {
  id: "city-reward",
  name: "城损得银测试技",
  desc: "获得即时奖励时再得到银两",
  when: "CashGained",
  stage: "during",
  effect: "cityRewardTestBonus",
};

afterEach(() => {
  for (const skill of [cityBefore, cityDuring, cityAfter, cityLost, cityReward]) {
    const index = SKILLS.indexOf(skill);
    if (index !== -1) SKILLS.splice(index, 1);
  }
  delete EFFECTS[cityReward.effect];
});

function makeEngine(seed: number, extraSkills: TriggerSkill[] = []): GameEngine {
  SKILLS.push(...extraSkills);
  return new GameEngine(board, catalog, createDice(seed), {
    seats: [
      { name: "甲", isBot: false, guohao: "魏" },
      { name: "乙", isBot: false, guohao: "蜀" },
    ],
    targetNetWorth: 30000,
    startingCash: 10000,
    startingTreasures: 0,
  });
}

function submit(engine: GameEngine, command: GameCommand): void {
  engine.submitCommand(command);
}

it("反识破从存档续结算时，三阶段城损技能结清才烧下一座城", () => {
  const authority = makeEngine(1, [cityBefore, cityDuring, cityAfter]);
  armPhase(authority, { phase: "Playing", turnPhase: "AwaitingJinnang", activeIndex: 0 });
  giveJinnang(authority, 0, ["火烧连营", "识破诡计"]);
  giveJinnang(authority, 1, ["识破诡计"]);
  grantProperty(authority, 1, "prop-jinyang", 3);
  setDefense(authority, 1, "prop-jinyang", 1);
  grantProperty(authority, 0, "prop-youzhou", 3);
  setDefense(authority, 0, "prop-youzhou", 1);
  for (const skill of [cityAfter, cityDuring, cityBefore]) authority.gainSkill(1, skill.id);

  const replica = seatReplicaForTest(authority, 1);
  const apply = (engine: GameEngine, command: GameCommand) => {
    submit(engine, command);
    applySeatEventsForTest(replica, engine, 1);
  };

  apply(authority, { type: "useJinnang", cardId: "火烧连营" });
  apply(authority, { type: "useJinnang", cardId: "火烧连营", targets: [1] });
  apply(authority, {
    type: "respondReaction",
    seat: 1,
    use: true,
    cardId: "识破诡计",
  });
  expect(replica.snapshot.turnPhase).toBe("AwaitingReaction");
  expect(replica.snapshot.players[1].properties[0]).toMatchObject({ level: 3, defense: 1 });

  const restored = makeEngine(0);
  restored.restoreFromSnapshot(JSON.parse(JSON.stringify(authority.snapshot())));
  apply(restored, { type: "respondReaction", seat: 0, use: true, cardId: "识破诡计" });

  const events = restored.snapshot().events;
  expect(
    events.flatMap((event) => {
      if (event.kind === "skillFired") return [event.skillId];
      if (event.kind === "propertyDamaged") return [event.propertyId];
      return [];
    }),
  ).toEqual(["prop-jinyang", cityBefore.id, cityDuring.id, cityAfter.id, "prop-youzhou"]);
  expect(replica.snapshot.players[0].cash).toBe(10005);
  expect(replica.snapshot.players[1].cash).toBe(10027);
  expect(replica.snapshot.players[1].properties[0]).toMatchObject({
    level: 2,
    defense: fullDefenseOf(2),
  });
  expect(replica.snapshot.players[0].properties[0]).toMatchObject({
    level: 2,
    defense: fullDefenseOf(2),
  });
  expect(restored.turnPhase).toBe("Roll");
  expect(replica.snapshot.turnPhase).toBe("Roll");
});

it("火烧连营逐笔结清一城的得银和失城时机，再扣下一座城的防御", () => {
  const engine = makeEngine(1, [cityReward, cityLost]);
  armPhase(engine, { phase: "Playing", turnPhase: "AwaitingJinnang", activeIndex: 0 });
  giveJinnang(engine, 0, ["火烧连营"]);
  grantProperty(engine, 1, "prop-jinyang", 1);
  setDefense(engine, 1, "prop-jinyang", 1);
  grantProperty(engine, 0, "prop-youzhou", 3);
  EFFECTS[cityReward.effect] = (game, ctx) => {
    if (ctx.amount !== 5) return false;
    game.grantSkillCash(ctx.owner, 7, ctx);
    return true;
  };
  engine.gainSkill(0, cityReward.id);
  engine.gainSkill(1, cityLost.id);

  submit(engine, { type: "useJinnang", cardId: "火烧连营" });
  submit(engine, { type: "useJinnang", cardId: "火烧连营", targets: [1] });

  expect(engine.findOwner("prop-jinyang")).toBe(engine.players[0]);
  expect(engine.activePlayer.cash).toBe(10282);
  expect(engine.players[1].cash).toBe(10017);
  expect(engine.activePlayer.properties[0]).toMatchObject({
    propertyId: "prop-youzhou",
    defense: 17,
    burning: { sourceSeat: 0, marks: 3, progress: 0 },
  });
  expect(
    engine.gameEvents.filter(({ kind }) =>
      ["propertyDamaged", "cashChanged", "skillFired"].includes(kind),
    ),
  ).toMatchObject([
    { kind: "propertyDamaged", propertyId: "prop-jinyang" },
    { kind: "cashChanged", seat: 0, delta: 5 },
    { kind: "cashChanged", seat: 0, delta: 7 },
    { kind: "skillFired", skillId: cityReward.id },
    { kind: "cashChanged", seat: 0, delta: 90 },
    { kind: "cashChanged", seat: 0, delta: 180 },
    { kind: "cashChanged", seat: 1, delta: 17 },
    { kind: "skillFired", skillId: cityLost.id },
    { kind: "propertyDamaged", propertyId: "prop-youzhou" },
  ]);
  expect(engine.turnPhase).toBe("Roll");
});
