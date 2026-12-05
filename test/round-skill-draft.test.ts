import { expect, it } from "bun:test";
import { GameEngine } from "@dafung/core/engine/authority";
import { loadMap } from "@dafung/core/engine/board-loader";
import { createDice } from "@dafung/core/engine/dice";
import { defineChoiceEffect, EFFECTS } from "@dafung/core/engine/effects";
import { SKILLS, type TriggerSkill } from "@dafung/core/engine/skills";
import {
  armBankrupt,
  giveJinnang,
  setJinnangPiles,
  setStamina,
  armPhase,
} from "@dafung/core/engine/planter";
import guanzhong from "../packages/core/maps/guanzhong.json";

const { board, catalog } = loadMap(guanzhong);

function makeGame(seats: number) {
  return new GameEngine(board, catalog, createDice(24), {
    seats: ["魏", "蜀", "吴", "汉", "晋", "燕", "赵", "齐"].slice(0, seats).map((guohao) => ({
      name: guohao,
      guohao,
      isBot: false,
    })),
    targetNetWorth: 100000,
    startingCash: 10000,
    startingTreasures: 0,
  });
}

function endLastTurn(game: GameEngine) {
  armPhase(game, {
    phase: "Playing",
    turnPhase: "AwaitingDecision",
    activeIndex: game.players.length - 1,
  });
  game.submitCommand({ type: "endDecision" });
}

it("六席和八席均在第 2 至 6 轮等齐所有选择后同时习得，第 7 轮满额直接开轮", () => {
  for (const seats of [6, 8]) {
    const game = makeGame(seats);
    expect(game.round).toBe(1);
    expect(game.players.every((player) => player.heldSkills.length === 0)).toBe(true);
    for (let round = 2; round <= 6; round++) {
      endLastTurn(game);
      expect(game.turnPhase).toBe("AwaitingRoundSkillDraft");
      expect(game.round).toBe(round);
      const offers = game.snapshot().pendingRoundSkillDraft!.offers;
      expect(offers).toHaveLength(seats);
      for (const { seat, candidates } of offers.reverse()) {
        expect(game.players.map((player) => player.heldSkills.length)).toEqual(
          Array(seats).fill(round - 2),
        );
        expect(
          game.submitCommand({ type: "chooseRoundSkill", seat, skillId: candidates[0] }),
        ).toBeUndefined();
      }
      expect(game.players.map((player) => player.heldSkills.length)).toEqual(
        Array(seats).fill(round - 1),
      );
      expect(game.snapshot().pendingRoundSkillDraft).toBeNull();
    }
    endLastTurn(game);
    expect(game.round).toBe(7);
    expect(game.snapshot().pendingRoundSkillDraft).toBeNull();
    expect(game.gameEvents.some((event) => event.kind === "turnStarted" && event.round === 7)).toBe(
      true,
    );
  }
});

/** 通过实际习得与替换用尽历史，仍只占一个持技位。 */
function leaveCandidates(game: GameEngine, seat: number, remaining: string[]) {
  const learned = [
    ...game.skillPoolIds.filter((id) => !remaining.includes(id) && id !== "zhenji"),
    "zhenji",
  ];
  game.gainSkill(seat, learned[0]);
  for (let i = 1; i < learned.length; i++) game.replaceSkill(seat, learned[i - 1], learned[i]);
}

