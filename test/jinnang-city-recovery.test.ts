import { expect, it } from "bun:test";
import { GameEngine } from "@dafung/core/engine/authority";
import { loadMap } from "@dafung/core/engine/board-loader";
import { createDice } from "@dafung/core/engine/dice";
import { armPhase, giveJinnang, grantProperty, setDefense } from "@dafung/core/engine/planter";
import guanzhongData from "../packages/core/maps/guanzhong.json";

it.each(["修缮", "增援"])("%s 跳过防御值已打空的都城，非法提交保牌", (cardId) => {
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
  const repairable = [1, 2]
    .map((offset) => board.at((tileIndex + offset) % board.count))
    .find((tile) => engine.findOwner(tile.propertyId) === null)!;
  grantProperty(engine, 0, repairable.propertyId, 1);
  setDefense(engine, 0, repairable.propertyId, 10);
  setDefense(engine, 0, propertyId, 0);
  armPhase(engine, { turnPhase: "AwaitingJinnang", activeIndex: 0 });
  giveJinnang(engine, 0, [cardId]);

  const command = { type: "useJinnang", cardId, handIndex: 0 } as const;
  expect(engine.submitCommand(command)).toBeUndefined();
  expect(engine.choicesFor()).toContainEqual(
    expect.objectContaining({ targetTileIndex: repairable.index, available: true }),
  );
  expect(engine.choicesFor()).not.toContainEqual(
    expect.objectContaining({ targetTileIndex: tileIndex }),
  );
  expect(engine.submitCommand({ ...command, targets: [tileIndex] })).toBeUndefined();
  expect(engine.choicesFor()).toContainEqual(
    expect.objectContaining({ targetTileIndex: repairable.index, available: true }),
  );
  expect(engine.snapshot().players[0]).toMatchObject({
    jinnangHand: [cardId],
    properties: expect.arrayContaining([expect.objectContaining({ propertyId, defense: 0 })]),
  });
});

it("超过两格的未满防城池可用增援，修缮不可用", () => {
  const { board, catalog } = loadMap(guanzhongData);
  const engine = new GameEngine(board, catalog, createDice(7), {
    seats: ["魏", "蜀"].map((guohao) => ({ name: guohao, guohao, isBot: false })),
    targetNetWorth: 30000,
    startingCash: 10000,
    startingTreasures: 0,
  });
  armPhase(engine, { phase: "Playing", turnPhase: "AwaitingJinnang", activeIndex: 0 });
  const { index, propertyId } = board.at(3);
  grantProperty(engine, 1, propertyId, 1);
  setDefense(engine, 1, propertyId, 10);
  giveJinnang(engine, 0, ["修缮", "增援"]);

  expect(engine.choicesFor().find(({ id }) => id === "修缮")?.available).toBe(false);
  engine.submitCommand({ type: "useJinnang", cardId: "增援" });
  engine.submitCommand({ type: "useJinnang", cardId: "增援", targets: [index] });
  expect(engine.players[1].properties).toMatchObject([{ propertyId, defense: 13 }]);
});
