import { finishTurnAndDraft } from "./turn-end";
import { expect, it } from "bun:test";
import type { GameEngine } from "@dafung/core/engine/authority";
import { tileIndexOfProperty } from "@dafung/core/engine/board";
import { findHolding } from "@dafung/core/engine/player";
import {
  armFirstTrend,
  armLanding,
  armPhase,
  giveJinnang,
  grantProperty,
  placePlayer,
  setDefense,
  setJinnangPiles,
} from "@dafung/core/engine/planter";
import { MAP } from "../scripts/engine-helpers";
import { makeFactionGame } from "./guanzhong-opening";

const { board } = MAP;
const CITY = "prop-jinyang";
const TILE = tileIndexOfProperty(board, CITY);

const makeEngine = () => makeFactionGame(["魏", "蜀", "吴"]);

function play(g: GameEngine, cardId: string, tileIndex?: number): void {
  g.submitCommand({ type: "useJinnang", cardId });
  if (tileIndex !== undefined)
    g.submitCommand({ type: "useJinnang", cardId, targets: [tileIndex] });
}

it("兵荒马乱从预告到结束，临淄的冲车只在第 8、9 轮含额外回合能打到洛阳和凉州", () => {
  const g = makeEngine();
  armPhase(g, {
    phase: "Playing",
    turnPhase: "AwaitingJinnang",
    activeIndex: 0,
    round: 7,
    turnNumber: 19,
  });
  armFirstTrend(g, "兵荒马乱");
  setJinnangPiles(g, Array(24).fill("冲车"), []);
  placePlayer(g, 0, 4); // 临淄
  grantProperty(g, 0, g.board.at(5).propertyId, 1);
  for (const tile of [0, 7, 8, 9]) {
    const { propertyId } = g.board.at(tile);
    grantProperty(g, 1, propertyId, 1);
    setDefense(g, 1, propertyId, 20);
  }
  giveJinnang(g, 0, ["冲车"]);
  function targets(cardId = "冲车") {
    play(g, cardId);
    const cities = g
      .choicesFor()
      .filter((o) => o.targetTileIndex !== undefined)
      .map((o) => o.label);
    g.submitCommand({ type: "useJinnang", cardId, cancel: true });
    return cities;
  }
  function nextRound() {
    for (const _ of g.players) finishTurnAndDraft(g);
  }
  expect(g.trend?.phase).toBe("announced");
  expect(targets()).toEqual(["许昌"]);
  nextRound();
  // 洛阳、凉州在两个方向的第 4 格，函谷关在第 5 格。
  const expanded = ["凉州", "许昌", "洛阳"];
  giveJinnang(g, 0, ["冲车", "修缮"]);
  expect(targets("修缮")).toEqual(["许昌"]);
  expect(targets()).toEqual(expanded);
  nextRound();
  expect(targets()).toEqual(expanded);
  giveJinnang(g, 0, ["挟天子以令诸侯"]);
  play(g, "挟天子以令诸侯");
  finishTurnAndDraft(g);
  expect([g.round, g.activeIndex]).toEqual([9, 0]);
  expect(targets()).toEqual(expanded);
  nextRound();
  expect(g.round).toBe(10);
  expect(targets()).toEqual(["许昌"]);
});

it("恢复后用本回合临阵磨枪结算到期燃烧，布防叠加挡下扣防仍消耗标记", () => {
  const g = makeEngine();
  armPhase(g, { phase: "Playing", activeIndex: 0, turnPhase: "AwaitingJinnang" });
  grantProperty(g, 1, CITY, 1);
  placePlayer(g, 0, TILE);
  giveJinnang(g, 0, ["火烧连营"]);
  play(g, "火烧连营", TILE);
  finishTurnAndDraft(g);
  armPhase(g, { turnPhase: "AwaitingJinnang" });
  giveJinnang(g, 1, ["布防", "布防", "识破诡计"]);
  play(g, "布防", TILE);
  play(g, "布防", TILE);
  finishTurnAndDraft(g);
  finishTurnAndDraft(g);
  expect(g.activeIndex).toBe(0);

  armPhase(g, { turnPhase: "AwaitingJinnang" });
  giveJinnang(g, 0, ["临阵磨枪", "投石"]);
  play(g, "临阵磨枪");
  const cashBeforeCounter = g.players[0].cash;
  play(g, "投石", TILE);
  g.submitCommand({ type: "respondReaction", seat: 1, use: true });

  const restored = makeEngine();
  restored.restoreFromSnapshot(JSON.parse(JSON.stringify(g.snapshot())));
  expect(restored.snapshot().cityDamageBonus).toBe(1);
  expect(findHolding(restored.players[1], CITY)).toMatchObject({
    defense: 37,
    shield: [{ points: 12, expiresRound: 4 }],
    burning: { sourceSeat: 0, marks: 3, progress: 2 },
  });
  expect(restored.players[0].cash).toBe(cashBeforeCounter);

  finishTurnAndDraft(restored);

  expect(restored.snapshot().cityDamageBonus).toBe(0);
  const holding = findHolding(restored.players[1], CITY);
  expect(holding).toMatchObject({
    defense: 37,
    damageRanking: [{ seat: 0, damage: 5 }],
    burning: { sourceSeat: 0, marks: 2, progress: 0 },
  });
  expect(holding?.shield).toEqual([{ points: 10, expiresRound: 4 }]);
  expect(restored.players[0].cash).toBe(cashBeforeCounter);
  expect(
    restored.gameEvents.filter(
      ({ kind }) => kind === "propertyDamaged" || kind === "propertyShieldChanged",
    ),
  ).toMatchObject([
    {
      kind: "propertyDamaged",
      origin: "burning",
      shieldLoss: 2,
      defenseLoss: 0,
      shield: [{ points: 10, expiresRound: 4 }],
    },
  ]);
});