it("额外回合仍属原轮，休整席和自动选定席等齐二选一后共同习得，空池与离场席略过", () => {
  const game = makeGame(6);
  const last = 5;
  armPhase(game, { phase: "Playing", turnPhase: "AwaitingJinnang", activeIndex: last });
  game.damageStamina(0, 100, null);
  setStamina(game, 1, 40);
  armBankrupt(game, 4);
  leaveCandidates(game, 0, ["qingnang", "yingzi"]);
  leaveCandidates(game, 1, ["qingnang"]);
  leaveCandidates(game, 2, []);
  for (const seat of [3, 5]) {
    for (const id of ["jixing", "yuli", "zhijin", "delongwangshu", "yusui"])
      game.gainSkill(seat, id);
  }
  setJinnangPiles(game, ["识破诡计", "军粮", "急行令"], []);
  giveJinnang(game, last, ["挟天子以令诸侯"]);
  game.submitCommand({ type: "useJinnang", cardId: "挟天子以令诸侯", handIndex: 0 });
  game.endTurn();
  expect(game.round).toBe(1);
  expect(game.activeIndex).toBe(last);
  expect(game.snapshot().pendingRoundSkillDraft).toBeNull();

  endLastTurn(game);
  const offers = game.snapshot().pendingRoundSkillDraft!.offers;
  expect(offers.map(({ seat }) => seat)).toEqual([0, 1]);
  expect(offers[0].candidates.sort()).toEqual(["qingnang", "yingzi"]);
  expect(offers[1]).toEqual({ seat: 1, candidates: ["qingnang"], confirmedSkillId: "qingnang" });
  expect(game.players[1].stamina).toBe(40);
  expect(game.players[1].learnedSkillIds).not.toContain("qingnang");

  game.submitCommand({ type: "chooseRoundSkill", seat: 0, skillId: "qingnang" });
  const kinds = game.gameEvents.map((event) => event.kind);
  const firstGain = kinds.indexOf("skillGained");
  const roundStart = kinds.indexOf("roundStarted");
  const fired = kinds.indexOf("skillFired");
  const skipped = kinds.indexOf("turnSkipped");
  const turnStart = kinds.indexOf("turnStarted");
  const draw = kinds.indexOf("jinnangDrawn");
  expect(firstGain).toBeGreaterThanOrEqual(0);
  expect(kinds.slice(firstGain, roundStart)).toEqual(["skillGained", "skillGained"]);
  expect(fired).toBeGreaterThan(roundStart);
  expect(skipped).toBeGreaterThan(fired);
  expect(turnStart).toBeGreaterThan(skipped);
  expect(draw).toBeGreaterThan(turnStart);
  expect(game.players[1].stamina).toBe(55);
  expect(game.activeIndex).toBe(1);
});

it("新一轮全员休整，收齐后逐席跳过并在下一轮重新选技", () => {
  const game = makeGame(2);
  armPhase(game, { phase: "Playing", turnPhase: "Roll", activeIndex: 1 });
  game.damageStamina(0, 100, null);
  game.damageStamina(1, 100, null);
  expect(game.round).toBe(2);
  const offers = game.snapshot().pendingRoundSkillDraft!.offers;
  expect(offers.map(({ seat }) => seat)).toEqual([0, 1]);
  for (const { seat, candidates } of offers)
    game.submitCommand({ type: "chooseRoundSkill", seat, skillId: candidates[0] });
  expect(
    game.gameEvents
      .filter((event) => event.kind === "turnSkipped")
      .map((event) => [event.round, event.seat]),
  ).toEqual([
    [2, 0],
    [2, 1],
  ]);
  expect(game.gameEvents.filter((event) => event.kind === "turnStarted")).toHaveLength(0);
  expect(game.round).toBe(3);
  expect(game.turnPhase).toBe("AwaitingRoundSkillDraft");
  expect(game.players.map((p) => p.heldSkills.length)).toEqual([1, 1]);
});

it("可选轮首效果在习得后暂停，恢复后只进入一次实际回合", () => {
  const id = "test-draft-round-start";
  const skill: TriggerSkill = {
    id,
    name: "轮首抉择",
    desc: "测试轮首抉择续行",
    effect: id,
    when: "RoundStart",
    stage: "during",
    scope: "any",
  };
  SKILLS.push(skill);
  EFFECTS[id] = defineChoiceEffect("RoundStart", (_game, ctx) => ({
    ownerSeat: ctx.owner,
    skillId: id,
    subjectSeat: ctx.subject,
  }));
  try {
    const game = makeGame(2);
    leaveCandidates(game, 0, [id]);
    leaveCandidates(game, 1, ["qingnang", "yingzi"]);
    endLastTurn(game);
    game.submitCommand({ type: "chooseRoundSkill", seat: 1, skillId: "qingnang" });
    expect(game.turnPhase).toBe("AwaitingSkillChoice");
    expect(game.gameEvents.filter((e) => e.kind === "turnStarted")).toHaveLength(0);
    const saved = game.snapshot();
    const restored = makeGame(2);
    restored.restoreFromSnapshot(JSON.parse(JSON.stringify(saved)));
    restored.submitCommand({ type: "respondSkillChoice", seat: 0, use: false });
    expect(restored.gameEvents.filter((e) => e.kind === "turnStarted")).toHaveLength(1);
    expect(
      restored.gameEvents.filter((e) => e.kind === "roundStarted" || e.kind === "skillGained"),
    ).toHaveLength(0);
    expect(restored.round).toBe(2);
  } finally {
    delete EFFECTS[id];
    SKILLS.splice(SKILLS.indexOf(skill), 1);
  }
});
