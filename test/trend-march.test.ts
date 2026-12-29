import { expect, it } from "bun:test";
import {
  armFirstTrend,
  armPhase,
  pinDice,
  placePlayer,
  setJinnangPiles,
} from "@dafung/core/engine/planter";
import { prepareEmptyHands } from "./guanzhong-opening";

it("急行千里只在第八、九轮给全桌加步，英姿额外回合重新掷骰，保留疾行但不带入急行令", () => {
  const game = prepareEmptyHands();
  const first = game.roundAnchor;
  const last = 1 - first;
  armPhase(game, { activeIndex: last, round: 7, turnNumber: 14 });
  armFirstTrend(game, "急行千里");
  game.gainSkill(first, "jixing");
  game.gainSkill(first, "yingzi");
  setJinnangPiles(game, [...Array(12).fill("识破诡计"), "挟天子以令诸侯", "急行令"], []);
  pinDice(game, "march", [1, 1, 7, 1, 1, 1, 1]);
  // 每次都回到自己的都城，按正常座次和实际回合接续，不插入购地或交易。
  function march() {
    placePlayer(game, game.activeIndex, game.board.at(game.activePlayer.capitalIndex - 1).index);
    expect(game.submitCommand({ type: "rollAndMove" })).toBeUndefined();
    return game.gameEvents.find(({ kind }) => kind === "diceRolled");
  }

  expect(march()).toMatchObject({ round: 7, seat: last, totalSteps: 1 });
  for (const cardId of ["急行令", "挟天子以令诸侯"])
    expect(game.submitCommand({ type: "useJinnang", cardId })).toBeUndefined();
  expect(march()).toMatchObject({ round: 8, seat: first, die: 1, totalSteps: 4 });
  expect(march()).toMatchObject({ round: 8, seat: first, die: 7, totalSteps: 9 });
  expect(march()).toMatchObject({ round: 8, seat: last, totalSteps: 2 });
  expect(march()).toMatchObject({ round: 9, seat: first, totalSteps: 3 });
  expect(march()).toMatchObject({ round: 9, seat: last, totalSteps: 2 });
  expect(march()).toMatchObject({ round: 10, seat: first, totalSteps: 2 });
});
