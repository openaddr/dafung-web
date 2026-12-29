import { expect, it } from "bun:test";
import type { GameCommand, GameEngine } from "@dafung/core/engine/authority";
import {
  armFirstTrend,
  armPhase,
  giveJinnang,
  grantProperty,
  pinDice,
  setDefense,
  setJinnangPiles,
} from "@dafung/core/engine/planter";
import { makeThreeSeatGame } from "./guanzhong-opening";
import { applySeatEventsForTest, seatReplicaForTest } from "./online/seat-replica-fixture";
import { finishRound } from "./turn-end";

function play(g: GameEngine, cardId: string, tile: number) {
  const card = { type: "useJinnang", cardId } as const;
  expect(g.submitCommand(card)).toBeUndefined();
  expect(g.submitCommand({ ...card, targets: [tile] })).toBeUndefined();
}

it("魏首攻、蜀追击，三席逐批看见新目标和实得张数，只有本人看见新牌", () => {
  const g = makeThreeSeatGame();
  armPhase(g, { phase: "Playing", turnPhase: "AwaitingJinnang", round: 8, turnNumber: 22 });
  armFirstTrend(g, "文和乱武");
  grantProperty(g, 0, g.board.at(0).propertyId, 1);
  grantProperty(g, 1, g.board.at(2).propertyId, 1);
  giveJinnang(g, 0, ["投石"]);
  setJinnangPiles(g, ["净化", "增援", "寻宝", "投石", "急行令", "布防"], []);
  pinDice(g, "march", [1]);
  const replicas = g.players.map((_, seat) => seatReplicaForTest(g, seat));
  function submit(command: GameCommand) {
    expect(g.submitCommand(JSON.parse(JSON.stringify(command)))).toBeUndefined();
    for (const [seat, replica] of replicas.entries()) applySeatEventsForTest(replica, g, seat);
  }
  function strike(attacker: number, tile: number, hand: string[]) {
    const stone = { type: "useJinnang", cardId: "投石", handIndex: 0 } as const;
    submit(stone);
    submit({ ...stone, targets: [tile] });
    expect(g.players[attacker].jinnangHand).toEqual(hand);
    for (const [seat, { snapshot }] of replicas.entries()) {
      expect(snapshot.trend).toMatchObject({ pursuitTarget: attacker });
      expect(snapshot.turnPhase).toBe("AwaitingJinnang");
      expect(snapshot.players[attacker]).toMatchObject({
        jinnangHand: seat === attacker ? hand : [],
        jinnangHandCount: hand.length,
        cash: 10015,
      });
      expect(snapshot.players[1 - attacker].properties[0].defense).toBe(37);
    }
  }
  strike(0, 2, ["布防", "急行令"]);
  submit({ type: "useJinnang", cardId: null });
  submit({ type: "rollAndMove" });
  submit({ type: "endDecision" });
  strike(1, 0, ["寻宝", "增援", "净化"]);
});

it("吴火烧蜀城，波及两座魏城只扣盾，最后一城结清后才追击魏一次", () => {
  const g = makeThreeSeatGame();
  armPhase(g, { phase: "Playing", turnPhase: "AwaitingJinnang", round: 8 });
  armFirstTrend(g, "文和乱武");
  grantProperty(g, 1, g.board.at(0).propertyId, 1);
  for (const tile of [1, 2]) grantProperty(g, 0, g.board.at(tile).propertyId, 1);
  giveJinnang(g, 0, ["布防", "布防", "投石"]);
  giveJinnang(g, 2, ["火烧连营"]);
  setJinnangPiles(g, ["寻宝", "净化", "冲车", "投石"], []);
  play(g, "布防", 1);
  play(g, "布防", 2);
  play(g, "投石", 0);
  expect(g.trend!.pursuitTarget).toBe(0);
  armPhase(g, { activeIndex: 2, turnPhase: "AwaitingJinnang" });
  play(g, "火烧连营", 0);
  expect(
    g.gameEvents.filter((e) =>
      ["propertyDamaged", "trendChanged", "jinnangDrawn"].includes(e.kind),
    ),
  ).toMatchObject([
    { kind: "propertyDamaged", seat: 1, defenseLoss: 3 },
    { kind: "propertyDamaged", seat: 0, shieldLoss: 3, defenseLoss: 0 },
    { kind: "propertyDamaged", seat: 0, shieldLoss: 3, defenseLoss: 0 },
    { kind: "trendChanged", trend: { pursuitTarget: 2 } },
    { kind: "jinnangDrawn", seat: 2, origin: "trend-pursuit", count: 2 },
  ]);
  expect(g.activePlayer.jinnangHand).toEqual(["净化", "寻宝"]);
});

