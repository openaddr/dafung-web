import { GameEngine, type SeatConfig } from "@dafung/core/engine/authority";
import type { LoadedMap } from "@dafung/core/engine/board-loader";
import { createDice } from "@dafung/core/engine/dice";
import { giveJinnang } from "@dafung/core/engine/planter";
import { autoSetup, MAP } from "../scripts/engine-helpers";

interface OpeningOptions {
  map?: LoadedMap;
  targetNetWorth?: number;
}

/** 默认关中双人局，每次重建引擎和骰源。测试的经济参数独立于地图，可按场景指定。 */
export function makeEngine(
  seed = 1,
  seats: SeatConfig[] = [
    { name: "A", isBot: false, guohao: "魏" },
    { name: "B", isBot: false, guohao: "蜀" },
  ],
  { map = MAP, targetNetWorth = 30_000 }: OpeningOptions = {},
): GameEngine {
  return new GameEngine(map.board, map.catalog, createDice(seed), {
    seats,
    targetNetWorth,
    startingCash: 10_000,
    startingTreasures: 0,
  });
}

export function makePresentationEngine(seed = 1, seats?: SeatConfig[], targetNetWorth = 8_000) {
  return makeEngine(seed, seats, { targetNetWorth });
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
export function finishSetup(game: GameEngine): GameEngine {
  game.beginCapitalSelection();
  autoSetup(game);
  return game;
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

/** 让过首回合的出牌阶段，保留开局手牌。 */
export function prepareRoll(seed: number) {
  return passJinnang(finishSetup(makeEngine(seed)));
}

export function prepareBotGame(seed?: number, seats?: SeatConfig[]) {
  return passJinnang(finishSetup(makeBotGame(seed, seats)));
}

/** 座位按传入的国号排列，玩家名与国号相同。 */
export function makeFactionGame(guohaos: string[], options?: OpeningOptions) {
  return makeEngine(
    7,
    guohaos.map((guohao) => ({ name: guohao, guohao, isBot: false })),
    options,
  );
}

export function makeThreeSeatGame() {
  return makeEngine(7, [
    { name: "A", isBot: false, guohao: "魏" },
    { name: "B", isBot: false, guohao: "蜀" },
    { name: "C", isBot: false, guohao: "吴" },
  ]);
}
