import { expect, it } from "bun:test";
import { GameEngine } from "@dafung/core/engine/authority";
import { loadMap } from "@dafung/core/engine/board-loader";
import { createDice } from "@dafung/core/engine/dice";
import {
  armPhase,
  armStratagem,
  giveJinnang,
  pinDice,
  setJinnangPiles,
} from "@dafung/core/engine/planter";
import guanzhongData from "../packages/core/maps/guanzhong.json";
import { applySeatEventsForTest, seatReplicaForTest } from "./online/seat-replica-fixture";

const map = loadMap(guanzhongData);

function makeEngine(): GameEngine {
  return new GameEngine(map.board, map.catalog, createDice(7), {
    seats: [
      { name: "魏", guohao: "魏", isBot: false },
      { name: "蜀", guohao: "蜀", isBot: false },
    ],
    targetNetWorth: 30_000,
    startingCash: 10_000,
    startingTreasures: 0,
  });
}

function prepareHand(cards: string[]): GameEngine {
  const engine = makeEngine();
  engine.beginCapitalSelection();
  while (engine.phase === "Setup") {
    const seat = engine.currentSetupPlayerIndex;
    expect(engine.pickCapital(seat, engine.offeredCapitals[0]).ok).toBe(true);
  }
  giveJinnang(engine, engine.activeIndex, cards);
  armPhase(engine, { turnPhase: "AwaitingJinnang" });
  return engine;
}

function restoreGame(game: GameEngine): GameEngine {
  const restored = makeEngine();
  restored.restoreFromSnapshot(JSON.parse(JSON.stringify(game.snapshot())));
  return restored;
}

it("全场满防时恢复增援妙计，投石后可把兵粮寸断当作增援且不再计攻", () => {
  const game = prepareHand(["投石", "兵粮寸断"]);
  const seat = game.activeIndex;
  const enemy = 1 - seat;
  armPhase(game, { round: 13 });
  armStratagem(game, "增援");
  giveJinnang(game, enemy, []);
  const restored = restoreGame(game);
  const target = restored.players[enemy].capitalIndex;
  const play = { type: "useJinnang", cardId: "兵粮寸断", asCardId: "增援" } as const;
  expect(restored.choicesFor()).toContainEqual(
    expect.objectContaining({ asCardId: "增援", available: false }),
  );
  restored.submitCommand({ ...play, handIndex: 1 });
  expect(restored.pendingJinnang).toBeNull();
  expect(restored.trend?.stratagem?.usedSeats).toEqual([]);
  restored.resolveJinnang("投石");
  restored.resolveJinnang("投石", [target]);
  restored.submitCommand({ ...play, handIndex: 0 });
  expect(restored.choicesFor()).toContainEqual(
    expect.objectContaining({ targetTileIndex: target }),
  );
  restored.submitCommand({ ...play, handIndex: 0, targets: [target] });
  expect(restored.players[enemy].properties).toMatchObject([{ defense: 40 }]);
  expect(restored.attackJinnangPlayed).toBe(1);
  expect(restored.jinnangDiscard).toEqual(["投石", "兵粮寸断"]);
  expect(restored.trend?.stratagem?.usedSeats).toEqual([seat]);
});

it("同名牌正常打出至攻上限，余下妙计留到额外回合，使用后再获额外回合也不刷新", () => {
  const engine = prepareHand(["投石", "投石", "投石", "净化", "挟天子以令诸侯"]);
  const seat = engine.activeIndex;
  const target = engine.players[1 - seat].capitalIndex;
  armPhase(engine, { round: 13 });
  armStratagem(engine, "投石");
  giveJinnang(engine, 1 - seat, []);
  setJinnangPiles(engine, ["急行令", "净化", "识破诡计", "挟天子以令诸侯"], []);
  for (let i = 0; i < 3; i++) {
    engine.resolveJinnang("投石");
    engine.resolveJinnang("投石", [target]);
  }
  const play = { type: "useJinnang", cardId: "净化", asCardId: "投石", handIndex: 0 } as const;
  engine.submitCommand(play);
  expect(engine.pendingJinnang).toBeNull();
  expect(engine.activePlayer.jinnangHand).toEqual(["净化", "挟天子以令诸侯"]);
  expect(engine.trend?.stratagem?.usedSeats).toEqual([]);
  engine.resolveJinnang("挟天子以令诸侯");
  engine.endTurn();
  expect(engine.activeIndex).toBe(seat);
  engine.submitCommand(play);
  engine.submitCommand({ ...play, targets: [target] });
  expect(engine.trend?.stratagem?.usedSeats).toEqual([seat]);
  engine.resolveJinnang("挟天子以令诸侯");
  engine.endTurn();
  expect(engine.activeIndex).toBe(seat);
  engine.submitCommand({ ...play, cardId: "识破诡计" });
  expect(engine.pendingJinnang).toBeNull();
  expect(engine.activePlayer.jinnangHand).toEqual(["识破诡计", "净化", "急行令"]);
  engine.endTurn();
  expect(engine.choicesFor()).toContainEqual(
    expect.objectContaining({ asCardId: "投石", available: true }),
  );
  engine.endTurn();
  expect(seatReplicaForTest(engine, seat).snapshot.trend).toBeNull();
});

