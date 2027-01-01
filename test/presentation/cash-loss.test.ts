import { expect, it } from "bun:test";
import { createExtractCursors, extractBatchEvents } from "@app/fx/event-extract";
import { PublicActions } from "@app/fx/public-actions";
import { seatCashEntries } from "@app/fx/seat-cash-history";
import type { GameEngine } from "@dafung/core/engine/authority";
import {
  armFirstTrend,
  armPhase,
  giveJinnang,
  giveTreasure,
  pinDice,
  placePlayer,
  setCash,
  setDefense,
  setJinnangPiles,
} from "@dafung/core/engine/planter";
import { skillById } from "@dafung/core/engine/skills";
import { readSeatBoard } from "@dafung/core/protocol/seat-queries";
import { grantIncomeCity } from "../city-route";
import { finishSetupWithoutJinnang, makeEngine, makeThreeSeatGame } from "../guanzhong-opening";
import { seatReplicaForTest } from "../online/seat-replica-fixture";
import { seatEventBatch } from "../wiring/seat-summary";

function income(actions: PublicActions, game: GameEngine, seat: number) {
  const { players, log } = seatReplicaForTest(game, seat).snapshot;
  const board = readSeatBoard(players, game);
  return actions.store
    .getState()
    .flatMap((group) =>
      group.actions.flatMap((action) => seatCashEntries(seat, board, group, action, log)),
    )
    .filter(({ reason }) => reason === skillById("yuli").name);
}

function compareIncome(game: GameEngine, actions: PublicActions, seat: number, expected: object) {
  const events = seatEventBatch(game, seat).events;
  const cursors = createExtractCursors();
  const cues = extractBatchEvents(game, events, undefined, seat, cursors);
  const gains = cues.flatMap((cue) => {
    if (cue.kind !== "cashDelta" || !cue.sound || cue.sound === "pay") return [];
    const { skill } = cue.sound;
    return skill?.skillId === "yuli" ? [skill] : [];
  });
  const { cueStarts: starts, trades, skillIncomes } = cursors;
  actions.accept(
    game,
    events,
    cues.filter((cue) => cue.kind === "strikeResult"),
    {
      cues,
      starts,
      trades,
      skillIncomes,
      changes: [],
    },
  );
  expect(income(actions, game, seat)).toMatchObject([expected]);
  actions.calibrate(seatReplicaForTest(game, seat).snapshot, game.board);
  expect(income(actions, game, seat)).toMatchObject([expected]);
  return gains;
}

it("第二张横征缺实扣时，渔翁得利不能借用前一张的实付", () => {
  const game = makeThreeSeatGame();
  armPhase(game, { phase: "Playing", activeIndex: 0, turnPhase: "AwaitingJinnang" });
  giveJinnang(game, 0, ["横征暴敛", "横征暴敛"]);
  const levy = { type: "useJinnang", cardId: "横征暴敛" } as const;
  expect(game.submitCommand(levy)).toBeUndefined();
  const first = seatEventBatch(game, 1).events;
  game.gainSkill(0, "yuli");
  expect(game.submitCommand(levy)).toBeUndefined();
  const second = seatEventBatch(game, 1).events;
  const broken = first.concat(
    second.filter((event) => event.kind !== "cashChanged" || event.seat !== 1),
  );
  expect(() => extractBatchEvents(game, broken)).toThrow(/渔翁得利缺少/);
  expect(() => new PublicActions().accept(game, broken)).toThrow(/渔翁得利缺少/);
});

it("先付横征再因对手向银行清偿触发渔翁得利，入账与归座均指向后到的清偿", () => {
  const game = makeEngine();
  armPhase(game, { phase: "Playing", activeIndex: 0, turnPhase: "AwaitingJinnang", turnNumber: 1 });
  game.gainSkill(1, "yuli");
  giveJinnang(game, 0, ["横征暴敛"]);
  const city = grantIncomeCity(game, 0, "县");
  setCash(game, 0, 20);
  expect(game.submitCommand({ type: "useJinnang", cardId: "横征暴敛" })).toBeUndefined();
  game.dice.setRngState(1);
  expect(game.settleMarketSwing()).toBe("liquidating");
  const actions = new PublicActions();
  actions.accept(game, seatEventBatch(game, 1).events);
  expect(income(actions, game, 1)).toEqual([]);
  expect(
    game.submitCommand({
      type: "confirmBankruptcySettle",
      assets: [{ kind: "property", id: city.propertyId }],
    }),
  ).toBeUndefined();
  const gains = compareIncome(game, actions, 1, {
    amount: 15,
    receipts: [{ kind: "bankruptcy", seat: 0, amountPaid: 100 }],
  });
  expect(gains).toMatchObject([{ seat: 1, cash: 15, source: { guohao: "魏", amount: 100 } }]);
});

it.each(["洗回", "无牌"])("公道买卖后百业兴旺补牌遇%s，渔翁得利仍指回本次成交", (mode) => {
  const game = makeThreeSeatGame();
  armPhase(game, { phase: "Playing", round: 8, activeIndex: 0, turnPhase: "Roll", turnNumber: 1 });
  armFirstTrend(game, "百业兴旺");
  setJinnangPiles(game, [], mode === "洗回" ? ["投石"] : []);
  game.gainSkill(2, "yuli");
  const city = grantIncomeCity(game, 1, "郡");
  giveTreasure(game, 1, [{ id: "hat", name: "草帽", level: 1 }]);
  placePlayer(game, 0, (city.index + game.board.count - 1) % game.board.count);
  pinDice(game, "march", [1]);
  expect(game.submitCommand({ type: "rollAndMove" })).toBeUndefined();
  const actions = new PublicActions();
  actions.accept(game, seatEventBatch(game, 2).events);
  expect(
    game.submitCommand({
      type: "resolveTreasureOwner",
      action: { type: "fair", treasureId: "hat" },
    }),
  ).toBeUndefined();
  const gains = compareIncome(game, actions, 2, {
    city: city.index,
    amount: 15,
    receipts: [{ kind: "trade", buyerSeat: 0, sellerSeat: 1, price: 100 }],
  });
  expect(gains).toMatchObject([{ seat: 2, cash: 15, source: { guohao: "魏", amount: 100 } }]);
});

it("投石攻陷都城只按城主实扣触发渔翁得利，查账仍能打开原城", () => {
  const game = makeThreeSeatGame();
  finishSetupWithoutJinnang(game);
  armPhase(game, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
  game.gainSkill(2, "yuli");
  const city = game.board.at(game.players[1].capitalIndex);
  setDefense(game, 1, city.propertyId, 1);
  setCash(game, 1, 11);
  giveJinnang(game, 0, ["投石"]);
  const card = { type: "useJinnang", cardId: "投石" } as const;
  expect(game.submitCommand(card)).toBeUndefined();
  expect(game.submitCommand({ ...card, targets: [city.index] })).toBeUndefined();
  const gains = compareIncome(game, new PublicActions(), 2, {
    city: city.index,
    amount: 15,
    receipts: [
      {
        kind: "city",
        cash: expect.arrayContaining([
          expect.objectContaining({ kind: "capitalLoss", seat: 1, amount: -5 }),
        ]),
      },
    ],
  });
  expect(gains).toMatchObject([
    { seat: 2, cash: 15, source: { guohao: "蜀", amount: 5, capital: city.name } },
  ]);
});