it("临阵磨枪在本回合的每笔城池伤害中生效，额外回合开始时清除", () => {
  const g = makeEngine();
  armPhase(g, { phase: "Playing", activeIndex: 0, turnPhase: "AwaitingJinnang" });
  placePlayer(g, 0, TILE);
  const secondCity = g.board.at(TILE + 1).propertyId;
  grantProperty(g, 1, CITY, 1);
  grantProperty(g, 2, secondCity, 1);
  giveJinnang(g, 0, ["临阵磨枪", "火烧连营", "投石", "挟天子以令诸侯"]);

  play(g, "临阵磨枪");
  play(g, "火烧连营", TILE);
  play(g, "投石", TILE);

  expect(findHolding(g.players[1], CITY)?.defense).toBe(32);
  expect(findHolding(g.players[2], secondCity)?.defense).toBe(36);
  play(g, "挟天子以令诸侯");
  finishTurnAndDraft(g);
  expect(g.snapshot()).toMatchObject({ activeIndex: 0, cityDamageBonus: 0 });
});

it("东风与临阵磨枪叠加后火攻先扣盾，投石和冲车只加临阵磨枪", () => {
  const g = makeEngine();
  armPhase(g, { phase: "Playing", round: 8, activeIndex: 1, turnPhase: "AwaitingJinnang" });
  armFirstTrend(g, "东风已至");
  grantProperty(g, 1, CITY, 1);
  giveJinnang(g, 1, ["布防"]);
  play(g, "布防", TILE);
  armPhase(g, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
  placePlayer(g, 0, TILE);
  g.gainSkill(0, "huogong");
  giveJinnang(g, 0, ["临阵磨枪", "投石", "冲车"]);
  play(g, "临阵磨枪");
  const fire = { type: "useSkill", skillId: "huogong" } as const;
  g.submitCommand(fire);
  g.submitCommand({ ...fire, targets: [TILE] });
  expect(g.gameEvents.filter((e) => e.kind === "propertyDamaged")).toMatchObject([
    { shieldLoss: 6, defenseLoss: 6 },
  ]);
  play(g, "投石", TILE);
  expect(findHolding(g.players[1], CITY)?.defense).toBe(30);
  play(g, "冲车", TILE);
  expect(findHolding(g.players[1], CITY)?.defense).toBe(20);
});

it("额外回合清除未用的临阵磨枪，升级后的布防照常抵挡冲车", () => {
  const g = makeEngine();
  armPhase(g, { phase: "Playing", activeIndex: 0, turnPhase: "AwaitingJinnang" });
  grantProperty(g, 0, CITY, 1);
  placePlayer(g, 0, TILE);
  giveJinnang(g, 0, ["临阵磨枪", "布防", "挟天子以令诸侯"]);
  play(g, "临阵磨枪");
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
    shield: [{ points: 6, expiresRound: 4 }],
  });

  armPhase(g, { activeIndex: 1, turnPhase: "AwaitingJinnang" });
  giveJinnang(g, 1, ["冲车"]);
  play(g, "冲车", TILE);

  const holding = findHolding(g.players[0], CITY);
  expect(holding).toMatchObject({ level: 2, defense: 27, damageRanking: [{ seat: 1, damage: 9 }] });
  expect(holding).not.toHaveProperty("shield");
});
