import { expect, it } from "bun:test";
import { GameEngine } from "@dafung/core/engine/authority";
import { loadMap } from "@dafung/core/engine/board-loader";
import { createDice } from "@dafung/core/engine/dice";
import { SKILLS, type TriggerSkill } from "@dafung/core/engine/skills";
import {
  armBankrupt,
  armGameOver,
  giveJinnang,
  grantProperty,
  setJinnangPiles,
  armPhase,
  armFirstTrend,
  armNextTrend,
} from "@dafung/core/engine/planter";
import guanzhong from "../packages/core/maps/guanzhong.json";
import { applySeatEventsForTest, seatReplicaForTest } from "./online/seat-replica-fixture";
import { answerRoundSkillDraft } from "./round-skill-answers";
import { trendDrawBoundaries } from "./trend-draw-boundaries";

const { board, catalog } = loadMap(guanzhong);

function makeGame(seats: number, dice = createDice(24)) {
  return new GameEngine(board, catalog, dice, {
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
  expect(game.submitCommand({ type: "endDecision" })).toBeUndefined();
}

it("首场十一个等宽区间各预告一种活动，第 7 轮选择技能前仅公布本场", () => {
  const candidates = [
    "猛攻时刻",
    "奇谋百出",
    "富甲天下",
    "东风已至",
    "休养生息",
    "兵荒马乱",
    "百业兴旺",
    "开疆拓土",
    "坚壁清野",
    "急行千里",
    "文和乱武",
  ] as const;
  for (const { name, draws } of trendDrawBoundaries(candidates)) {
    for (const draw of draws) {
      const game = makeGame(3, { ...createDice(24), nextFloat: () => draw });
      armPhase(game, { round: 6, phase: "Playing" });
      grantProperty(game, 1, game.board.at(5).propertyId, 1);
      const replica = seatReplicaForTest(game, 0);
      expect(replica.snapshot.trend).toBeNull();
      endLastTurn(game);
      expect(
        game.gameEvents.filter(
          (e) => e.kind === "trendChanged" || e.kind === "roundSkillDraftOpened",
        ),
      ).toMatchObject([
        { kind: "trendChanged", round: 7 },
        { kind: "roundSkillDraftOpened", round: 7 },
      ]);
      applySeatEventsForTest(replica, game, 0);
      const endRound = name === "休养生息" ? 8 : 9;
      const preview = { name, phase: "announced", startRound: 8, endRound } as const;
      expect(replica.snapshot.trend).toEqual(preview);
      expect(seatReplicaForTest(game, 1).snapshot.trend).toEqual(preview);
    }
  }
});

it("牌库只剩急行令、全场满防，轮首仍按八个等宽区间公布全桌共用的妙计", () => {
  for (const [draw, cardId] of [
    [0, "投石"],
    [0.125, "冲车"],
    [0.25, "布防"],
    [0.375, "增援"],
    [0.5, "急行令"],
    [0.625, "寻宝"],
    [0.75, "火烧连营"],
    [0.875, "挟天子以令诸侯"],
  ] as const) {
    // 第二场固定抽到锦囊妙计。揭晓时只给一次指定值，重抽会改成挟天子以令诸侯。
    const draws: number[] = [];
    const game = makeGame(2, {
      ...createDice(24),
      nextFloat: () => (draws.length === 0 ? 1 - Number.EPSILON : draws.shift()!),
    });
    armPhase(game, { round: 9 });
    armFirstTrend(game, "东风已至");
    setJinnangPiles(game, Array(8).fill("急行令"), []);
    endLastTurn(game);
    armNextTrend(game, "锦囊妙计", 15);
    armPhase(game, { round: 14 });
    grantProperty(game, 1, game.board.at(5).propertyId, 1);
    draws.push(draw);
    const replica = seatReplicaForTest(game, 0);
    expect(replica.snapshot.trend).toBeNull();
    endLastTurn(game);
    applySeatEventsForTest(replica, game, 0);
    const revealed = { cardId, usedSeats: [] };
    expect(replica.snapshot.trend?.stratagem).toEqual(revealed);
    expect(seatReplicaForTest(game, 1).snapshot.trend?.stratagem).toEqual(revealed);
    if (cardId === "增援")
      expect(game.choicesFor()).toContainEqual(
        expect.objectContaining({ asCardId: "增援", available: false }),
      );
    endLastTurn(game);
    expect(seatReplicaForTest(game, 0).snapshot.trend).toBeNull();
  }
});

it("十三种大势抽尽才洗回，刚结束的猛攻只避开洗回后第一场", () => {
  // 先取各次候选的末项，再取中点，洗回时连续取首项。
  let draw = 1 - Number.EPSILON;
  const game = makeGame(3, { ...createDice(24), nextFloat: () => draw });
  armPhase(game, { round: 9, phase: "Playing" });
  armFirstTrend(game, "东风已至");
  const previews: number[] = [];
  const starts: [number, string][] = [];
  for (let round = 9; round < 97; round++) {
    if (round === 70) draw = 0.5;
    if (round === 88) draw = 0;
    endLastTurn(game);
    for (const event of game.gameEvents) {
      if (event.kind !== "trendChanged" || event.trend === null) continue;
      if (event.trend.phase === "announced") previews.push(event.round);
      else starts.push([event.round, event.trend.name]);
    }
    if (game.turnPhase === "AwaitingRoundSkillDraft") answerRoundSkillDraft(game);
  }
  expect(starts).toEqual([
    [15, "文和乱武"],
    [22, "急行千里"],
    [29, "坚壁清野"],
    [36, "锦囊妙计"],
    [42, "五谷丰登"],
    [49, "开疆拓土"],
    [56, "百业兴旺"],
    [63, "兵荒马乱"],
    [70, "休养生息"],
    [75, "奇谋百出"],
    [81, "富甲天下"],
    [87, "猛攻时刻"],
    [92, "奇谋百出"],
    [97, "猛攻时刻"],
  ]);
  expect(previews).toEqual([14, 21, 28, 48, 55, 62, 69, 74, 80, 86, 91, 96]);
});

it("五谷丰登时兵粮只跳过一次摸牌，同轮额外回合仍摸三张，恢复后按原轮次结束并轮换", () => {
  // 双席按种子抽到第 15、16 轮丰登，第二轮恰逢选择技能。空四轮后第 21 轮揭晓妙计。
  const game = makeGame(2, createDice(1732));
  armPhase(game, { round: 9, phase: "Playing" });
  armFirstTrend(game, "东风已至");
  setJinnangPiles(game, Array(40).fill("急行令"), []);
  for (let round = 10; round <= 15; round++) {
    endLastTurn(game);
    if (round === 14) expect(seatReplicaForTest(game, 0).snapshot.trend).toBeNull();
    if (game.turnPhase === "AwaitingRoundSkillDraft") answerRoundSkillDraft(game);
  }
  expect(seatReplicaForTest(game, 0).snapshot.trend).toEqual({
    name: "五谷丰登",
    phase: "active",
    startRound: 15,
    endRound: 16,
  });
  expect(game.activePlayer.jinnangHandCount).toBe(13);
  giveJinnang(game, 0, ["兵粮寸断"]);
  giveJinnang(game, 1, ["挟天子以令诸侯"]);
  expect(game.drawJinnang(0)).toBe(1);
  game.submitCommand({ type: "useJinnang", cardId: "兵粮寸断" });
  game.submitCommand({ type: "useJinnang", cardId: "兵粮寸断", targets: [1] });
  armPhase(game, { turnPhase: "AwaitingDecision" });
  game.submitCommand({ type: "endDecision" });
  expect(game.activePlayer.jinnangHand).toEqual(["挟天子以令诸侯"]);
  game.submitCommand({ type: "useJinnang", cardId: "挟天子以令诸侯" });
  endLastTurn(game);
  expect(game.activeIndex).toBe(1);
  expect(game.round).toBe(15);
  expect(game.activePlayer.jinnangHandCount).toBe(3);

  const restored = makeGame(2);
  restored.restoreFromSnapshot(JSON.parse(JSON.stringify(game.snapshot())));
  for (const match of [game, restored]) {
    endLastTurn(match);
    answerRoundSkillDraft(match);
    expect(match.activePlayer.jinnangHandCount).toBe(4);
    endLastTurn(match);
    expect(match.activePlayer.jinnangHandCount).toBe(6);
    expect(seatReplicaForTest(match, 0).snapshot.trend).toBeNull();
    for (let round = 18; round <= 20; round++) {
      endLastTurn(match);
      expect(seatReplicaForTest(match, 0).snapshot.trend).toBeNull();
    }
    endLastTurn(match);
    const current = seatReplicaForTest(match, 0).snapshot.trend;
    expect(current).toEqual({
      name: "锦囊妙计",
      phase: "active",
      startRound: 21,
      endRound: 21,
      stratagem: { cardId: "挟天子以令诸侯", usedSeats: [] },
    });
    expect(seatReplicaForTest(match, 1).snapshot.trend).toEqual(current);
    const rejoined = makeGame(2);
    rejoined.restoreFromSnapshot(JSON.parse(JSON.stringify(match.snapshot())));
    expect(seatReplicaForTest(rejoined, 0).snapshot.trend).toEqual(current);
  }
});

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
      expect(snapshot.trend === null).toBe(round < 7);
      const draftIndex = [2, 4, 7, 11, 16].indexOf(round);
      if (draftIndex === -1) {
        expect(snapshot.pendingRoundSkillDraft, `第 ${round} 轮`).toBeNull();
        if (!game.gameEvents.some(({ kind }) => kind === "trendChanged"))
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
