import { expect, it } from "bun:test";
import { cityDamageReadouts } from "@app/fx/city-visibility";
import { finalStrikeFrame } from "@app/fx/city-strike";
import { extractBatchEvents } from "@app/fx/event-extract";
import type { GameCommand, GameEngine } from "@dafung/core/engine/authority";
import { estimateAttack } from "@dafung/core/engine/attack-estimate";
import { jinnangCardOf } from "@dafung/core/engine/jinnang";
import { armPhase, giveJinnang, grantProperty, placePlayer } from "@dafung/core/engine/planter";
import { makeFactionGame } from "../guanzhong-opening";
import { applySeatEventsForTest, seatReplicaForTest } from "../online/seat-replica-fixture";
import { finishTurn } from "../turn-end";

function submit(game: GameEngine, command: GameCommand) {
  expect(game.submitCommand(command)).toBeUndefined();
  return [...game.gameEvents];
}

function playAt(game: GameEngine, cardId: string, tile: number) {
  const use = { type: "useJinnang", cardId } as const;
  return [...submit(game, use), ...submit(game, { ...use, targets: [tile] })];
}

it("两次磨枪后投石只退盾，收尾仅本席的旧火加伤，合批与磨枪后归座的旁观者看到相同实扣和实收", () => {
  const game = makeFactionGame(["魏", "蜀", "吴"]);
  const { board } = game;
  armPhase(game, { phase: "Playing", round: 2, activeIndex: 0, turnPhase: "AwaitingJinnang" });
  for (const tile of [1, 2]) grantProperty(game, 2, board.at(tile).propertyId, 1);
  // 魏点两城，蜀只续第二城，保留原周期。
  for (const seat of [0, 1]) {
    armPhase(game, { turnPhase: "AwaitingJinnang" });
    placePlayer(game, seat, seat + 1);
    giveJinnang(game, seat, ["火烧连营"]);
    playAt(game, "火烧连营", seat + 1);
    finishTurn(game);
  }
  armPhase(game, { turnPhase: "AwaitingJinnang" });
  giveJinnang(game, 2, ["布防"]);
  playAt(game, "布防", 1);
  finishTurn(game);
  armPhase(game, { turnPhase: "AwaitingJinnang" });
  giveJinnang(game, 0, ["临阵磨枪", "临阵磨枪", "投石", "挟天子以令诸侯"]);
  const merged = seatReplicaForTest(game, 2);
  const hone = { type: "useJinnang", cardId: "临阵磨枪", handIndex: 0 } as const;
  const gains = [...submit(game, hone), ...submit(game, hone)];
  const resumed = seatReplicaForTest(game, 2);
  const { effect } = jinnangCardOf("投石");
  if (effect.kind !== "cityDamage") throw new Error("投石缺少伤害");
  expect(estimateAttack(game, effect, 1).cities).toMatchObject([{ shieldLoss: 5, defenseLoss: 0 }]);
  const rest = [
    ...playAt(game, "投石", 1),
    ...submit(game, { type: "useJinnang", cardId: "挟天子以令诸侯" }),
    ...finishTurn(game),
  ];
  for (const replica of [merged, resumed]) {
    const before = replica.snapshot;
    applySeatEventsForTest(replica, game, 2, replica === merged ? gains.concat(rest) : rest);
    expect(replica.snapshot).toMatchObject({
      turnNumber: before.turnNumber + 1,
      activeIndex: 0,
      cityDamageBonus: 0,
    });
    const cues = extractBatchEvents(
      { ...replica.snapshot, board, previousPlayers: before.players, previousTurn: before },
      replica.snapshot.events,
    );
    const [stone, fires] = cues.filter((cue) => cue.kind === "strikeResult");
    expect(cityDamageReadouts(finalStrikeFrame(stone))).toMatchObject([
      { tile: 1, shieldLoss: 5, defenseLoss: 0, sharpen: { base: 3, bonus: 2, applied: 2 } },
    ]);
    expect(stone.loss!.rewards).toEqual([]);
    const final = finalStrikeFrame(fires);
    expect(cityDamageReadouts({ ...final, stage: "shield" })[0].sharpen).toBeUndefined();
    const hits = cityDamageReadouts(final);
    expect(hits).toMatchObject([
      { tile: 1, shieldLoss: 1, defenseLoss: 2, sharpen: { base: 1, bonus: 2, applied: 2 } },
      { tile: 2, shieldLoss: 0, defenseLoss: 1 },
    ]);
    expect(hits[1].sharpen).toBeUndefined();
    expect(fires.group!.rewards).toMatchObject([
      { seat: 0, amount: 10 },
      { seat: 1, amount: 5 },
    ]);
  }
});
