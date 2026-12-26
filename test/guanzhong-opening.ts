import { GameEngine, type SeatConfig } from "@dafung/core/engine/authority";
import { createDice } from "@dafung/core/engine/dice";
import { giveJinnang } from "@dafung/core/engine/planter";
import { autoSetup, MAP } from "../scripts/engine-helpers";

/** 关中图的双人测试局。每次重建引擎和骰源，保留各场景指定的座位与胜利线。 */
export function makeEngine(
  seed = 1,
  seats: SeatConfig[] = [
    { name: "A", isBot: false, guohao: "魏" },
    { name: "B", isBot: false, guohao: "蜀" },
  ],
  targetNetWorth = 30_000,
): GameEngine {
  return new GameEngine(MAP.board, MAP.catalog, createDice(seed), {
    seats,
    targetNetWorth,
    startingCash: 10_000,
    startingTreasures: 0,
  });
}

export function makePresentationEngine(seed = 1, seats?: SeatConfig[], targetNetWorth = 8_000) {
  return makeEngine(seed, seats, targetNetWorth);
}

export function makeBotGame(
  seed = 42,
  seats: SeatConfig[] = [
    { name: "A", isBot: false, guohao: "魏" },
    { name: "B", isBot: true },
  ],
) {
  return makeEngine(seed, seats);
}

/** 真人选首个候选，电脑走实际选都逻辑。保留开局发牌和对应的决策点。 */
export function finishSetup(game: GameEngine): void {
  game.beginCapitalSelection();
  autoSetup(game);
}

/** 只让过出牌阶段，保留轮首选技和掷骰给用例自行推进。 */
export function passJinnang(game: GameEngine): GameEngine {
  while (game.turnPhase === "AwaitingJinnang") game.resolveJinnang(null);
  return game;
}

export function finishSetupWithoutJinnang(game: GameEngine): void {
  finishSetup(game);
  game.players.forEach((_, seat) => giveJinnang(game, seat, []));
  passJinnang(game);
}

export function prepareEmptyHands(seed = 42, seats?: SeatConfig[]) {
  const game = makeEngine(seed, seats);
  finishSetupWithoutJinnang(game);
  return game;
}

export function prepareBotGame(seed?: number, seats?: SeatConfig[]) {
  const game = makeBotGame(seed, seats);
  finishSetup(game);
  return passJinnang(game);
}

export function makeThreeSeatGame(names: [string, string, string] = ["A", "B", "C"]) {
  return makeEngine(
    7,
    ["魏", "蜀", "吴"].map((guohao, seat) => ({ name: names[seat], guohao, isBot: false })),
  );
}
