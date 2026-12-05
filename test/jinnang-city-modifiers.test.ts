import { answerRoundSkillDraft } from "./round-skill-answers";
import { expect, it } from "bun:test";
import { GameEngine } from "@dafung/core/engine/authority";
import { loadMap } from "@dafung/core/engine/board-loader";
import { createDice } from "@dafung/core/engine/dice";
import { findHolding } from "@dafung/core/engine/player";
import {
  armLanding,
  armPhase,
  giveJinnang,
  grantProperty,
  placePlayer,
} from "@dafung/core/engine/planter";
import guanzhong from "../packages/core/maps/guanzhong.json";

const { board, catalog } = loadMap(guanzhong);
const CITY = "prop-jinyang";
const TILE = 1;

function makeEngine(): GameEngine {
  return new GameEngine(board, catalog, createDice(7), {
    seats: ["魏", "蜀", "吴"].map((guohao) => ({ name: guohao, guohao, isBot: false })),
    targetNetWorth: 30000,
    startingCash: 10000,
    startingTreasures: 0,
  });
}

function play(g: GameEngine, cardId: string, tileIndex?: number): void {
  g.submitCommand({ type: "useJinnang", cardId });
  if (tileIndex !== undefined)
    g.submitCommand({ type: "useJinnang", cardId, targets: [tileIndex] });
}

function finishTurn(g: GameEngine): void {
  armPhase(g, { turnPhase: "AwaitingDecision" });
  g.submitCommand({ type: "endDecision" });
  if (g.turnPhase === "AwaitingRoundSkillDraft") answerRoundSkillDraft(g);
}

it("恢复后用本回合攻坚令结算到期燃烧，布防叠加挡下扣防仍消耗标记", () => {
  const g = makeEngine();
  armPhase(g, { phase: "Playing", activeIndex: 0, turnPhase: "AwaitingJinnang" });
  grantProperty(g, 1, CITY, 1);
  giveJinnang(g, 0, ["火烧连营"]);
  play(g, "火烧连营", TILE);
  for (let i = 0; i < 3; i++) finishTurn(g);
  expect(g.activeIndex).toBe(0);

  armPhase(g, { turnPhase: "AwaitingJinnang" });
  giveJinnang(g, 0, ["攻坚令", "布防", "布防", "投石"]);
  play(g, "攻坚令");
  play(g, "布防", TILE);
  play(g, "布防", TILE);
  giveJinnang(g, 1, ["识破诡计"]);
  play(g, "投石", TILE);
  g.submitCommand({ type: "respondReaction", seat: 1, use: true });

  const restored = makeEngine();
  restored.restoreFromSnapshot(JSON.parse(JSON.stringify(g.snapshot())));
  const sourceCash = restored.players[0].cash;
  expect(restored.snapshot().cityDamageBonus).toBe(1);
  expect(findHolding(restored.players[1], CITY)).toMatchObject({
    defense: 37,
    fortification: 2,
    burning: { sourceSeat: 0, marks: 3, progress: 2 },
  });

  finishTurn(restored);

  expect(restored.snapshot().cityDamageBonus).toBe(0);
  const holding = findHolding(restored.players[1], CITY);
  expect(holding).toMatchObject({
    defense: 37,
    damageRanking: [{ seat: 0, damage: 3 }],
    burning: { sourceSeat: 0, marks: 2, progress: 0 },
  });
  expect(holding).not.toHaveProperty("fortification");
  expect(restored.players[0].cash).toBe(sourceCash);
  expect(restored.gameEvents.filter(({ kind }) => kind === "propertyDamaged")).toEqual([]);
});

it("攻坚令在本回合的每笔城池伤害中生效，额外回合开始时清除", () => {
  const g = makeEngine();
  armPhase(g, { phase: "Playing", activeIndex: 0, turnPhase: "AwaitingJinnang" });
  const secondCity = g.board.at(TILE + 1).propertyId;
  grantProperty(g, 1, CITY, 1);
  grantProperty(g, 2, secondCity, 1);
  giveJinnang(g, 0, ["攻坚令", "火烧连营", "投石", "挟天子以令诸侯"]);

  play(g, "攻坚令");
  play(g, "火烧连营", TILE);
  play(g, "投石", TILE);

  expect(findHolding(g.players[1], CITY)?.defense).toBe(32);
  expect(findHolding(g.players[2], secondCity)?.defense).toBe(36);
  play(g, "挟天子以令诸侯");
  finishTurn(g);
  expect(g.snapshot()).toMatchObject({ activeIndex: 0, cityDamageBonus: 0 });
});

it("额外回合清除未用的攻坚令，升级后的布防能抵挡无来源的外敌乘虚", () => {
  const g = makeEngine();
  armPhase(g, { phase: "Playing", activeIndex: 0, turnPhase: "AwaitingJinnang" });
  grantProperty(g, 0, CITY, 1);
  placePlayer(g, 0, TILE);
  giveJinnang(g, 0, ["攻坚令", "布防", "挟天子以令诸侯"]);
  play(g, "攻坚令");
  play(g, "布防", TILE);
  play(g, "挟天子以令诸侯");
  const turn = g.turnNumber;

  armPhase(g, { turnPhase: "AwaitingDecision" });
  armLanding(g, { kind: "OwnProperty", propertyId: CITY });
  g.submitCommand({ type: "upgradeProperty" });

  expect(g.snapshot()).toMatchObject({ turnNumber: turn + 1, activeIndex: 0, cityDamageBonus: 0 });
  expect(findHolding(g.players[0], CITY)).toMatchObject({
    level: 2,
    defense: 30,
    fortification: 1,
  });

  g.damageStamina(0, 100, null);

  expect(g.players[0].resting).toBe(true);
  const holding = findHolding(g.players[0], CITY);
  expect(holding).toMatchObject({ level: 2, defense: 1, damageRanking: [] });
  expect(holding).not.toHaveProperty("fortification");
});