it("火攻首攻洗回一张立即可用，打偏只换目标，自动燃烧不抢回，再追击可再领", () => {
  const g = makeThreeSeatGame();
  armPhase(g, { phase: "Playing", turnPhase: "AwaitingJinnang", round: 8, turnNumber: 22 });
  armFirstTrend(g, "文和乱武");
  for (const seat of [1, 2]) grantProperty(g, seat, g.board.at(seat).propertyId, 1);
  g.gainSkill(0, "huogong");
  setJinnangPiles(g, [], ["投石"]);
  const fire = { type: "useSkill", skillId: "huogong" } as const;
  expect(g.submitCommand(fire)).toBeUndefined();
  expect(g.submitCommand({ ...fire, targets: [1] })).toBeUndefined();
  expect(g.players[1].properties[0].defense).toBe(30);
  expect(g.activePlayer.jinnangHand).toEqual(["投石"]);
  expect(g.trend!.pursuitTarget).toBe(0);
  play(g, "投石", 2);
  expect(g.activePlayer.jinnangHand).toBeEmpty();
  g.endTurn();
  play(g, "投石", 2);
  expect(g.trend!.pursuitTarget).toBe(1);
  expect(g.activePlayer.jinnangHand).toBeEmpty();
  for (let i = 0; i < 3; i++) g.endTurn();
  expect(g.players[1].properties[0].defense).toBe(29);
  expect(g.trend!.pursuitTarget).toBe(1);
  armPhase(g, { turnPhase: "AwaitingJinnang", activeIndex: 0 });
  giveJinnang(g, 0, ["投石"]);
  setJinnangPiles(g, ["布防", "增援"], []);
  play(g, "投石", 1);
  expect(g.activePlayer.jinnangHand).toEqual(["增援", "布防"]);
});

it("预告、空城计保住最后一点及只烧己城均不计，次轮攻陷仍可首攻，草船借箭收走末张后实发零张", () => {
  const g = makeThreeSeatGame();
  armPhase(g, { phase: "Playing", turnPhase: "AwaitingJinnang", activeIndex: 2, round: 7 });
  armFirstTrend(g, "文和乱武");
  const city = g.board.at(5).propertyId;
  grantProperty(g, 1, city, 1);
  grantProperty(g, 0, g.board.at(0).propertyId, 1);
  giveJinnang(g, 2, ["投石"]);
  play(g, "投石", 5);
  expect(g.trend).not.toHaveProperty("pursuitTarget");
  expect(g.activePlayer.jinnangHand).toBeEmpty();
  g.endTurn();
  giveJinnang(g, 0, ["投石", "火烧连营"]);
  setDefense(g, 1, city, 1);
  g.gainSkill(1, "kongchengji");
  play(g, "投石", 5);
  expect(g.players[1].properties[0].defense).toBe(1);
  play(g, "火烧连营", 0);
  expect(g.players[0].properties[0].defense).toBe(37);
  expect(g.trend!.pursuitTarget).toBeNull();
  finishRound(g);
  expect(g.round).toBe(9);
  expect(g.trend!.pursuitTarget).toBeNull();
  const lastCity = g.board.at(11).propertyId;
  grantProperty(g, 2, lastCity, 1);
  setDefense(g, 2, lastCity, 1);
  g.gainSkill(2, "caochuanjiejian");
  giveJinnang(g, 0, ["投石"]);
  setJinnangPiles(g, [], []);
  play(g, "投石", 11);
  expect(g.findOwner(lastCity)).toBe(g.players[0]);
  expect(g.players[2].jinnangHand).toEqual(["投石"]);
  expect(g.activePlayer.jinnangHand).toBeEmpty();
  expect(g.trend!.pursuitTarget).toBe(0);
  for (const seat of g.players.keys()) {
    const observer = seatReplicaForTest(g, seat).snapshot;
    expect(observer.log.filter(({ brief }) => brief.includes("因「文和乱武」"))).toMatchObject([
      { player: "魏", brief: expect.stringContaining("0 张锦囊") },
    ]);
  }
  const snapshot = g.snapshot();
  expect(() =>
    makeThreeSeatGame().restoreFromSnapshot({
      ...snapshot,
      trend: { ...snapshot.trend!, pursuitTarget: undefined },
    }),
  ).toThrow(/文和乱武/);
  finishRound(g);
  expect(g.round).toBe(10);
  expect(g.trend).not.toHaveProperty("pursuitTarget");
});
