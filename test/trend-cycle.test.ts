import { expect, it } from "bun:test";
import { GameEngine } from "@dafung/core/engine/authority";
import { loadMap } from "@dafung/core/engine/board-loader";
import { createDice } from "@dafung/core/engine/dice";
import { armPhase } from "@dafung/core/engine/planter";
import zhongyuan from "../packages/core/maps/zhongyuan.json";
import { finishSetup } from "./guanzhong-opening";
import { answerRoundSkillDraft } from "./round-skill-answers";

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
  armPhase(game, {
    turnPhase: "AwaitingDecision",
    activeIndex: (game.roundAnchor + 7) % 8,
  });
  expect(game.submitCommand({ type: "endDecision" })).toBeUndefined();
}

it("中原八席各据一座都城，首场只从七种中抽，开疆拓土仍留在本批", () => {
  const game = eightCapitals(() => 1 - Number.EPSILON);
  endRound(game);
  expect(game.snapshot().trend).toMatchObject({ name: "百业兴旺", phase: "announced" });
  expect(game.snapshot().trend!.remaining).toContain("开疆拓土");
});

// 连续取首项到休养生息，再取末项。全图都是都城，五谷丰登之后仍可抽百业和兵荒。
function afterHarvest() {
  let draw = 0;
  const game = eightCapitals(() => draw);
  for (let round = 6; round <= 41; round++) {
    if (round === 28) draw = 1 - Number.EPSILON;
    endRound(game);
    if (game.turnPhase === "AwaitingRoundSkillDraft") answerRoundSkillDraft(game);
  }
  return game;
}

it("中原八都城跳过开疆拓土且不提前洗回，间隔中破产不改排期，下一抽恢复资格", () => {
  const game = afterHarvest();
  const scheduled = game.snapshot().trend;
  expect(scheduled).toEqual({
    name: "百业兴旺",
    phase: "scheduled",
    startRound: 47,
    endRound: 48,
    remaining: ["兵荒马乱", "开疆拓土"],
  });
  const debtor = game.activePlayer;
  const capital = game.board.at(debtor.capitalIndex);
  expect(game.payOrLiquidate(debtor, null, debtor.cash + 1)).toBe("liquidating");
  expect(game.submitCommand({ type: "declareBankruptcy" })).toBeUndefined();
  expect(game.capitalOwnerOf(capital.index)).toBeNull();
  expect(game.findOwner(capital.propertyId)).toBeNull();
  expect(game.snapshot().trend).toEqual(scheduled);
  for (let round = 42; round <= 48; round++) endRound(game);
  expect(game.snapshot().trend).toEqual({
    name: "开疆拓土",
    phase: "scheduled",
    startRound: 54,
    endRound: 55,
    remaining: ["兵荒马乱"],
  });
});

it("只余不适用的开疆拓土时立即洗回，八个等宽区间各抽一种，仅这一次避开兵荒马乱", () => {
  const source = afterHarvest();
  for (let round = 42; round < 55; round++) endRound(source);
  const saved = source.snapshot();
  expect(saved.trend).toMatchObject({ name: "兵荒马乱", endRound: 55, remaining: ["开疆拓土"] });

  let draw = 0;
  const game = eightCapitals(() => draw);
  const candidates = [
    "猛攻时刻",
    "奇谋百出",
    "富甲天下",
    "东风已至",
    "休养生息",
    "百业兴旺",
    "五谷丰登",
    "锦囊妙计",
  ] as const;
  for (const [index, name] of candidates.entries()) {
    game.restoreFromSnapshot(saved);
    draw = index / 8;
    endRound(game);
    const scheduled = game.snapshot().trend!;
    expect(scheduled.name).toBe(name);
    expect(scheduled.remaining).toHaveLength(9);
    expect(scheduled.remaining).toContain("开疆拓土");
    expect(scheduled.remaining).toContain("兵荒马乱");
    if (name === "猛攻时刻") {
      draw = 0.5;
      for (let round = 56; round <= 60; round++) endRound(game);
      expect(game.snapshot().trend!.name).toBe("兵荒马乱");
    }
  }
});
