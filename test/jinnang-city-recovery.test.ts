import { expect, it } from "bun:test";
import type { GameEngine } from "@dafung/core/engine/authority";
import { applyCityDamage } from "@dafung/core/engine/defense";
import {
  armFirstTrend,
  armPhase,
  giveJinnang,
  grantProperty,
  setDefense,
  setJinnangPiles,
} from "@dafung/core/engine/planter";
import { finishSetup, makeEngine } from "./guanzhong-opening";
import { finishRound, finishTurn, finishTurnAndDraft } from "./turn-end";

function playCityCard(engine: GameEngine, cardId: string, index: number) {
  const card = { type: "useJinnang", cardId } as const;
  expect(engine.submitCommand(card)).toBeUndefined();
  expect(engine.submitCommand({ ...card, targets: [index] })).toBeUndefined();
}

it("全场满防时坚壁清野按期预告，额外回合受损后可修缮，第十轮恢复常规补防", () => {
  const g = makeEngine(7);
  armPhase(g, { phase: "Playing", activeIndex: 1, round: 6 });
  const { propertyId, index } = g.board.at(2);
  grantProperty(g, 1, propertyId, 1);
  armFirstTrend(g, "坚壁清野");
  giveJinnang(g, 0, ["修缮", "增援", "挟天子以令诸侯", "冲车", "冲车"]);
  setJinnangPiles(g, Array(12).fill("急行令"), []);
  const events = finishTurnAndDraft(g);
  expect(
    events.filter(({ kind }) => kind === "trendChanged" || kind === "roundSkillDraftOpened"),
  ).toMatchObject([
    {
      kind: "trendChanged",
      trend: { name: "坚壁清野", phase: "announced", startRound: 8, endRound: 9 },
    },
    { kind: "roundSkillDraftOpened" },
  ]);
  finishRound(g);
  finishRound(g);
  expect(g.choicesFor().filter(({ id }) => id === "修缮" || id === "增援")).toMatchObject([
    { available: false },
    { available: false },
  ]);
  // 同一局面一直无人出手时，活动照常到期。
  const untouched = makeEngine(7);
  untouched.restoreFromSnapshot(g.snapshot());
  finishRound(untouched);
  expect(untouched.gameEvents).toContainEqual(
    expect.objectContaining({ kind: "trendChanged", trend: null }),
  );

  expect(g.submitCommand({ type: "useJinnang", cardId: "挟天子以令诸侯" })).toBeUndefined();
  finishTurn(g);
  expect([g.round, g.activeIndex]).toEqual([9, 0]);
  playCityCard(g, "冲车", index);
  playCityCard(g, "冲车", index);
  playCityCard(g, "修缮", index);
  expect(g.players[1].properties).toMatchObject([{ propertyId, defense: 40 }]);

  finishRound(g);
  expect(g.round).toBe(10);
  setDefense(g, 1, propertyId, 10);
  giveJinnang(g, 0, ["修缮", "增援"]);
  playCityCard(g, "修缮", index);
  expect(g.players[1].properties).toMatchObject([{ propertyId, defense: 19 }]);
  playCityCard(g, "增援", index);
  expect(g.players[1].properties).toMatchObject([{ propertyId, defense: 22 }]);
});

it.each(["修缮", "增援"])(
  "坚壁清野的%s跳过零防都城，非法提交保牌，改选三级城只补 1 点且保留护盾和伤害榜",
  (cardId) => {
    const engine = finishSetup(makeEngine(7));
    const { board } = engine;
    const tileIndex = engine.players[0].capitalIndex;
    const { propertyId } = board.at(tileIndex);
    const repairable = [1, 2]
      .map((offset) => board.at((tileIndex + offset) % board.count))
      .find((tile) => engine.findOwner(tile.propertyId) === null)!;
    grantProperty(engine, 0, repairable.propertyId, 3);
    applyCityDamage(engine, engine.players[0], repairable.propertyId, 1, engine.players[1]);
    setDefense(engine, 0, propertyId, 0);
    armPhase(engine, { turnPhase: "AwaitingJinnang", activeIndex: 0, round: 8 });
    armFirstTrend(engine, "坚壁清野");
    giveJinnang(engine, 0, ["布防", cardId]);
    playCityCard(engine, "布防", repairable.index);

    const command = { type: "useJinnang", cardId, handIndex: 0 } as const;
    expect(engine.submitCommand(command)).toBeUndefined();
    expect(engine.choicesFor()).toContainEqual(
      expect.objectContaining({ targetTileIndex: repairable.index, available: true }),
    );
    expect(engine.choicesFor()).not.toContainEqual(
      expect.objectContaining({ targetTileIndex: tileIndex }),
    );
    expect(engine.submitCommand({ ...command, targets: [tileIndex] })).toBe("所选目标不可用");
    expect(engine.snapshot().players[0]).toMatchObject({
      jinnangHand: [cardId],
      properties: expect.arrayContaining([expect.objectContaining({ propertyId, defense: 0 })]),
    });
    expect(engine.submitCommand({ ...command, targets: [repairable.index] })).toBeUndefined();
    expect(engine.gameEvents.find(({ kind }) => kind === "propertyDefenseRestored")).toMatchObject({
      defense: 20,
      delta: 1,
      shieldPoints: 6,
    });
    expect(engine.players[0].properties).toContainEqual(
      expect.objectContaining({
        propertyId: repairable.propertyId,
        defense: 20,
        shield: [{ points: 6, expiresRound: 11 }],
        damageRanking: [{ seat: 1, damage: 1 }],
      }),
    );
  },
);

it("冲车和修缮可选驿道第三格，拒绝第四格且保牌，投石和增援仍可全图选城", () => {
  const engine = makeEngine(7);
  armPhase(engine, { phase: "Playing", turnPhase: "AwaitingJinnang", activeIndex: 0 });
  const near = engine.board.at(-3);
  const far = engine.board.at(4);
  for (const { propertyId } of [near, far]) {
    grantProperty(engine, 1, propertyId, 1);
    setDefense(engine, 1, propertyId, 20);
  }
  giveJinnang(engine, 0, ["冲车", "修缮", "投石", "增援"]);

  for (const cardId of ["冲车", "修缮"]) {
    const command = { type: "useJinnang", cardId } as const;
    expect(engine.submitCommand(command)).toBeUndefined();
    expect(engine.submitCommand({ ...command, targets: [far.index] })).toBe("所选目标不可用");
    expect(engine.activePlayer.jinnangHand).toContain(cardId);
    expect(engine.submitCommand({ ...command, targets: [near.index] })).toBeUndefined();
  }
  playCityCard(engine, "投石", far.index);
  playCityCard(engine, "增援", far.index);
  expect(engine.players[1].properties).toMatchObject([{ defense: 20 }, { defense: 20 }]);
});
