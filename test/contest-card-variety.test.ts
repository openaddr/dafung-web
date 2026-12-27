import { expect, it } from "bun:test";
import type { GameEngine } from "@dafung/core/engine/authority";
import {
  armDebt,
  armFirstTrend,
  armPhase,
  giveJinnang,
  placePlayer,
  setJinnangPiles,
} from "@dafung/core/engine/planter";
import { projectSeatSummary } from "@dafung/core/room/seat-projection";
import { finishSetupWithoutJinnang, makeThreeSeatGame } from "./guanzhong-opening";
import { answerRoundSkillDraft } from "./round-skill-answers";

function finishTurn(g: GameEngine) {
  armPhase(g, { turnPhase: "AwaitingDecision" });
  expect(g.submitCommand({ type: "endDecision" })).toBeUndefined();
}

function play(g: GameEngine, cardId: string, target?: number) {
  const command = { type: "useJinnang", cardId } as const;
  expect(g.submitCommand(command)).toBeUndefined();
  if (target !== undefined)
    expect(g.submitCommand({ ...command, targets: [target] })).toBeUndefined();
}

it("奇谋百出跨轮保留本场牌名，恢复后投石、冲车不重算，寻宝是第四种", () => {
  const g = makeThreeSeatGame();
  finishSetupWithoutJinnang(g);
  armPhase(g, { activeIndex: 2, round: 6, turnNumber: 18 });
  armFirstTrend(g, "奇谋百出");
  setJinnangPiles(g, Array(24).fill("投石"), []);
  finishTurn(g);
  expect(g.snapshot().trend).toMatchObject({ name: "奇谋百出", phase: "announced" });
  answerRoundSkillDraft(g);
  const enemy = g.players[1].capitalIndex;
  placePlayer(g, 0, enemy);
  play(g, "投石", enemy);
  expect(g.snapshot().trendContest).toBeNull();
  for (let i = 0; i < 3; i++) finishTurn(g);
  giveJinnang(g, 0, ["投石", "冲车", "布防"]);
  play(g, "投石", enemy);
  play(g, "冲车", enemy);
  play(g, "布防", g.players[0].capitalIndex);
  for (let i = 0; i < 3; i++) finishTurn(g);
  const saved = g.snapshot();
  expect(saved.round).toBe(9);
  expect(saved.trendContest).toMatchObject({ scores: [3, 0, 0] });
  const restored = makeThreeSeatGame();
  const stale = { ...saved.trendContest!, scoredCards: [] };
  expect(() => restored.restoreFromSnapshot({ ...saved, trendContest: stale })).toThrow(/计分牌名/);
  restored.restoreFromSnapshot(saved);
  giveJinnang(restored, 0, ["投石", "冲车", "寻宝"]);
  play(restored, "投石", enemy);
  play(restored, "冲车", enemy);
  play(restored, "寻宝");
  const scoredCards = ["投石", "冲车", "布防", "寻宝"].map((cardId) => ({ seat: 0, cardId }));
  for (const seat of [0, 1, 2]) {
    expect(projectSeatSummary(restored, seat).trendContest).toMatchObject({
      scores: [4, 0, 0],
      scoredCards: seat === 0 ? scoredCards : [],
    });
  }
});

it("过河拆桥被识破双方各得一分，制衡换来的第二张不重复计分，反识破归本人", () => {
  const g = makeThreeSeatGame();
  finishSetupWithoutJinnang(g);
  armPhase(g, { activeIndex: 2, round: 7, turnNumber: 21 });
  armFirstTrend(g, "奇谋百出");
  g.gainSkill(0, "zhiheng");
  giveJinnang(g, 0, ["冲车"]);
  giveJinnang(g, 1, ["识破诡计", "识破诡计", "冲车"]);
  setJinnangPiles(g, ["识破诡计", "过河拆桥", "冲车", "过河拆桥"], []);
  finishTurn(g);

  const counter = { type: "respondReaction", cardId: "识破诡计", handIndex: 0, use: true } as const;
  play(g, "过河拆桥", 1);
  expect(g.snapshot().trendContest?.scores).toEqual([1, 0, 0]);
  expect(g.submitCommand({ ...counter, seat: 1 })).toBeUndefined();
  expect(g.players[1].jinnangHand).toEqual(["识破诡计", "冲车"]);
  expect(g.snapshot().trendContest?.scores).toEqual([1, 1, 0]);

  const skill = { type: "useSkill", skillId: "zhiheng" } as const;
  const cards = [0, 1].map((handIndex) => ({ handIndex, cardId: "冲车" }));
  expect(g.submitCommand(skill)).toBeUndefined();
  expect(g.submitCommand({ ...skill, cards })).toBeUndefined();
  expect(g.players[0].jinnangHand).toEqual(["过河拆桥", "识破诡计"]);
  play(g, "过河拆桥", 1);
  expect(g.submitCommand({ ...counter, seat: 1 })).toBeUndefined();
  expect(g.snapshot().trendContest?.scores).toEqual([1, 1, 0]);
  expect(g.submitCommand({ ...counter, seat: 0 })).toBeUndefined();
  expect(g.players[1].jinnangHand).toEqual([]);
  expect(g.jinnangDiscard.at(-1)).toBe("冲车");
  expect(projectSeatSummary(g, 0).trendContest).toMatchObject({
    scores: [2, 1, 0],
    scoredCards: [
      { seat: 0, cardId: "过河拆桥" },
      { seat: 0, cardId: "识破诡计" },
    ],
  });
  expect(projectSeatSummary(g, 1).trendContest).toMatchObject({
    scoredCards: [{ seat: 1, cardId: "识破诡计" }],
  });
});

it("奇谋百出在额外回合沿用牌名，取消目标和破产弃牌都不计分", () => {
  const g = makeThreeSeatGame();
  finishSetupWithoutJinnang(g);
  armPhase(g, { activeIndex: 2, round: 7, turnNumber: 21 });
  armFirstTrend(g, "奇谋百出");
  setJinnangPiles(g, ["净化", "净化", "投石", "急行令", "挟天子以令诸侯", "急行令"], []);
  finishTurn(g);
  play(g, "急行令");
  play(g, "挟天子以令诸侯");
  finishTurn(g);
  expect([g.round, g.activeIndex]).toEqual([8, 0]);
  play(g, "急行令");
  expect(g.submitCommand({ type: "useJinnang", cardId: "投石" })).toBeUndefined();
  expect(g.submitCommand({ type: "useJinnang", cardId: "投石", cancel: true })).toBeUndefined();
  expect(g.snapshot().trendContest?.scores).toEqual([2, 0, 0]);
  armDebt(g, 20000, null);
  expect(g.submitCommand({ type: "declareBankruptcy" })).toBeUndefined();
  expect(g.players[0].isBankrupt).toBe(true);
  expect(g.snapshot().jinnangDiscard).toContain("投石");
  expect(g.snapshot().trendContest?.scores).toEqual([2, 0, 0]);
});
