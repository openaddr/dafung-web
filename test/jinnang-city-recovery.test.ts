import { expect, it } from "bun:test";
import { GameEngine } from "@dafung/core/engine/authority";
import { loadMap } from "@dafung/core/engine/board-loader";
import { createDice } from "@dafung/core/engine/dice";
import { armPhase, giveJinnang, setDefense } from "@dafung/core/engine/planter";
import guanzhongData from "../packages/core/maps/guanzhong.json";

it("修缮可恢复防御值已打空的己方都城", () => {
  const { board, catalog } = loadMap(guanzhongData);
  const engine = new GameEngine(board, catalog, createDice(7), {
    seats: [
      { name: "A", isBot: false, guohao: "魏" },
      { name: "B", isBot: false, guohao: "蜀" },
    ],
    targetNetWorth: 30000,
    startingCash: 10000,
    startingTreasures: 0,
  });
  engine.beginCapitalSelection();
  while (engine.phase === "Setup") {
    expect(engine.pickCapital(engine.currentSetupPlayerIndex, engine.offeredCapitals[0]).ok).toBe(
      true,
    );
  }
  const tileIndex = engine.players[0].capitalIndex;
  const { propertyId } = board.at(tileIndex);
  setDefense(engine, 0, propertyId, 0);
  armPhase(engine, { turnPhase: "AwaitingJinnang", activeIndex: 0 });
  giveJinnang(engine, 0, ["修缮"]);

  const command = { type: "useJinnang", cardId: "修缮", handIndex: 0 } as const;
  expect(engine.submitCommand(command)).toBeUndefined();
  expect(engine.choicesFor()).toContainEqual(
    expect.objectContaining({ targetTileIndex: tileIndex, available: true }),
  );
  expect(engine.submitCommand({ ...command, targets: [tileIndex] })).toBeUndefined();
  expect(engine.snapshot().players[0].properties).toContainEqual(
    expect.objectContaining({ propertyId, defense: 2 }),
  );
});
