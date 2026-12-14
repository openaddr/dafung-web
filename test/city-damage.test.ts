import { expect, it } from "bun:test";
import { GameEngine } from "@dafung/core/engine/authority";
import { loadMap } from "@dafung/core/engine/board-loader";
import { createDice } from "@dafung/core/engine/dice";
import { upgrade } from "@dafung/core/engine/economy";
import { findHolding } from "@dafung/core/engine/player";
import {
  armPhase,
  giveJinnang,
  grantProperty,
  placePlayer,
  setDefense,
} from "@dafung/core/engine/planter";
import guanzhongData from "../packages/core/maps/guanzhong.json";

import { unownedRoute } from "./city-route";

const MAP = loadMap(guanzhongData);

function makeEngine(): GameEngine {
  return new GameEngine(MAP.board, MAP.catalog, createDice(7), {
    seats: [
      { name: "A", isBot: false, guohao: "魏" },
      { name: "B", isBot: false, guohao: "蜀" },
      { name: "C", isBot: false, guohao: "吴" },
    ],
    targetNetWorth: 30000,
    startingCash: 10000,
    startingTreasures: 0,
  });
}

it("火攻即时发银，同一城主升降级后保留伤害，相同点数按达到顺序排列", () => {
  const e = makeEngine();
  const [{ propertyId: city, index }] = unownedRoute(e, 1);
  const owner = e.players[1];
  grantProperty(e, 1, city, 2);
  setDefense(e, 1, city, 10);

  armPhase(e, { phase: "Playing", activeIndex: 2, turnPhase: "AwaitingJinnang" });
  placePlayer(e, 2, index);
  e.gainSkill(2, "huogong");
  e.submitCommand({ type: "useSkill", skillId: "huogong" });
  e.submitCommand({ type: "useSkill", skillId: "huogong", targets: [index] });
  expect(findHolding(owner, city)).toMatchObject({
    level: 1,
    defense: 40,
    damageRanking: [{ seat: 2, damage: 10 }],
  });

  expect(upgrade(owner, MAP.catalog.get(city)!).status).toBe("Ok");
  armPhase(e, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
  placePlayer(e, 0, index);
  e.gainSkill(0, "huogong");
  e.submitCommand({ type: "useSkill", skillId: "huogong" });
  e.submitCommand({ type: "useSkill", skillId: "huogong", targets: [index] });
  expect(findHolding(owner, city)).toMatchObject({
    level: 2,
    defense: 20,
    damageRanking: [
      { seat: 2, damage: 10 },
      { seat: 0, damage: 10 },
    ],
  });
  expect(e.players.map((p) => p.cash)).toEqual([10050, 10000, 10050]);
});

it("火烧连营无人出牌应答时，己城仅扣防，敌城伤害发银", () => {
  const e = makeEngine();
  armPhase(e, { phase: "Playing", activeIndex: 0, turnPhase: "AwaitingJinnang" });
  const [source, own, enemy] = unownedRoute(e, 3);
  grantProperty(e, 1, source.propertyId, 1);
  grantProperty(e, 0, own.propertyId, 1);
  grantProperty(e, 2, enemy.propertyId, 1);
  giveJinnang(e, 0, ["火烧连营"]);
  giveJinnang(e, 1, ["识破诡计"]);

  e.submitCommand({ type: "useJinnang", cardId: "火烧连营" });
  e.submitCommand({ type: "useJinnang", cardId: "火烧连营", targets: [source.index] });
  e.submitCommand({
    type: "respondReaction",
    seat: 1,
    use: false,
  });

  expect(findHolding(e.players[1], source.propertyId)).toMatchObject({
    defense: 37,
    damageRanking: [{ seat: 0, damage: 3 }],
  });
  expect(findHolding(e.players[0], own.propertyId)).toMatchObject({
    defense: 37,
    damageRanking: [],
  });
  expect(findHolding(e.players[2], enemy.propertyId)).toMatchObject({
    defense: 37,
    damageRanking: [{ seat: 0, damage: 3 }],
  });
  expect(e.players.map((p) => p.cash)).toEqual([10030, 10000, 10000]);
});