it("末席先用妙计挟天子以令诸侯，再正常打出同名牌，恢复后同轮连走三个实际回合", () => {
  const game = prepareHand([]);
  const seat = 1 - game.roundAnchor;
  const turn = game.turnNumber;
  armPhase(game, { round: 13, activeIndex: seat });
  armStratagem(game, "挟天子以令诸侯");
  giveJinnang(game, seat, ["挟天子以令诸侯", "净化"]);
  setJinnangPiles(game, Array(6).fill("急行令"), []);
  game.submitCommand({
    type: "useJinnang",
    cardId: "净化",
    handIndex: 1,
    asCardId: "挟天子以令诸侯",
  });
  expect(game.turnPhase).toBe("Roll");
  expect(game.activePlayer.jinnangHand).toEqual(["挟天子以令诸侯"]);
  const restored = restoreGame(game);
  function startExtraTurn(extra: number) {
    restored.endTurn();
    expect(restored).toMatchObject({
      activeIndex: seat,
      turnNumber: turn + extra,
      round: 13,
      turnPhase: "AwaitingJinnang",
    });
    expect(restored.trend?.stratagem?.usedSeats).toEqual([seat]);
    expect(restored.choicesFor().some((o) => o.asCardId !== undefined)).toBe(false);
  }
  startExtraTurn(1);
  restored.resolveJinnang("挟天子以令诸侯");
  expect(restored.turnPhase).toBe("Roll");
  startExtraTurn(2);
  expect(restored.jinnangDiscard).toEqual(["净化", "挟天子以令诸侯"]);
  restored.endTurn();
  expect(restored).toMatchObject({ round: 14, activeIndex: game.roundAnchor });
});

it("恢复妙计拒绝缺失牌名、重复计次或与本轮机会不符的目标段", () => {
  const engine = prepareHand(["急行令"]);
  const seat = engine.activeIndex;
  armPhase(engine, { round: 13 });
  armStratagem(engine, "投石");
  const current = engine.snapshot();
  expect(() =>
    makeEngine().restoreFromSnapshot({
      ...current,
      trend: { ...current.trend!, stratagem: undefined },
    }),
  ).toThrow("妙计");
  expect(() =>
    makeEngine().restoreFromSnapshot({
      ...current,
      trend: { ...current.trend!, stratagem: { cardId: "投石", usedSeats: [seat, seat] } },
    }),
  ).toThrow("妙计");
  engine.submitCommand({ type: "useJinnang", cardId: "急行令", handIndex: 0, asCardId: "投石" });
  const corrupt = JSON.parse(JSON.stringify(engine.snapshot()));
  corrupt.pendingJinnang.asCardId = null;
  corrupt.trend.stratagem.usedSeats = [seat];
  expect(() => makeEngine().restoreFromSnapshot(corrupt)).toThrow("妙计机会");
  expect(() =>
    makeEngine().restoreFromSnapshot({
      ...engine.snapshot(),
      trend: { ...current.trend!, stratagem: { cardId: "冲车", usedSeats: [] } },
    }),
  ).toThrow("妙计机会");
});

it.each([
  { original: "急行令", asCardId: undefined },
  { original: "半路杀出", asCardId: "急行令" },
] as const)("$original 作急行令，重连后与同名牌、疾行叠加", ({ original, asCardId }) => {
  const engine = prepareHand(["急行令", original]);
  const seat = engine.activeIndex;
  if (asCardId !== undefined) {
    armPhase(engine, { round: 13 });
    armStratagem(engine, asCardId);
  }
  engine.gainSkill(seat, "jixing");
  giveJinnang(engine, 1 - seat, []);
  engine.submitCommand({ type: "useJinnang", cardId: original, handIndex: 1, asCardId });
  engine.submitCommand({ type: "useJinnang", cardId: "急行令", handIndex: 0 });

  const restored = restoreGame(engine);
  const replica = seatReplicaForTest(restored, seat);
  expect(replica.snapshot.jinnangDiscard).toEqual([original, "急行令"]);
  if (asCardId !== undefined) expect(replica.snapshot.trend?.stratagem?.usedSeats).toEqual([seat]);
  expect(replica.snapshot.turnPhase).toBe("Roll");
  pinDice(restored, "march", [2]);
  restored.submitCommand({ type: "rollAndMove" });
  applySeatEventsForTest(replica, restored, seat);

  expect(replica.snapshot.lastRoll).toEqual({ die: 2 });
  expect(replica.snapshot.lastMove?.traversed).toHaveLength(5);
  expect(replica.snapshot.players[seat].position).toBe(restored.players[seat].position);
});

it("未行军的急行令随实际回合结清，额外回合按新骰点行军", () => {
  const engine = prepareHand(["急行令", "挟天子以令诸侯"]);
  const seat = engine.activeIndex;
  const turn = engine.turnNumber;
  setJinnangPiles(engine, ["识破诡计", "识破诡计"], []);
  engine.submitCommand({ type: "useJinnang", cardId: "急行令", handIndex: 0 });
  engine.submitCommand({ type: "useJinnang", cardId: "挟天子以令诸侯", handIndex: 0 });

  engine.endTurn();
  expect(engine).toMatchObject({ activeIndex: seat, turnNumber: turn + 1, turnPhase: "Roll" });
  pinDice(engine, "march", [1]);
  engine.submitCommand({ type: "rollAndMove" });
  expect(engine.presentation.lastMove?.traversed).toHaveLength(1);
});
