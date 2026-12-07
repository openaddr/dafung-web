import { expect, it } from "bun:test";
import { extractBatchEvents } from "@app/fx/event-extract";
import { GameEngine } from "@dafung/core/engine/authority";
import { loadMap } from "@dafung/core/engine/board-loader";
import { createDice } from "@dafung/core/engine/dice";
import { armBankrupt, armPhase, giveJinnang, pinDice, setCash } from "@dafung/core/engine/planter";
import rawMap from "../packages/core/maps/guanzhong.json";

const { board, catalog } = loadMap(rawMap);

function atTurnEnd(cash: number[]): GameEngine {
  const seats = ["魏", "蜀", "吴", "群"].slice(0, cash.length).map((guohao) => ({
    name: guohao,
    guohao,
    isBot: false,
  }));
  const engine = new GameEngine(board, catalog, createDice(42), {
    seats,
    targetNetWorth: 30000,
    startingCash: 10000,
    startingTreasures: 0,
  });
  armPhase(engine, { activeIndex: 0, phase: "Playing", turnPhase: "EndTurn" });
  cash.forEach((amount, seat) => setCash(engine, seat, amount));
  return engine;
}

it("最高现金并列者拼点，只有最高同点者重掷并公开全部签面", () => {
  const engine = atTurnEnd([31000, 32000, 32000, 32000]);
  engine.gainSkill(3, "yingzi");
  pinDice(engine, "duel", [6, 4, 6, 5, 7]);

  engine.endTurn();
  expect(engine.winner).toBe(engine.players[3]);
  expect(engine.winReason).toBe("TargetNetWorth");
  const signs = extractBatchEvents(engine, engine.snapshot().events).filter(
    (event) => event.kind === "duelSigns",
  );
  expect(
    signs.map(({ sides, winnerSeat }) => ({
      sides: sides.map(({ seat, roll }) => [seat, roll]),
      winnerSeat,
    })),
  ).toEqual([
    {
      sides: [
        [1, 6],
        [2, 4],
        [3, 6],
      ],
      winnerSeat: null,
    },
    {
      sides: [
        [1, 5],
        [3, 7],
      ],
      winnerSeat: 3,
    },
  ]);
});

it("决胜拼点等加点应答，平局只让调整后的最高点重掷", () => {
  const engine = atTurnEnd([32000, 32000, 32000]);
  giveJinnang(engine, 1, ["略胜一筹"]);
  pinDice(engine, "duel", [6, 5, 4, 1, 3]);

  engine.endTurn();
  expect(engine.turnPhase).toBe("AwaitingReaction");
  expect(engine.phase).toBe("Playing");
  expect(engine.winner).toBeNull();
  engine.submitCommand({
    type: "respondReaction",
    seat: 1,
    use: true,
    cardId: "略胜一筹",
    handIndex: 0,
  });

  const signs = extractBatchEvents(engine, engine.snapshot().events).filter(
    (event) => event.kind === "duelSigns",
  );
  expect(signs).toMatchObject([
    {
      sides: [
        { seat: 0, roll: 6 },
        { seat: 1, roll: 5, bonus: 1 },
        { seat: 2, roll: 4 },
      ],
      winnerSeat: null,
    },
    {
      sides: [
        { seat: 0, roll: 1 },
        { seat: 1, roll: 3 },
      ],
      winnerSeat: 1,
    },
  ]);
  expect(engine.phase).toBe("GameOver");
  expect(engine.winner).toBe(engine.players[1]);
});

it("现金达标看存活诸侯，只有一人存活时优先判群雄尽灭", () => {
  const engine = atTurnEnd([40000, 30000, 31000]);
  armBankrupt(engine, 0);
  engine.endTurn();
  expect(engine.winner).toBe(engine.players[2]);
  expect(engine.winReason).toBe("TargetNetWorth");

  const lastStanding = atTurnEnd([40000, 30000, 31000]);
  armBankrupt(lastStanding, 0);
  armBankrupt(lastStanding, 2);
  lastStanding.endTurn();
  expect(lastStanding.winner).toBe(lastStanding.players[1]);
  expect(lastStanding.winReason).toBe("LastStanding");
  expect(lastStanding.snapshot().events.some((event) => event.kind === "duelResolved")).toBe(false);
});
