import { expect, it } from "bun:test";
import { GameEngine } from "@dafung/core/engine/authority";
import { loadMap } from "@dafung/core/engine/board-loader";
import { createDice } from "@dafung/core/engine/dice";
import { armPhase, giveJinnang, setJinnangPiles } from "@dafung/core/engine/planter";
import zhongyuan from "../packages/core/maps/zhongyuan.json";
import { finishSetup, makeEngine } from "./guanzhong-opening";
import { seatReplicaForTest } from "./online/seat-replica-fixture";
import { answerRoundSkillDraft } from "./round-skill-answers";
import { trendDrawBoundaries } from "./trend-draw-boundaries";

const { board, catalog } = loadMap(zhongyuan);

function eightCapitals(nextFloat: () => number) {
  const game = new GameEngine(
    board,
    catalog,
    { ...createDice(24), nextFloat },
    {
      seats: ["魏", "蜀", "吴", "汉", "晋", "燕", "赵", "齐"].map((guohao) => ({
        name: guohao,
        guohao,
        isBot: false,
      })),
      targetNetWorth: 100000,
      startingCash: 10000,
      startingTreasures: 0,
    },
  );
  finishSetup(game);
  armPhase(game, { round: 6 });
  return game;
}

function endRound(game: GameEngine) {
  const count = game.players.length;
  armPhase(game, {
    turnPhase: "AwaitingDecision",
    activeIndex: (game.roundAnchor + count - 1) % count,
  });
  expect(game.submitCommand({ type: "endDecision" })).toBeUndefined();
}

it("猛攻第 9 轮结清，间隔三轮接文和乱武，预告时撤榜，第 13 轮才记首攻", () => {
  const game = finishSetup(makeEngine(159));
  game.dice.setRngState(4_215_873_658); // 独立于开局洗牌，实抽猛攻时刻、间隔三轮和文和乱武。
  armPhase(game, { round: 6 });
  giveJinnang(game, 0, []);
  giveJinnang(game, 1, []);
  setJinnangPiles(game, Array(32).fill("投石"), []);
  const view = () => seatReplicaForTest(game, 0).snapshot;
  function strike() {
    const before = game.players[0].jinnangHandCount;
    const card = { type: "useJinnang", cardId: "投石" } as const;
    expect(game.submitCommand(card)).toBeUndefined();
    expect(
      game.submitCommand({ ...card, targets: [game.players[1].capitalIndex] }),
    ).toBeUndefined();
    return game.players[0].jinnangHandCount - before;
  }
  endRound(game);
  answerRoundSkillDraft(game);
  endRound(game);
  expect(strike()).toBe(-1);
  endRound(game);
  endRound(game);
  expect(view()).toMatchObject({
    round: 9,
    trend: null,
    trendContest: { name: "猛攻时刻", phase: "finished", scores: [3, 0] },
  });
  expect(game.submitCommand({ type: "chooseContestPrize", index: 0 })).toBeUndefined();
  expect(view()).toMatchObject({ round: 10, trend: null, contestPrize: { kind: "cash", seat: 0 } });
  game.restoreFromSnapshot(JSON.parse(JSON.stringify(game.snapshot())));
  endRound(game);
  expect(view()).toMatchObject({ round: 11, trend: null });
  answerRoundSkillDraft(game);
  endRound(game);
  const next = { name: "文和乱武", startRound: 13, endRound: 14 } as const;
  expect(view()).toMatchObject({ round: 12, trendContest: null, contestPrize: null });
  expect(view().trend).toEqual({ ...next, phase: "announced" });
  expect(strike()).toBe(-1);
  endRound(game);
  expect(view().trend).toEqual({ ...next, phase: "active", pursuitTarget: null });
  expect(strike()).toBe(1);
  endRound(game);
  expect(view()).toMatchObject({
    round: 14,
    trend: { ...next, phase: "active", pursuitTarget: 0 },
  });
  endRound(game);
  expect(view()).toMatchObject({ round: 15, trend: null });
});

