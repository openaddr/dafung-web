import { expect, it } from "bun:test";
import { GameEngine } from "@dafung/core/engine/authority";
import { loadMap } from "@dafung/core/engine/board-loader";
import { createDice } from "@dafung/core/engine/dice";
import { SKILLS, type TriggerSkill } from "@dafung/core/engine/skills";
import {
  armBankrupt,
  armGameOver,
  giveJinnang,
  setJinnangPiles,
  armPhase,
} from "@dafung/core/engine/planter";
import guanzhong from "../packages/core/maps/guanzhong.json";
import { applySeatEventsForTest, seatReplicaForTest } from "./online/seat-replica-fixture";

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

it("六席和八席仅在指定的五轮等齐所有选择后同时习得，其他轮直接开始首个回合", () => {
  for (const seats of [6, 8]) {
    const game = makeGame(seats);
    expect(game.round).toBe(1);
    expect(game.players.every((player) => player.heldSkills.length === 0)).toBe(true);
    for (let round = 2; round <= 17; round++) {
      const rngState = game.snapshot().rngState;
      endLastTurn(game);
      expect(game.round).toBe(round);
      const snapshot = game.snapshot();
      const draftIndex = [2, 4, 7, 11, 16].indexOf(round);
      if (draftIndex === -1) {
        expect(snapshot.pendingRoundSkillDraft, `第 ${round} 轮`).toBeNull();
        expect(snapshot.rngState).toBe(rngState);
        expect(
          game.gameEvents.filter(({ kind }) => kind === "roundStarted" || kind === "turnStarted"),
        ).toMatchObject([
          { kind: "roundStarted", round },
          { kind: "turnStarted", round, seat: game.roundAnchor },
        ]);
        continue;
      }
      expect(game.turnPhase).toBe("AwaitingRoundSkillDraft");
      const offers = snapshot.pendingRoundSkillDraft!.offers;
      expect(offers).toHaveLength(seats);
      for (const { seat, candidates } of offers.reverse()) {
        expect(game.players.map((player) => player.heldSkills.length)).toEqual(
          Array(seats).fill(draftIndex),
        );
        expect(
          game.submitCommand({ type: "chooseRoundSkill", seat, skillId: candidates[0] }),
        ).toBeUndefined();
      }
      expect(game.players.map((player) => player.heldSkills.length)).toEqual(
        Array(seats).fill(draftIndex + 1),
      );
      expect(game.snapshot().pendingRoundSkillDraft).toBeNull();
    }
  }
});

/** 通过实际习得与替换用尽历史，仍只占一个持技位。 */
function leaveCandidates(game: GameEngine, seat: number, remaining: string[]) {
  const learned = [
    ...game.skillPoolIds.filter((id) => !remaining.includes(id) && id !== "jixing"),
    "jixing",
  ];
  game.gainSkill(seat, learned[0]);
  for (let i = 1; i < learned.length; i++) game.replaceSkill(seat, learned[i - 1], learned[i]);
}

it("随机应变后只剩自动选定或无候选，本席不再预告下次选择技能", () => {
  const game = makeGame(3);
  armPhase(game, { phase: "Playing", turnPhase: "AwaitingJinnang", activeIndex: 0 });
  leaveCandidates(game, 0, ["suifeng", "yingzi"]);
  leaveCandidates(game, 1, []);
  giveJinnang(game, 0, ["随机应变"]);
  const replica = seatReplicaForTest(game, 0);
  expect(replica.snapshot.nextSkillDraftRound).toBe(2);
  expect(seatReplicaForTest(game, 1).snapshot.nextSkillDraftRound).toBeNull();

  game.submitCommand({ type: "useJinnang", cardId: "随机应变", handIndex: 0 });
  applySeatEventsForTest(replica, game, 0);
  expect(replica.snapshot.nextSkillDraftRound).toBe(2);
  game.submitCommand({
    type: "resolveSkillSwap",
    action: "replace",
    oldSkillId: "jixing",
    newSkillId: "suifeng",
  });
  applySeatEventsForTest(replica, game, 0);
  expect(replica.snapshot.nextSkillDraftRound).toBeNull();
  expect(seatReplicaForTest(game, 2).snapshot.nextSkillDraftRound).toBe(2);
});

it("确认后等待其他玩家时，预告已计入本轮待习得的技能", () => {
  const game = makeGame(3);
  leaveCandidates(game, 0, ["suifeng", "yingzi"]);
  for (const id of ["jixing", "yuli", "zhijin", "delongwangshu"]) game.gainSkill(1, id);
  endLastTurn(game);
  for (const seat of [0, 1]) {
    const skillId = seatReplicaForTest(game, seat).snapshot.roundSkillDraft!.candidates[0].id;
    game.submitCommand({ type: "chooseRoundSkill", seat, skillId });
    expect(seatReplicaForTest(game, seat).snapshot.nextSkillDraftRound).toBeNull();
  }
  expect(seatReplicaForTest(game, 2).snapshot.nextSkillDraftRound).toBe(4);
});

