import { expect, it } from "bun:test";
import { CashReveals } from "@app/fx/cash-lead";
import { PublicActions } from "@app/fx/public-actions";
import { armPhase, giveJinnang, setCash } from "@dafung/core/engine/planter";
import { makeFactionGame } from "../guanzhong-opening";
import { seatEventBatch } from "../wiring/seat-summary";

it("目标 15000，魏从 14990 先付 100 再收 20，蜀实付时两席追平，魏实收反超，全程未达标", () => {
  const game = makeFactionGame(["魏", "蜀"], { targetNetWorth: 15000 });
  armPhase(game, { phase: "Playing", turnNumber: 1, activeIndex: 0, turnPhase: "AwaitingJinnang" });
  giveJinnang(game, 0, ["横征暴敛"]);
  setCash(game, 0, 14990);
  setCash(game, 1, 14910);
  game.dice.setRngState(1);
  game.settleMarketSwing();
  const debit = seatEventBatch(game, 0).events;
  game.submitCommand({ type: "useJinnang", cardId: "横征暴敛" });
  const actions = new PublicActions();
  actions.accept(game, debit.concat(seatEventBatch(game, 0).events));
  const cash = new CashReveals();
  cash.queue([], actions.store.getState(), game.players, game.targetNetWorth);
  const revealed = cash.reveal(
    { progress: null, playback: { pending: [], frame: null }, changes: [], supplies: [] },
    new Map(),
  );
  expect(game.players[0].cash).toBe(14910);
  expect(revealed.get(0)!.flatMap((row) => row.parts)).toMatchObject([
    { amount: -100, signal: "lost", description: expect.stringContaining("蜀领跑，现金 14890 两") },
    { amount: 20, signal: "lead", description: expect.stringContaining("魏领跑，现金 14910 两") },
  ]);
  expect(revealed.get(1)![0].parts).toMatchObject([{ amount: -20, signal: "tie" }]);
});