it("中原八席各据一座都城，首场十个等宽区间各抽一种，开疆拓土仍留在本批", () => {
  const candidates = [
    "猛攻时刻",
    "奇谋百出",
    "富甲天下",
    "东风已至",
    "休养生息",
    "兵荒马乱",
    "百业兴旺",
    "坚壁清野",
    "急行千里",
    "文和乱武",
  ] as const;
  for (const { name, draws } of trendDrawBoundaries(candidates)) {
    for (const draw of draws) {
      const game = eightCapitals(() => draw);
      endRound(game);
      const trend = game.snapshot().trend!;
      expect(trend).toMatchObject({ name, phase: "announced", startRound: 8 });
      expect(trend.remaining).toContain("开疆拓土");
    }
  }
});

// 每次取首项、间隔三轮。急行千里结束后，本批只剩文和乱武适用。
function afterMarch() {
  const game = eightCapitals(() => 0);
  for (let round = 6; round <= 57; round++) {
    endRound(game);
    if (game.turnPhase === "AwaitingRoundSkillDraft") answerRoundSkillDraft(game);
  }
  return game;
}

it("中原八都城跳过开疆拓土且不提前洗回，间隔中破产不改排期，下一抽恢复资格", () => {
  const game = afterMarch();
  const scheduled = game.snapshot().trend;
  expect(scheduled).toEqual({
    name: "文和乱武",
    phase: "scheduled",
    startRound: 61,
    endRound: 62,
    remaining: ["开疆拓土"],
  });
  const debtor = game.activePlayer;
  const capital = game.board.at(debtor.capitalIndex);
  expect(game.payOrLiquidate(debtor, null, debtor.cash + 1)).toBe("liquidating");
  expect(game.submitCommand({ type: "declareBankruptcy" })).toBeUndefined();
  expect(game.capitalOwnerOf(capital.index)).toBeNull();
  expect(game.findOwner(capital.propertyId)).toBeNull();
  expect(game.snapshot().trend).toEqual(scheduled);
  for (let round = 58; round <= 62; round++) endRound(game);
  expect(game.snapshot().trend).toEqual({
    name: "开疆拓土",
    phase: "scheduled",
    startRound: 66,
    endRound: 67,
    remaining: [],
  });
});

it("只余不适用的开疆拓土时立即洗回，十一个等宽区间各抽一种，仅这一次避开文和乱武", () => {
  const source = afterMarch();
  for (let round = 58; round < 62; round++) endRound(source);
  const saved = JSON.parse(JSON.stringify(source.snapshot()));
  expect(saved.trend).toMatchObject({ name: "文和乱武", endRound: 62, remaining: ["开疆拓土"] });

  let draw = 0;
  const game = eightCapitals(() => draw);
  const candidates = [
    "猛攻时刻",
    "奇谋百出",
    "富甲天下",
    "东风已至",
    "休养生息",
    "兵荒马乱",
    "百业兴旺",
    "五谷丰登",
    "锦囊妙计",
    "坚壁清野",
    "急行千里",
  ] as const;
  for (const { name, draws } of trendDrawBoundaries(candidates)) {
    for (const pick of draws) {
      draw = pick;
      game.restoreFromSnapshot(saved);
      endRound(game);
      const scheduled = game.snapshot().trend!;
      expect(scheduled.name).toBe(name);
      expect(scheduled.remaining).toHaveLength(12);
      expect(scheduled.remaining).toContain("开疆拓土");
      expect(scheduled.remaining).toContain("文和乱武");
    }
    if (name === "猛攻时刻") {
      game.restoreFromSnapshot(JSON.parse(JSON.stringify(game.snapshot())));
      draw = 1 - Number.EPSILON;
      for (let round = 63; round <= 67; round++) endRound(game);
      expect(game.snapshot().trend!.name).toBe("文和乱武");
    }
  }
});