it("破产只取消本席的技能预告，对局结束则胜者也没有下一次选择", () => {
  const game = makeGame(3);
  armPhase(game, { phase: "Playing", turnPhase: "AwaitingJinnang", activeIndex: 1 });
  armBankrupt(game, 0);
  expect(seatReplicaForTest(game, 0).snapshot.nextSkillDraftRound).toBeNull();
  expect(seatReplicaForTest(game, 1).snapshot.nextSkillDraftRound).toBe(2);
  armGameOver(game, 1, "TargetNetWorth");
  expect(seatReplicaForTest(game, 1).snapshot.nextSkillDraftRound).toBeNull();
});

it("额外回合仍属原轮，自动选定席等齐二选一后共同习得，空池与离场席略过", () => {
  const game = makeGame(6);
  const last = 5;
  armPhase(game, { phase: "Playing", turnPhase: "AwaitingJinnang", activeIndex: last });
  armBankrupt(game, 4);
  leaveCandidates(game, 0, ["suifeng", "yingzi"]);
  leaveCandidates(game, 1, ["suifeng"]);
  leaveCandidates(game, 2, []);
  for (const seat of [3, 5]) {
    for (const id of ["jixing", "yuli", "zhijin", "delongwangshu", "shengougolei"])
      game.gainSkill(seat, id);
  }
  setJinnangPiles(game, ["识破诡计", "临阵磨枪", "急行令"], []);
  giveJinnang(game, last, ["挟天子以令诸侯"]);
  game.submitCommand({ type: "useJinnang", cardId: "挟天子以令诸侯", handIndex: 0 });
  game.endTurn();
  expect(game.round).toBe(1);
  expect(game.activeIndex).toBe(last);
  expect(game.snapshot().pendingRoundSkillDraft).toBeNull();

  endLastTurn(game);
  const offers = game.snapshot().pendingRoundSkillDraft!.offers;
  expect(offers.map(({ seat }) => seat)).toEqual([0, 1]);
  expect(offers[0].candidates.sort()).toEqual(["suifeng", "yingzi"]);
  expect(offers[1]).toEqual({ seat: 1, candidates: ["suifeng"], confirmedSkillId: "suifeng" });
  const earlyCash = game.players[1].cash;
  expect(game.players[1].learnedSkillIds).not.toContain("suifeng");

  game.submitCommand({ type: "chooseRoundSkill", seat: 0, skillId: "suifeng" });
  const kinds = game.gameEvents.map((event) => event.kind);
  const firstGain = kinds.indexOf("skillGained");
  const roundStart = kinds.indexOf("roundStarted");
  const fired = kinds.indexOf("skillFired");
  const turnStart = kinds.indexOf("turnStarted");
  const draw = kinds.indexOf("jinnangDrawn");
  expect(firstGain).toBeGreaterThanOrEqual(0);
  expect(kinds.slice(firstGain, roundStart)).toEqual(["skillGained", "skillGained"]);
  expect(turnStart).toBeGreaterThan(roundStart);
  expect(fired).toBeGreaterThan(turnStart);
  expect(draw).toBeGreaterThan(fired);
  expect(game.players[1].cash).toBe(earlyCash + 2);
  expect(game.activeIndex).toBe(0);
});

it("轮首选技恢复后先结轮首技能，再开启第一个在场席的回合", () => {
  const id = "test-draft-round-start";
  const skill: TriggerSkill = {
    id,
    name: "轮首测试技",
    desc: "轮首得银 7 两",
    effect: "gainCash",
    params: { amount: 7 },
    when: "RoundStart",
    stage: "during",
    scope: "any",
  };
  SKILLS.push(skill);
  try {
    const game = makeGame(3);
    armBankrupt(game, game.roundAnchor);
    leaveCandidates(game, 1, [id]);
    leaveCandidates(game, 2, ["huogong", "yingzi"]);
    endLastTurn(game);
    expect(game.turnPhase).toBe("AwaitingRoundSkillDraft");
    const saved = game.snapshot();
    const restored = makeGame(3);
    restored.restoreFromSnapshot(JSON.parse(JSON.stringify(saved)));
    restored.submitCommand({ type: "chooseRoundSkill", seat: 2, skillId: "huogong" });
    expect(restored.gameEvents.filter((e) => e.kind === "turnStarted")).toMatchObject([
      { seat: 1, round: 2, turn: saved.turnNumber + 1 },
    ]);
    expect(restored.activeIndex).toBe(1);
    expect(
      restored.gameEvents.filter(({ kind }) => kind === "skillFired" || kind === "turnStarted"),
    ).toMatchObject([
      { kind: "skillFired", skillId: id, seat: 1, moment: "RoundStart" },
      { kind: "turnStarted", seat: 1 },
    ]);
    expect(restored.players[1].cash).toBe(saved.players[1].cash + 7);
    expect(restored.round).toBe(2);
  } finally {
    SKILLS.splice(SKILLS.indexOf(skill), 1);
  }
});
