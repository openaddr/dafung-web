import { unownedRoute } from "../city-route";
import { answerRoundSkillDraft } from "../round-skill-answers";
import { takeTreasures } from "../treasure-deck";
import { describe, it, expect, spyOn } from "bun:test";
import { MAP } from "../../scripts/engine-helpers";
import { makeEngine, finishSetup } from "../guanzhong-opening";
import type { GameCommand, GameEngine, TurnPhase } from "@dafung/core/engine/authority";
import { TREASURES, createTreasureDeck } from "@dafung/core/engine/treasures";
import {
  armPhase,
  armVisitor,
  giveJinnang,
  giveTreasure,
  grantProperty,
  pinDice,
  placePlayer,
  setCash,
  setDefense,
  setJinnangPiles,
  setBot,
} from "@dafung/core/engine/planter";
import { TOKEN_SLOT_OFFSETS } from "@dafung/core/engine/constants";
import type { GameEvent } from "@dafung/core/engine/game-events";
import type { GameSnapshot } from "@dafung/core/engine/snapshot";
import { anchorMarches, extractBatchEvents } from "@app/fx/event-extract";
import { marchInspectionOf } from "@app/fx/presentation";
import { useFxStore } from "@app/fx/fxStore";
import { present, resetFxOrchestration } from "@app/fx/orchestrator";
import { createEngineSink, createMemorySink } from "@app/fx/sinks";
import { abandonAllMarches } from "@app/fx/useMarch";
import { computeTokenSlots } from "@app/components/board/tokenSlots";
import { computeBoardLayout } from "@app/components/board/board-viewport";
import { foldEventBatch } from "@dafung/core/protocol/event-fold";
import { readSeatBoard } from "@dafung/core/protocol/seat-queries";
import type { SeatReplica } from "@dafung/core/protocol/seat-replica";
import { holdingRecordOf } from "@dafung/core/engine/player-record";
import { redactEvents } from "@dafung/core/room/seat-projection";
import { applySeatEventsForTest, seatReplicaForTest } from "./seat-replica-fixture";

function finishSetupLeavingCitiesUnowned(engine: GameEngine, ...reservedCities: string[]): void {
  engine.beginCapitalSelection();
  while (engine.phase === "Setup") {
    const tile = engine.offeredCapitals.find((index) => {
      const propertyId = engine.board.at(index).propertyId;
      return !reservedCities.some((reserved) => reserved === propertyId);
    });
    if (tile === undefined) throw new Error("选都候选占用了测试所需的无主城池");
    expect(engine.pickCapital(engine.currentSetupPlayerIndex, tile).ok).toBe(true);
  }
}

function submitAndFold(
  authority: GameEngine,
  replica: SeatReplica,
  seat: number,
  command: GameCommand,
) {
  expect(authority.submitCommand(command)).toBeUndefined();
  const events = redactEvents(authority.gameEvents, seat);
  applySeatEventsForTest(replica, authority, seat);
  return events;
}

function fxView(replica: SeatReplica) {
  const { gameId, round, players } = replica.snapshot;
  return { gameId, round, players, board: MAP.board };
}

function loneTokenPosition(tileIndex: number) {
  return { tileIndex, offset: TOKEN_SLOT_OFFSETS[0] };
}

function marchParty() {
  resetFxOrchestration();
  const game = makeEngine(
    16,
    ["魏", "蜀", "吴"].map((guohao) => ({ name: guohao, guohao, isBot: false })),
  );
  finishSetupLeavingCitiesUnowned(game);
  expect(game.activeIndex).toBe(0);
  for (const seat of game.players.keys()) giveJinnang(game, seat, []);
  return game;
}

it("横征时各席渔翁得利按对手分领，读档和归座后再征同一批人不重领", () => {
  const game = marchParty();
  for (const seat of game.players.keys()) {
    game.gainSkill(seat, "yuli");
    setCash(game, seat, 100);
  }
  giveJinnang(game, 0, ["横征暴敛", "横征暴敛", "投石"]);
  const replica = seatReplicaForTest(game, 2);
  const levy = { type: "useJinnang", cardId: "横征暴敛", handIndex: 0 } as const;
  submitAndFold(game, replica, 2, levy);
  // 魏征得 40 两，两名对手各触发一次。蜀、吴各付 20 两，只能领对方的 15 两。
  expect(game.players.map((p) => p.cash)).toEqual([170, 95, 95]);
  const restored = marchParty();
  restored.restoreFromSnapshot(JSON.parse(JSON.stringify(game.snapshot())));
  const rejoined = seatReplicaForTest(restored, 2);
  expect(replica.snapshot.players).toEqual(rejoined.snapshot.players);
  expect(rejoined.snapshot.players[0].jinnangHand).toEqual([]);
  submitAndFold(restored, rejoined, 2, levy);
  expect(restored.players.map((p) => p.cash)).toEqual([210, 75, 75]);
  expect(rejoined.snapshot.players).toEqual(seatReplicaForTest(restored, 2).snapshot.players);
});

it.each([
  { die: 1, totalSteps: 1 },
  { die: 6, totalSteps: 10 },
])("同城行军 $totalSteps 格，掷骰和落位分开，末段沿真实驿道静留", async ({ die, totalSteps }) => {
  const game = marchParty();
  const route = unownedRoute(game, totalSteps + 1);
  const [start] = route;
  const destination = route[totalSteps].index;
  for (const seat of game.players.keys()) placePlayer(game, seat, start.index);
  if (die === 6) {
    giveJinnang(game, 0, ["急行令", "急行令"]);
    for (const handIndex of [1, 0])
      game.submitCommand({ type: "useJinnang", cardId: "急行令", handIndex });
  } else game.submitCommand({ type: "useJinnang", cardId: null });
  pinDice(game, "march", [die]);
  const replica = seatReplicaForTest(game, 2);
  const before = replica.snapshot.players.map(({ position }) => position);
  const events = submitAndFold(game, replica, 2, { type: "rollAndMove" });
  const effects = extractBatchEvents(fxView(replica), events, before, 2);
  const sink = createMemorySink();
  await present(effects, sink);
  const readouts = sink.calls.filter((call) => call.op === "marchReadout");
  expect(readouts[0].readout).toMatchObject({ die, totalSteps, walked: 0 });
  expect(readouts.at(-1)?.readout).toMatchObject({
    stage: "arrived",
    die,
    totalSteps,
    walked: totalSteps,
    tileIndex: destination,
    origin: start.index,
    lastRoad: [route[totalSteps - 1].index, route[totalSteps].index],
  });
  expect(replica.snapshot.players[0].position).toBe(destination);
});

function marchAwaitingSecondOwner() {
  const game = marchParty();
  const [start, first, middle, last] = unownedRoute(game, 5);
  placePlayer(game, 0, start.index);
  for (const city of [first, last]) grantProperty(game, 1, city.propertyId, 1);
  grantProperty(game, 2, middle.propertyId, 1);
  for (const seat of [1, 2]) giveJinnang(game, seat, ["半路杀出"]);
  giveTreasure(game, 2, [TREASURES[0]]);
  game.gainSkill(1, "shengougolei");
  const cash = game.players[1].cash;
  game.submitCommand({ type: "useJinnang", cardId: null });
  pinDice(game, "march", [4]);
  const replicas = game.players.map((_, seat) => seatReplicaForTest(game, seat));
  const submit = (command: GameCommand) => {
    expect(game.submitCommand(command)).toBeUndefined();
    for (const [seat, replica] of replicas.entries()) applySeatEventsForTest(replica, game, seat);
  };
  const play = { type: "respondReaction", use: true, cardId: "半路杀出", handIndex: 0 } as const;
  submit({ type: "rollAndMove" });
  for (const { snapshot } of replicas)
    expect(snapshot.events.some((event) => event.kind === "skillFired")).toBe(false);
  submit({ type: "respondReaction", seat: 1, use: false });
  for (const { snapshot } of replicas)
    expect(snapshot.events.filter((event) => event.kind === "skillFired")).toMatchObject([
      { seat: 1, skillId: "shengougolei", propertyId: first.propertyId },
    ]);
  expect(replicas[1].snapshot.pendingReaction?.view).toMatchObject({
    ownerSeat: 2,
    tileIndex: middle.index,
  });
  expect(game.submitCommand({ ...play, seat: 1, targetTileIndex: first.index })).toBeString();
  return { game, first, middle, replicas, cash, submit, play };
}

it("拦检中作废，三席事件和重连都只保留已走路段，撤下询问，不扣牌也不能续答", () => {
  const { game, first, middle, replicas, play } = marchAwaitingSecondOwner();
  game.abortGame("拦检中作废");
  for (const [seat, replica] of replicas.entries()) {
    applySeatEventsForTest(replica, game, seat);
    for (const { snapshot } of [replica, seatReplicaForTest(game, seat)]) {
      expect(snapshot.pendingReaction).toBeNull();
      expect(snapshot.lastMove?.traversed).toEqual([first.index, middle.index]);
      expect(snapshot.players[1].jinnangHandCount).toBe(1);
      expect(snapshot.players[2].jinnangHandCount).toBe(1);
    }
  }
  expect(game.submitCommand({ ...play, seat: 2, targetTileIndex: middle.index })).toBeString();
});

it("另一城主拦停，三席只看见实际出牌，首城城主保留手牌与经过收益", () => {
  const { game, first, middle, replicas, cash, submit, play } = marchAwaitingSecondOwner();
  submit({ ...play, seat: 2, targetTileIndex: middle.index });
  expect(game.matchStatistics.seats[1].cards).toMatchObject({ played: 0, intercepted: 0 });
  expect(game.matchStatistics.seats[2].cards).toMatchObject({ played: 1, intercepted: 1 });
  for (const [seat, replica] of replicas.entries()) {
    const { events, players } = replica.snapshot;
    const arrival = events.find((event) => event.kind === "marchArrived")!;
    expect(arrival.path.traversed).toEqual([first.index, middle.index]);
    expect(arrival.interceptedBy).toMatchObject({ seat: 2, cardId: "半路杀出" });
    expect(players[1]).toMatchObject({ cash: cash + 30, jinnangHandCount: 1 });
    expect(players[2].jinnangHandCount).toBe(0);
    const restored = seatReplicaForTest(game, seat).snapshot;
    expect(replica.snapshot.pendingReaction).toBeNull();
    expect(restored.pendingReaction).toBeNull();
    expect(restored.players).toEqual(players);
    expect(JSON.stringify(restored.log)).not.toMatch(/targetTileIndex|handIndex|reactionRespond/);
  }
  expect(replicas[1].snapshot.players[1].jinnangHand).toEqual(["半路杀出"]);
});

it("同城启程，急行令后掷四，三席在拦检城只见已走两格，重连放行到己都仍为三格共六格", async () => {
  const game = marchParty();
  const capital = game.activePlayer.capitalIndex;
  const start = game.board.at(capital - 3);
  const passed = game.board.at(capital - 2);
  const checkpoint = game.board.at(capital - 1);
  const unreachable = game.board.at(capital + 1);
  expect(game.players[1].capitalIndex).toBe(unreachable.index);
  for (const city of [passed, checkpoint]) expect(game.findOwner(city.propertyId)).toBeNull();
  for (const seat of game.players.keys()) placePlayer(game, seat, start.index);
  giveJinnang(game, 0, ["急行令"]);
  grantProperty(game, 0, passed.propertyId, 1);
  grantProperty(game, 1, checkpoint.propertyId, 1);
  giveJinnang(game, 1, ["半路杀出"]);
  expect(game.submitCommand({ type: "useJinnang", cardId: "急行令" })).toBeUndefined();
  pinDice(game, "march", [4]);
  const replicas = game.players.map((_, seat) => seatReplicaForTest(game, seat));
  expect(game.submitCommand({ type: "rollAndMove" })).toBeUndefined();
  for (const [seat, replica] of replicas.entries()) {
    applySeatEventsForTest(replica, game, seat);
    const restored = seatReplicaForTest(game, seat);
    for (const { snapshot } of [replica, restored]) {
      expect(snapshot.lastMove?.traversed).toEqual([passed.index, checkpoint.index]);
      expect(marchInspectionOf(snapshot)).toMatchObject({
        die: 4,
        walked: 2,
        totalSteps: 6,
        tileIndex: checkpoint.index,
      });
    }
    expect(restored.snapshot.log.find((row) => row.category === "roll")?.detail).not.toContain(
      "land=",
    );
    replicas[seat] = restored;
  }
  expect(
    game.submitCommand({
      type: "respondReaction",
      seat: 1,
      use: true,
      cardId: "半路杀出",
      handIndex: 0,
      targetTileIndex: unreachable.index,
    }),
  ).toBeString();
  expect(game.submitCommand({ type: "respondReaction", seat: 1, use: false })).toBeUndefined();
  for (const [seat, replica] of replicas.entries()) {
    const inspection = marchInspectionOf(replica.snapshot);
    const pre = replica.snapshot.players.map((p) => p.position);
    applySeatEventsForTest(replica, game, seat);
    const sink = createMemorySink();
    const events = extractBatchEvents(
      fxView(replica),
      redactEvents(game.gameEvents, seat),
      pre,
      seat,
      undefined,
      inspection,
    );
    await present(events, sink);
    expect(sink.calls.find((c) => c.op === "march")?.keyframes).toHaveLength(1);
    expect(sink.calls.filter((c) => c.op === "marchReadout").at(-1)?.readout).toMatchObject({
      stage: "arrived",
      die: 4,
      walked: 3,
      totalSteps: 6,
      tileIndex: capital,
    });
    expect(replica.snapshot.players[0].position).toBe(capital);
  }
});

describe("反应窗与出牌宣布的联机契约", () => {
  function apply(authority: GameEngine, replica: SeatReplica, command: GameCommand) {
    return submitAndFold(authority, replica, 1, command);
  }

  function trackJinnangAtAllSeats(authority: GameEngine) {
    const replicas = authority.players.map((_, seat) => seatReplicaForTest(authority, seat));
    function play(card: { cardId: string; handIndex?: number }, target: number) {
      const use = { type: "useJinnang", ...card } as const;
      for (const command of [use, { ...use, targets: [target] }] satisfies GameCommand[]) {
        expect(authority.submitCommand(JSON.parse(JSON.stringify(command)))).toBeUndefined();
        replicas.forEach((replica, seat) => applySeatEventsForTest(replica, authority, seat));
      }
    }
    return { replicas, play };
  }

  it("净化补牌不计入摸牌阶段，出牌人能继续用新牌，城主在事件和重连中都只见张数", () => {
    const authority = makeEngine(7);
    armPhase(authority, { phase: "Playing", activeIndex: 0, turnPhase: "AwaitingJinnang" });
    const city = authority.board.at(2);
    grantProperty(authority, 1, city.propertyId, 1);
    placePlayer(authority, 0, city.index);
    giveJinnang(authority, 0, ["火烧连营", "净化"]);
    setJinnangPiles(authority, ["急行令"], []);
    const { replicas, play } = trackJinnangAtAllSeats(authority);
    play({ cardId: "火烧连营", handIndex: 0 }, city.index);
    const cash = authority.players.map((player) => player.cash);
    play({ cardId: "净化", handIndex: 0 }, city.index);

    expect(authority.matchStatistics.seats[0].cards).toMatchObject({
      played: 2,
      drawn: 0,
      bonus: 1,
    });
    for (const [seat, replica] of replicas.entries()) {
      const draws = replica.snapshot.events.filter((event) => event.kind === "jinnangDrawn");
      expect(draws).toMatchObject([{ seat: 0, count: 1, origin: "purify" }]);
      expect(draws[0].cardIds).toEqual(seat === 0 ? ["急行令"] : undefined);
      for (const { snapshot } of [replica, seatReplicaForTest(authority, seat)]) {
        expect(snapshot.turnPhase).toBe("AwaitingJinnang");
        expect(snapshot.jinnangDeckCount).toBe(0);
        expect(snapshot.players.map((p) => p.cash)).toEqual(cash);
        expect(snapshot.pendingDebt).toBeNull();
        expect(snapshot.players[0]).toMatchObject({
          jinnangHandCount: 1,
          jinnangHand: seat === 0 ? ["急行令"] : [],
        });
        expect(snapshot.players[1].jinnangHandCount).toBe(0);
        expect(JSON.stringify(snapshot.log)).not.toContain("急行令");
      }
    }
    expect(authority.submitCommand({ type: "useJinnang", cardId: "急行令" })).toBeUndefined();
  });

  it("右侧兵粮寸断在目标段重连后仍从同一位置离手", () => {
    const seats = ["魏", "蜀", "吴"].map((guohao) => ({ name: guohao, guohao, isBot: false }));
    const authority = makeEngine(7, seats);
    armPhase(authority, { phase: "Playing", activeIndex: 1, turnPhase: "AwaitingJinnang" });
    giveJinnang(authority, 1, ["兵粮寸断", "火烧连营", "兵粮寸断"]);
    const choices = seatReplicaForTest(authority, 1).snapshot.choices;
    const right = { type: "useJinnang", cardId: "兵粮寸断", handIndex: 2 } as const;
    authority.submitCommand(right);
    const replica = seatReplicaForTest(authority, 1);
    expect(replica.snapshot.pendingJinnang).toEqual({ cardId: "兵粮寸断", handIndex: 2 });
    const before = replica.snapshot.players;
    const events = apply(authority, replica, { ...right, targets: [2] });

    expect(replica.snapshot.players[0]).toBe(before[0]);
    expect(before[1].jinnangHand).toEqual(["兵粮寸断", "火烧连营", "兵粮寸断"]);
    expect(before[2].skipNextDraw).toBe(false);
    expect(replica.snapshot.players[2].skipNextDraw).toBe(true);
    for (const engine of [authority, replica.snapshot]) {
      expect(engine.players[1].jinnangHand).toEqual(["兵粮寸断", "火烧连营"]);
      expect(engine.players[1].jinnangHandCount).toBe(2);
      expect(engine.jinnangDiscard).toEqual(["兵粮寸断"]);
      expect(engine.pendingJinnang).toBeNull();
    }
    expect(choices.filter((o) => o.id === "兵粮寸断").map((o) => o.handIndex)).toEqual([0, 2]);
    expect(events).toContainEqual(
      expect.objectContaining({ kind: "jinnangAnnounced", handIndex: 2, targetSeats: [2] }),
    );
    const left = { ...right, handIndex: 0 };
    const after = replica.snapshot.players;
    apply(authority, replica, left);
    expect(replica.snapshot.players).toBe(after);
    expect(replica.snapshot.choices.filter((o) => o.targetSeat !== undefined)).toMatchObject([
      { targetSeat: 0, available: true },
      { targetSeat: 1, available: false, reason: "不能指定自己" },
      { targetSeat: 2, available: false, reason: "已中「兵粮寸断」" },
    ]);
    authority.submitCommand({ ...left, targets: [2] });
    expect(authority.log.at(-1)?.warning).toEqual({
      kind: "commandGuard",
      code: "targetUnavailable",
    });
    expect(authority.players[1].jinnangHand).toEqual(["兵粮寸断", "火烧连营"]);
  });

  it("火烧连营指向无主火源，两座受击城只亮一次城主，整张识破指向原用计者", () => {
    const authority = makeEngine(7);
    armPhase(authority, { phase: "Playing", activeIndex: 0, turnPhase: "AwaitingJinnang" });
    giveJinnang(authority, 0, ["火烧连营"]);
    giveJinnang(authority, 1, ["识破诡计"]);
    const [source, first, second] = unownedRoute(authority, 3);
    grantProperty(authority, 1, first.propertyId, 3);
    grantProperty(authority, 1, second.propertyId, 3);
    placePlayer(authority, 0, second.index);
    placePlayer(authority, 1, 9);
    authority.gainSkill(1, "chubianbujing");

    const replica = seatReplicaForTest(authority, 1);
    const use = { type: "useJinnang", cardId: "火烧连营" } as const;
    apply(authority, replica, use);
    const announce = apply(authority, replica, { ...use, targets: [source.index] });
    const fireWall = { sourceTileIndex: source.index, ownerSeats: [1], ownTiles: [] };
    expect(replica.snapshot.pendingReaction?.view).toMatchObject({
      targets: { kind: "city", ids: [first.index, second.index], fireWall },
    });
    expect(seatReplicaForTest(authority, 1).snapshot.pendingReaction?.view).toEqual(
      replica.snapshot.pendingReaction?.view,
    );
    expect(announce[0]).toMatchObject({
      kind: "jinnangAnnounced",
      targetSeats: [1],
      targetTiles: [first.index, second.index],
      fireWall,
    });
    const from = loneTokenPosition(second.index);
    const to = { tileIndex: source.index };
    expect(
      extractBatchEvents(fxView(replica), announce).find((event) => event.kind === "jinnangPlayed"),
    ).toMatchObject({ lines: [{ from, to }] });
    expect(replica.snapshot.players[1].cash).toBe(10015);

    const settled = apply(authority, replica, {
      type: "respondReaction",
      seat: 1,
      use: true,
      cardId: "识破诡计",
      handIndex: 0,
    });
    expect(replica.snapshot.players[1].properties.map(({ defense }) => defense)).toEqual([20, 20]);
    expect(settled).toContainEqual(
      expect.objectContaining({
        kind: "jinnangVoided",
        seat: 1,
        cardId: "火烧连营",
        result: { kind: "whole", userSeat: 0, verdict: "voided" },
      }),
    );
    const responder = loneTokenPosition(9);
    expect(extractBatchEvents(fxView(replica), settled)).toContainEqual(
      expect.objectContaining({
        kind: "jinnangPlayed",
        cardId: "火烧连营",
        lines: [{ from: responder, to: from }],
      }),
    );
  });

  it("火烧连营无受击城时照常扣牌并触发处变不惊，直接结算", () => {
    const authority = makeEngine(7);
    finishSetupLeavingCitiesUnowned(authority);
    const victim = authority.players[1];
    const center = victim.capitalIndex;
    const propertyId = authority.board.at(center).propertyId!;
    setDefense(authority, 1, propertyId, 0);
    authority.gainSkill(1, "chubianbujing");
    placePlayer(authority, 0, authority.board.next(center));
    giveJinnang(authority, 0, ["火烧连营"]);
    giveJinnang(authority, 1, ["识破诡计"]);
    armPhase(authority, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
    const replica = seatReplicaForTest(authority, 1);
    const before = replica.snapshot.players[1].cash;
    const use = { type: "useJinnang", cardId: "火烧连营" } as const;

    apply(authority, replica, use);
    const settled = apply(authority, replica, { ...use, targets: [center] });

    expect(settled[0]).toMatchObject({
      kind: "jinnangAnnounced",
      targetSeats: [1],
      targetTiles: [],
    });
    const presentation = extractBatchEvents(fxView(replica), settled);
    expect(presentation.find(({ kind }) => kind === "publicCards")).toMatchObject({
      table: {
        targets: {
          kind: "city",
          ids: [],
          fireWall: { sourceTileIndex: center, ownerSeats: [], ownTiles: [] },
        },
      },
    });
    expect(presentation.find(({ kind }) => kind === "jinnangPlayed")).toMatchObject({
      lines: [{ to: { tileIndex: center } }],
    });
    expect(replica.snapshot.players[1].cash).toBe(before + 15);
    expect(replica.snapshot.players[1].jinnangHand).toEqual(["识破诡计"]);
    expect(replica.snapshot.jinnangDiscard.at(-1)).toBe("火烧连营");
    expect(replica.snapshot.pendingReaction).toBeNull();
    expect(replica.snapshot.turnPhase).toBe("Roll");
  });

  it("兵粮寸断和反识破结算在跨批与重连后都指向被拆锦囊的使用者", () => {
    const seats = ["魏", "蜀", "吴"].map((guohao) => ({ name: guohao, guohao, isBot: false }));
    const authority = makeEngine(7, seats);
    armPhase(authority, { phase: "Playing", activeIndex: 0, turnPhase: "AwaitingJinnang" });
    giveJinnang(authority, 0, ["兵粮寸断", "识破诡计", "兵粮寸断"]);
    giveJinnang(authority, 1, ["识破诡计"]);
    placePlayer(authority, 0, 4);
    placePlayer(authority, 1, 9);
    placePlayer(authority, 2, 11);
    const live = seatReplicaForTest(authority, 1);
    const submit = (command: GameCommand) => apply(authority, live, command);
    const use = { type: "useJinnang", cardId: "兵粮寸断" } as const;
    submit(use);
    extractBatchEvents(fxView(live), submit({ ...use, targets: [1] }));
    const counter = { type: "respondReaction", cardId: "识破诡计", use: true } as const;
    extractBatchEvents(fxView(live), submit({ ...counter, seat: 1 }));

    const pending = JSON.parse(JSON.stringify(authority.snapshot()));
    const restored = seatReplicaForTest(authority, 1);
    expect(restored.snapshot.pendingReaction?.view).toMatchObject({
      targets: { kind: "seat", ids: [1] },
      counter: { rootCardId: "兵粮寸断", rootUserSeat: 0, negatesRoot: true },
    });
    const plan = loneTokenPosition(4);
    const responder = loneTokenPosition(9);
    const whole = submit({ type: "respondReaction", use: false, seat: 0 });
    applySeatEventsForTest(restored, authority, 1);
    for (const replica of [live, restored]) {
      expect(extractBatchEvents(fxView(replica), whole)).toContainEqual(
        expect.objectContaining({
          kind: "jinnangPlayed",
          cardId: "兵粮寸断",
          lines: [{ from: responder, to: plan }],
        }),
      );
    }
    expect(whole).toContainEqual(
      expect.objectContaining({
        kind: "jinnangVoided",
        seat: 1,
        cardId: "兵粮寸断",
        result: { kind: "whole", userSeat: 0, verdict: "failed" },
      }),
    );
    expect(live.snapshot.players[1].skipNextDraw).toBe(false);
    submit(use);
    submit({ ...use, targets: [1] });
    expect(live.snapshot.players[1].skipNextDraw).toBe(true);

    authority.restoreFromSnapshot(pending);
    const resumed = seatReplicaForTest(authority, 1);
    const chained = apply(authority, resumed, { ...counter, seat: 0 });
    expect(chained).toContainEqual(
      expect.objectContaining({
        kind: "jinnangVoided",
        seat: 0,
        cardId: "识破诡计",
        result: { kind: "counter", userSeat: 1 },
      }),
    );
    expect(extractBatchEvents(fxView(resumed), chained)).toContainEqual(
      expect.objectContaining({
        kind: "jinnangPlayed",
        cardId: "识破诡计",
        lines: [{ from: plan, to: responder }],
      }),
    );
  });

  it("电脑即时让过识破后，军情密探补牌计入奖励，出牌席能继续用新牌", () => {
    const authority = makeEngine(7);
    armPhase(authority, { phase: "Playing", turnPhase: "AwaitingJinnang", activeIndex: 0 });
    giveJinnang(authority, 0, ["军情密探"]);
    giveJinnang(authority, 1, ["识破诡计"]);
    setJinnangPiles(authority, ["急行令"], []);
    setBot(authority, 1, true);
    const { replicas, play } = trackJinnangAtAllSeats(authority);
    const cash = authority.players.map((player) => player.cash);
    play({ cardId: "军情密探" }, 1);

    expect(replicas[1].snapshot.events).toContainEqual(
      expect.objectContaining({ kind: "reactionAnswered", seat: 1, use: false }),
    );
    expect(authority.matchStatistics.seats[0].cards).toMatchObject({
      played: 1,
      drawn: 0,
      bonus: 1,
    });
    for (const { snapshot } of replicas) {
      expect(snapshot.turnPhase).toBe("AwaitingJinnang");
      expect(snapshot.jinnangDeckCount).toBe(0);
      expect(snapshot.players.map((player) => player.cash)).toEqual(cash);
      expect(snapshot.pendingDebt).toBeNull();
      expect(snapshot.players[0].jinnangHandCount).toBe(1);
    }
    expect(replicas[0].snapshot.players[0].jinnangHand).toEqual(["急行令"]);
    expect(replicas[1].snapshot.players[0].jinnangHand).toEqual([]);
    expect(authority.submitCommand({ type: "useJinnang", cardId: "急行令" })).toBeUndefined();
  });

  it("识破与行军合批时，宣布和结果仍连到出牌时同格的两枚棋子", async () => {
    const seats = [
      { name: "甲", guohao: "魏", isBot: true },
      { name: "乙", guohao: "蜀", isBot: false },
    ];
    const authority = makeEngine(7, seats);
    armPhase(authority, { phase: "Playing", activeIndex: 0, turnPhase: "AwaitingJinnang" });
    giveJinnang(authority, 0, ["兵粮寸断"]);
    giveJinnang(authority, 1, ["识破诡计"]);
    placePlayer(authority, 0, 4);
    placePlayer(authority, 1, 4);
    pinDice(authority, "march", [2]);

    const replica = seatReplicaForTest(authority, 1);
    const use = { type: "useJinnang", cardId: "兵粮寸断" } as const;
    apply(authority, replica, use);
    const prePositions = replica.snapshot.players.map((player) => player.position);
    const merged: GameEvent[] = [];
    for (const cmd of [
      { ...use, targets: [1] },
      { type: "respondReaction", seat: 1, use: true, cardId: "识破诡计" },
      { type: "rollAndMove" },
    ] satisfies GameCommand[]) {
      expect(authority.submitCommand(cmd)).toBeUndefined();
      merged.push(...authority.gameEvents);
    }
    const events = redactEvents(merged, 1);
    applySeatEventsForTest(replica, authority, 1, merged);
    expect(replica.snapshot.players[0].position).toBe(6);

    const center = { x: 140, y: 350 };
    const a = { tileIndex: 4, offset: TOKEN_SLOT_OFFSETS[0] };
    const b = { tileIndex: 4, offset: TOKEN_SLOT_OFFSETS[1] };
    const left = center.x + TOKEN_SLOT_OFFSETS[0].x;
    const right = center.x + TOKEN_SLOT_OFFSETS[1].x;
    const y = center.y + TOKEN_SLOT_OFFSETS[0].y;
    expect(left).toBeLessThan(right);
    const effects = extractBatchEvents(fxView(replica), events, prePositions);
    expect(
      effects.filter((event) => event.kind === "jinnangPlayed" || event.kind === "tokenMoved"),
    ).toMatchObject([
      { cardId: "兵粮寸断", lines: [{ from: a, to: b }] },
      { cardId: "兵粮寸断", lines: [{ from: b, to: a }] },
      { kind: "tokenMoved" },
    ]);

    const centers = [...computeBoardLayout(MAP.board).centers];
    centers[4] = center;
    const renderedSlots = () =>
      computeTokenSlots(centers, replica.snapshot.players, {
        setupUnselected: false,
        skipTokenIds: useFxStore.getState().marching,
      }).map(({ x, y }) => ({ x, y }));
    const atLine: ReturnType<typeof renderedSlots>[] = [];
    const engineSink = createEngineSink();
    // 原牌指向随公开牌静留，识破仍是一次性拆牌线。两次落笔都不能用后续行军的槽位。
    const stop = useFxStore.subscribe(
      (state) => state.publicCards,
      (frame) => {
        if (frame?.enter === "root") {
          expect(frame.aim?.lines).toEqual([{ from: a, to: b }]);
          atLine.push(renderedSlots());
        }
      },
    );
    const sink = {
      ...createMemorySink(),
      marchBegin: engineSink.marchBegin,
      marchToken: engineSink.marchToken,
      spawnJinnangLine() {
        atLine.push(renderedSlots());
      },
    };
    resetFxOrchestration();
    try {
      anchorMarches(effects, sink);
      await present(effects, sink);
      const atBoth = [
        { x: left, y },
        { x: right, y },
      ];
      expect(atLine).toEqual([atBoth, atBoth]);
      expect(renderedSlots()[1]).toEqual({ x: left, y }); // 行军落定后同格槽位交还。
    } finally {
      stop();
      abandonAllMarches();
    }
  });
});

describe("额外回合与识破的联机命令和事件批", () => {
  it("本轮末席的额外回合可在存档恢复后接续，洗回再出仍先走完原轮", () => {
    let authority = makeEngine(7);
    finishSetupLeavingCitiesUnowned(authority);
    const [start, buy] = unownedRoute(
      authority,
      6,
      ([, city]) => authority.catalog.get(city.propertyId)!.tier === "县",
    );
    const first = authority.activeIndex;
    armPhase(authority, { turnPhase: "AwaitingDecision" });
    authority.submitCommand({ type: "endDecision" });
    const last = authority.activeIndex;
    const cardId = "挟天子以令诸侯";
    giveJinnang(authority, first, []);
    giveJinnang(authority, last, [cardId, "横征暴敛"]);
    setJinnangPiles(authority, [], []);
    setCash(authority, last, 10000);
    placePlayer(authority, last, start.index);
    armPhase(authority, { turnPhase: "AwaitingJinnang" });

    const replica = seatReplicaForTest(authority, last);
    const submit = (command: GameCommand) => submitAndFold(authority, replica, last, command);
    const expectTurn = (
      activeIndex: number,
      round: number,
      turnNumber: number,
      turnPhase: TurnPhase,
    ) => {
      for (const engine of [authority, replica.snapshot]) {
        expect(engine).toMatchObject({
          activeIndex,
          round,
          turnNumber,
          turnPhase,
          roundAnchor: first,
        });
      }
    };

    submit({ type: "useJinnang", cardId });
    expectTurn(last, 1, 2, "Roll");
    expect(replica.snapshot.players[last].jinnangHand).toEqual(["横征暴敛"]);
    expect(replica.snapshot.jinnangDiscard).toEqual([cardId]);
    expect(replica.snapshot).not.toHaveProperty("pendingExtraTurn");

    const saved = JSON.parse(JSON.stringify(authority.snapshot()));
    authority = makeEngine(7);
    authority.restoreFromSnapshot(saved);
    pinDice(authority, "march", [1, 1]);
    submit({ type: "rollAndMove" });
    expectTurn(last, 1, 2, "AwaitingDecision");
    expect(replica.snapshot.pendingLand).toEqual({
      kind: "PropertyAvailable",
      propertyId: buy.propertyId,
    });

    const firstExtra = submit({ type: "buyProperty" });
    expectTurn(last, 1, 3, "AwaitingJinnang");
    expect(firstExtra.filter((event) => event.kind === "turnStarted")).toMatchObject([
      { seat: last, round: 1, turn: 3 },
    ]);
    expect(firstExtra.some((event) => event.kind === "roundEnded")).toBe(false);
    expect(replica.snapshot.players[last]).toMatchObject({
      cash: 8500,
      position: buy.index,
      jinnangHand: ["横征暴敛", cardId],
    });
    expect(
      replica.snapshot.players[last].properties.some(
        ({ propertyId }) => propertyId === buy.propertyId,
      ),
    ).toBe(true);
    expect(replica.snapshot.jinnangDiscard).toEqual([]);

    submit({ type: "useJinnang", cardId });
    expectTurn(last, 1, 3, "Roll");
    submit({ type: "rollAndMove" });
    submit({ type: "endDecision" });
    expectTurn(last, 1, 4, "AwaitingJinnang");
    expect(replica.snapshot.players[last].jinnangHand).toEqual(["横征暴敛", cardId]);

    pinDice(authority, "march", [3]);
    submit({ type: "useJinnang", cardId: null });
    submit({ type: "rollAndMove" });
    const roundEnd = submit({ type: "endDecision" });
    expectTurn(last, 2, 4, "AwaitingRoundSkillDraft");
    answerRoundSkillDraft(authority, (cmd) => {
      submit(cmd);
    });
    expect(["AwaitingJinnang", "Roll"]).toContain(authority.turnPhase);
    expectTurn(first, 2, 5, authority.turnPhase);
    expect(roundEnd.filter((event) => event.kind === "roundEnded")).toHaveLength(1);
    expect(replica.snapshot.players[last].cash).toBe(8575);
    expect(authority.players[last].cash).toBe(replica.snapshot.players[last].cash);
  });

  it("识破后锦囊仍然消耗，可以继续出牌并按原座次推进", () => {
    const authority = makeEngine(7);
    finishSetupLeavingCitiesUnowned(authority);
    const [start] = unownedRoute(authority, 2);
    const active = authority.activeIndex;
    const responder = 1 - active;
    const cardId = "军情密探";
    giveJinnang(authority, active, [cardId, "横征暴敛"]);
    giveJinnang(authority, responder, ["识破诡计"]);
    setJinnangPiles(authority, ["半路杀出", "略胜一筹"], []);
    placePlayer(authority, active, start.index);
    pinDice(authority, "march", [1]);
    armPhase(authority, { turnPhase: "AwaitingJinnang" });

    const replica = seatReplicaForTest(authority, active);
    const submit = (command: GameCommand) => submitAndFold(authority, replica, active, command);
    const cash = replica.snapshot.players[active].cash;

    submit({ type: "useJinnang", cardId });
    submit({ type: "useJinnang", cardId, targets: [responder] });
    expect(replica.snapshot.turnPhase).toBe("AwaitingReaction");
    expect(replica.snapshot.jinnangDiscard).toEqual([cardId]);
    expect(replica.snapshot.players[active].jinnangHand).toEqual(["横征暴敛"]);
    const negate = submit({
      type: "respondReaction",
      seat: responder,
      use: true,
      cardId: "识破诡计",
    });
    expect(negate).toContainEqual(expect.objectContaining({ kind: "jinnangVoided", cardId }));
    expect(replica.snapshot.turnPhase).toBe("AwaitingJinnang");
    expect(replica.snapshot.jinnangDiscard).toEqual([cardId, "识破诡计"]);

    submit({ type: "useJinnang", cardId: "横征暴敛" });
    expect(replica.snapshot.players[active].cash).toBe(cash + 20);
    expect(replica.snapshot.turnPhase).toBe("Roll");
    submit({ type: "rollAndMove" });
    const end = submit({ type: "endDecision" });
    expect(end.filter((event) => event.kind === "turnStarted")).toMatchObject([
      { seat: responder, round: 1, turn: 2 },
    ]);
    expect(replica.snapshot).toMatchObject({
      activeIndex: responder,
      round: 1,
      turnNumber: 2,
      turnPhase: "Roll",
    });
    expect(replica.snapshot.players[responder].jinnangHandCount).toBe(2);
  });

  it("反识破之后还有可应答者时，存档续答在链终才公布恢复并发银", () => {
    const seats = ["魏", "蜀", "吴", "汉"].map((guohao) => ({
      name: guohao,
      guohao,
      isBot: false,
    }));
    let authority = makeEngine(7, seats);
    armPhase(authority, { phase: "Playing", activeIndex: 0, turnPhase: "AwaitingJinnang" });
    giveJinnang(authority, 0, ["横征暴敛", "识破诡计"]);
    giveJinnang(authority, 1, ["识破诡计", "识破诡计"]);
    for (const seat of [2, 3]) giveJinnang(authority, seat, ["识破诡计"]);
    const replica = seatReplicaForTest(authority, 0);
    const submit = (command: GameCommand) => submitAndFold(authority, replica, 0, command);
    const counter = (seat: number) =>
      submit({
        type: "respondReaction",
        seat,
        use: true,
        cardId: "识破诡计",
      });
    const decline = (seat: number) => submit({ type: "respondReaction", seat, use: false });

    submit({ type: "useJinnang", cardId: "横征暴敛" });
    counter(1);
    decline(2);
    decline(3);
    const beforeLast = counter(0);
    expect(authority.pendingReaction?.view).toMatchObject({ userSeat: 0, queriedBySeat: [1] });
    expect(beforeLast.map(({ kind }) => kind)).not.toContain("jinnangRestored");
    expect(replica.snapshot.players.map(({ cash }) => cash)).toEqual([10000, 10000, 10000, 10000]);

    const saved = JSON.parse(JSON.stringify(authority.snapshot()));
    authority = makeEngine(7, seats);
    authority.restoreFromSnapshot(saved);
    const result = decline(1);
    const firstCash = result.findIndex(({ kind }) => kind === "cashChanged");
    expect(result.slice(firstCash - 2, firstCash)).toMatchObject([
      { kind: "reactionAnswered", seat: null, spentCards: [] },
      { kind: "jinnangRestored", cardId: "横征暴敛", seat: 0 },
    ]);
    expect(replica.snapshot.players.map(({ cash }) => cash)).toEqual([10060, 9980, 9980, 9980]);
    expect(replica.snapshot.players.map(({ cash }) => cash)).toEqual(
      authority.players.map(({ cash }) => cash),
    );
  });
});

describe("座位副本从权威事件推进抉择与资产", () => {
  it("落入敌城只收到事件批，交涉选项转给城主", () => {
    const authority = makeEngine(7);
    armPhase(authority, { phase: "Playing", activeIndex: 0, turnPhase: "Roll" });
    const [start, city] = unownedRoute(authority, 2);
    placePlayer(authority, 0, start.index);
    grantProperty(authority, 1, city.propertyId, 1);
    giveTreasure(authority, 1, [{ ...TREASURES[0], id: "edict-0" }]);
    pinDice(authority, "march", [1]);
    const replicas = [0, 1].map((seat) => seatReplicaForTest(authority, seat));
    authority.submitCommand({ type: "rollAndMove" });
    const views = replicas.map((replica, seat) => {
      applySeatEventsForTest(replica, authority, seat);
      return replica.snapshot;
    });
    expect(views[0]).toMatchObject({
      turnPhase: "AwaitingTreasureOwner",
      decisionOwner: 1,
      choices: [],
    });
    expect(views[1].choices.map((option) => option.id)).toEqual(["fair", "premium", "decline"]);
    for (const view of views) {
      expect(view.players[0].position).toBe(city.index);
      expect(view).toMatchObject({
        lastLandOutcome: { kind: "TreasureTrade", propertyId: city.propertyId },
        treasureVisitor: { propertyId: city.propertyId, ownerIdx: 1 },
      });
    }
  });

  it.each([
    { roll: 1, arrival: "marchArrived" },
    { roll: 3, arrival: "capitalHalt" },
  ])("都城 $arrival 回城清榜并重开交涉，权威与座位副本同值", ({ roll, arrival }) => {
    const authority = makeEngine(7);
    finishSetupLeavingCitiesUnowned(authority);
    const attacker = authority.activeIndex;
    const owner = 1 - attacker;
    const { capitalIndex } = authority.players[owner];
    const { propertyId } = MAP.board.at(capitalIndex);
    const beforeCapital = MAP.board.at(capitalIndex - 1).index;
    const afterCapital = MAP.board.next(capitalIndex);
    giveJinnang(authority, attacker, ["投石"]);
    giveJinnang(authority, owner, []);
    giveTreasure(authority, owner, [createTreasureDeck()[0]]);
    grantProperty(authority, owner, MAP.board.at(afterCapital).propertyId, 1);
    setDefense(authority, owner, propertyId, 2);
    armPhase(authority, { turnPhase: "AwaitingJinnang" });
    const replicas = [0, 1].map((seat) => seatReplicaForTest(authority, seat));
    const submit = (command: GameCommand) => {
      expect(authority.submitCommand(command)).toBeUndefined();
      replicas.forEach((replica, seat) => applySeatEventsForTest(replica, authority, seat));
      return authority.gameEvents;
    };
    const breachRanking = [{ seat: attacker, damage: 2 }];
    const expectCapital = (defense: number, damageRanking: typeof breachRanking) => {
      for (const snapshot of [
        authority.snapshot(),
        ...replicas.map((replica) => replica.snapshot),
      ]) {
        expect(readSeatBoard(snapshot.players, MAP).cities[capitalIndex]).toMatchObject({
          capital: { seat: owner },
          owner: { seat: owner, level: 1, defense, damageRanking },
        });
      }
    };

    submit({ type: "useJinnang", cardId: "投石" });
    submit({ type: "useJinnang", cardId: "投石", targets: [capitalIndex] });
    expect(authority.players[owner].position).toBe(capitalIndex);
    expectCapital(0, breachRanking);

    armPhase(authority, { turnPhase: "Roll", activeIndex: owner });
    pinDice(authority, "march", [1]);
    submit({ type: "rollAndMove" });
    expect(authority.players[owner].position).toBe(afterCapital);
    expectCapital(0, breachRanking);

    armPhase(authority, { turnPhase: "Roll", activeIndex: owner });
    placePlayer(authority, owner, beforeCapital);
    pinDice(authority, "march", [roll]);
    const events = submit({ type: "rollAndMove" });
    expectCapital(40, []);
    expect(events).toContainEqual(
      expect.objectContaining({ kind: "cashChanged", seat: owner, reason: "supply", delta: 1_000 }),
    );
    expect(
      events
        .filter(
          (event) =>
            event.seat === owner &&
            (event.kind === arrival ||
              event.kind === "propertyDefenseRestored" ||
              event.kind === "jinnangDrawn" ||
              (event.kind === "cashChanged" && event.reason === "supply") ||
              event.kind === "turnEnded"),
        )
        .map(({ kind }) => kind),
    ).toEqual([arrival, "propertyDefenseRestored", "cashChanged", "turnEnded"]);
    for (const { snapshot } of replicas) {
      expect(snapshot.players[owner].position).toBe(capitalIndex);
    }

    armPhase(authority, { turnPhase: "Roll", activeIndex: attacker });
    placePlayer(authority, attacker, beforeCapital);
    pinDice(authority, "march", [1]);
    submit({ type: "rollAndMove" });
    expect(replicas[owner].snapshot).toMatchObject({
      treasureVisitor: { propertyId, ownerIdx: owner },
      turnPhase: "AwaitingTreasureOwner",
    });
    expect(replicas[owner].snapshot.choices.map(({ id }) => id)).toEqual([
      "fair",
      "premium",
      "decline",
    ]);
  });

  it("2 级都城必停补给达成终局，事件副本和权威存档保留补给结果", () => {
    const authority = makeEngine(7);
    finishSetupLeavingCitiesUnowned(authority);
    const seat = authority.activeIndex;
    const { capitalIndex } = authority.activePlayer;
    const cash = authority.targetNetWorth - 500;
    const { propertyId } = MAP.board.at(capitalIndex);
    grantProperty(authority, seat, propertyId, 2);
    setDefense(authority, seat, propertyId, 17);
    armPhase(authority, { turnPhase: "Roll" });
    placePlayer(
      authority,
      seat,
      (capitalIndex - 1 + authority.board.count) % authority.board.count,
    );
    setCash(authority, seat, cash);
    pinDice(authority, "march", [3]);
    const replica = seatReplicaForTest(authority, seat);
    for (const { players } of [authority.snapshot(), replica.snapshot]) {
      expect(readSeatBoard(players, MAP).cities[capitalIndex].owner).toMatchObject({
        level: 2,
        currentIncome: 1_200,
      });
    }

    const events = submitAndFold(authority, replica, seat, { type: "rollAndMove" });
    expect(events.find((event) => event.kind === "capitalHalt")).toMatchObject({
      seat,
      tileIndex: capitalIndex,
      path: { landIndex: capitalIndex },
    });
    expect(replica.snapshot.players[seat]).toMatchObject({
      position: capitalIndex,
      cash: cash + 1_200,
      properties: [{ propertyId, level: 2, defense: 17 }],
    });
    const outcome = {
      kind: "OwnProperty",
      propertyId: null,
      amount: null,
      resupply: 1_200,
    } as const;
    expect(replica.snapshot).toMatchObject({
      phase: "GameOver",
      pendingLand: null,
      lastLandOutcome: outcome,
    });

    const saved: GameSnapshot = JSON.parse(JSON.stringify(authority.snapshot()));
    const restored = makeEngine(7);
    restored.restoreFromSnapshot(saved);
    expect(restored.snapshot().lastLandOutcome).toEqual(outcome);
  });

  it("银行债清偿后轮到下一席，摸两张途中洗回弃牌，其他座位只见张数", () => {
    const e = makeEngine(7);
    finishSetupLeavingCitiesUnowned(e, "prop-jinyang");
    const debtor = e.activeIndex;
    const nextSeat = 1 - debtor;
    giveJinnang(e, nextSeat, []);
    setJinnangPiles(e, ["半路杀出"], ["识破诡计"]);
    grantProperty(e, debtor, "prop-jinyang", 1); // 关中晋阳 1 级变卖价 750
    setCash(e, debtor, 50);
    e.payOrLiquidate(e.activePlayer, null, 400);
    const replica = seatReplicaForTest(e, nextSeat);
    const otherReplica = seatReplicaForTest(e, debtor);
    const command: GameCommand = {
      type: "confirmBankruptcySettle",
      assets: [{ kind: "property", id: "prop-jinyang" }],
    };
    expect(e.submitCommand(JSON.parse(JSON.stringify(command)))).toBeUndefined();
    for (const [viewer, copy] of [
      [nextSeat, replica],
      [debtor, otherReplica],
    ] as const) {
      applySeatEventsForTest(copy, e, viewer);
    }

    expect(e.players[debtor].cash).toBe(400);
    expect(replica.snapshot.players[debtor].cash).toBe(400);
    expect(e.pendingDebt).toBeNull();
    expect(replica.snapshot.pendingDebt).toBeNull();
    expect(e.activeIndex).toBe(nextSeat);
    expect(replica.snapshot.activeIndex).toBe(nextSeat);
    expect(e.turnPhase).toBe("Roll");
    expect(replica.snapshot.turnPhase).toBe("Roll");
    for (const state of [e, replica.snapshot]) {
      expect(state.players[nextSeat]).toMatchObject({
        jinnangHand: ["半路杀出", "识破诡计"],
        jinnangHandCount: 2,
      });
      expect(state.jinnangDeckCount).toBe(0);
      expect(state.jinnangDiscard).toEqual([]);
    }
    expect(otherReplica.snapshot.players[nextSeat]).toMatchObject({
      jinnangHand: [],
      jinnangHandCount: 2,
    });
    expect(otherReplica.snapshot.jinnangDeckCount).toBe(0);
    expect(otherReplica.snapshot.jinnangDiscard).toEqual([]);
    expect(otherReplica.snapshot.turnNumber).toBe(e.turnNumber);
    const recovered = seatReplicaForTest(e, debtor);
    const base = { seat: nextSeat, round: e.round, turn: e.turnNumber };
    expect(
      otherReplica.snapshot.events.filter((event) => event.kind.startsWith("jinnang")),
    ).toEqual([
      { kind: "jinnangReshuffled", count: 1, ...base },
      { kind: "jinnangDrawn", origin: "turn", count: 2, ...base },
    ]);
    expect(recovered.snapshot.players[nextSeat]).toMatchObject({
      jinnangHand: [],
      jinnangHandCount: 2,
    });
  });

  it("兵粮寸断随事件批和快照保存，只跳过目标下一实际回合的摸牌", () => {
    const e = makeEngine(7);
    finishSetup(e);
    const active = e.activeIndex;
    const target = 1 - active;
    giveJinnang(e, active, ["兵粮寸断"]);
    giveJinnang(e, target, ["急行令"]);
    setJinnangPiles(e, ["临阵磨枪", "横征暴敛", "兵粮寸断", "半路杀出"], []);
    armPhase(e, { turnPhase: "AwaitingJinnang" });
    const replica = seatReplicaForTest(e, active);
    submitAndFold(e, replica, active, { type: "useJinnang", cardId: "兵粮寸断" });
    submitAndFold(e, replica, active, {
      type: "useJinnang",
      cardId: "兵粮寸断",
      targets: [target],
    });
    expect(replica.snapshot.players[target].skipNextDraw).toBe(true);

    const restored = makeEngine(7);
    restored.restoreFromSnapshot(JSON.parse(JSON.stringify(e.snapshot())));
    const finishTurn = () => {
      armPhase(restored, { turnPhase: "AwaitingDecision" });
      return submitAndFold(restored, replica, active, { type: "endDecision" });
    };
    const first = finishTurn();
    expect(
      first.filter((ev) => ev.kind === "turnDrawSkipped" || ev.kind === "turnStarted"),
    ).toMatchObject([
      { kind: "turnStarted", seat: target, turn: 2 },
      { kind: "turnDrawSkipped", seat: target, turn: 2 },
    ]);
    expect(first.some((ev) => ev.kind === "jinnangDrawn")).toBe(false);
    expect(replica.snapshot.players[target]).toMatchObject({
      skipNextDraw: false,
      jinnangHandCount: 1,
    });
    expect(replica.snapshot.jinnangDeckCount).toBe(4);
    expect(restored.matchStatistics.seats[target].cards).toMatchObject({ missedDraw: 1, drawn: 0 });
    expect(replica.snapshot.activeIndex).toBe(target);
    expect(replica.snapshot.turnPhase).toBe("AwaitingJinnang");

    finishTurn();
    answerRoundSkillDraft(restored, (cmd) => {
      submitAndFold(restored, replica, active, cmd);
    });
    submitAndFold(restored, replica, active, { type: "useJinnang", cardId: "兵粮寸断" });
    expect(replica.snapshot.choices.find((o) => o.targetSeat === target)?.available).toBe(true);
    submitAndFold(restored, replica, active, { type: "useJinnang", cardId: null });
    const second = finishTurn();
    expect(second).toContainEqual(
      expect.objectContaining({
        kind: "jinnangDrawn",
        seat: target,
        count: 2,
      }),
    );
    expect(replica.snapshot.players[target].jinnangHandCount).toBe(3);
    expect(restored.matchStatistics.seats[target].cards).toMatchObject({ missedDraw: 1, drawn: 2 });
  });

  it("批量清偿出售同款珍宝，事件只移出实际变卖的实例", () => {
    const e = makeEngine(7);
    finishSetup(e);
    const seat = e.activeIndex;
    const [a, b, kept] = createTreasureDeck().filter((t) => t.name === "小斛");
    giveTreasure(e, seat, [a, b, kept]);
    setCash(e, seat, 0);
    e.payOrLiquidate(e.activePlayer, null, 400);
    const replica = seatReplicaForTest(e, e.activeIndex);
    e.submitCommand({
      type: "confirmBankruptcySettle",
      assets: [
        { kind: "treasure", id: a.id },
        { kind: "treasure", id: b.id },
      ],
    });
    applySeatEventsForTest(replica, e, seat);

    expect(e.players[seat].treasures).toHaveLength(1);
    expect(replica.snapshot.players[seat].treasures.map((t) => t.id)).toEqual([kept.id]);
  });

  it("交涉直付的事件从卖家移出成交的同款珍宝实例", () => {
    const e = makeEngine(7);
    finishSetupLeavingCitiesUnowned(e, "prop-jinyang");
    const buyer = e.activeIndex;
    const seller = 1 - buyer;
    const [offered, kept] = createTreasureDeck().filter((t) => t.name === "小斛");
    giveTreasure(e, seller, [kept, offered]);
    grantProperty(e, seller, "prop-jinyang", 1);
    setCash(e, buyer, 200);
    armVisitor(e, "prop-jinyang", seller);
    armPhase(e, { turnPhase: "AwaitingTreasureOwner" });
    const replica = seatReplicaForTest(e, buyer);
    const events = submitAndFold(e, replica, buyer, {
      type: "resolveTreasureOwner",
      action: { type: "fair", treasureId: offered.id },
    });

    expect(events.find(({ kind }) => kind === "treasureTraded")).toMatchObject({
      treasureId: offered.id,
      price: 200,
      fromReserve: false,
    });
    expect(replica.snapshot.players[seller].treasures.map(({ id }) => id)).toEqual([kept.id]);
    expect(replica.snapshot.players[buyer].treasures.map(({ id }) => id)).toEqual([offered.id]);
    expect(replica.snapshot.players[buyer].cash).toBe(0);
    expect(
      replica.snapshot.players[seller].properties.find(
        ({ propertyId }) => propertyId === "prop-jinyang",
      ),
    ).toMatchObject({ level: 2, defense: 30 });
  });
});

describe("折叠投影器 · 城池族", () => {
  it("火攻命中零防都城时公开零实扣，双方不交割，发动者能继续出牌", () => {
    const engine = makeEngine(7);
    finishSetupLeavingCitiesUnowned(engine);
    const tile = engine.players[1].capitalIndex;
    const { propertyId } = engine.board.at(tile);
    armPhase(engine, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
    placePlayer(engine, 0, tile);
    setDefense(engine, 1, propertyId, 0);
    engine.gainSkill(0, "huogong");
    giveJinnang(engine, 0, ["临阵磨枪"]);
    const cash = engine.players.map((player) => player.cash);
    const replica = seatReplicaForTest(engine, 0);
    const submit = (command: GameCommand) =>
      submitAndFold(engine, replica, 0, JSON.parse(JSON.stringify(command)));
    const skill = { type: "useSkill", skillId: "huogong" } as const;
    submit(skill);
    submit({ ...skill, targets: [tile] });

    const { events } = replica.snapshot;
    expect(events).toMatchObject([
      { kind: "skillActivated", skillId: "huogong", targetTileIndex: tile },
      {
        kind: "propertyDamaged",
        origin: "fireBlast",
        propertyId,
        previousDefense: 0,
        defenseLoss: 0,
        shieldLoss: 0,
        impact: null,
      },
      { kind: "jinnangPhaseResumed", turnPhase: "AwaitingJinnang" },
    ]);
    // 即使副本显示零防，也必须由这一次命中的回执结清原牌。
    const missing = events.filter(({ kind }) => kind !== "propertyDamaged");
    expect(() => extractBatchEvents(fxView(replica), missing)).toThrow(
      "攻城缺少城损或作废判词：huogong",
    );
    for (const view of [engine, replica.snapshot]) {
      expect(view.pendingDebt).toBeNull();
      expect(view.turnPhase).toBe("AwaitingJinnang");
      expect(view.players.map((player) => player.cash)).toEqual(cash);
      expect(view.players[1].properties).toMatchObject([
        { propertyId, level: 1, defense: 0, burning: null, damageRanking: [] },
      ]);
    }
    submit({ type: "useJinnang", cardId: "临阵磨枪" });
    expect(replica.snapshot.cityDamageBonus).toBe(1);
  });

  it("布防只选全图有防御值的己城，非法提交保牌，两张布防叠到 12", () => {
    const authority = makeEngine(7);
    const own = MAP.board.at(1);
    const enemy = MAP.board.at(2);
    finishSetupLeavingCitiesUnowned(authority, own.propertyId, enemy.propertyId);
    const seat = authority.activeIndex;
    const enemySeat = 1 - seat;
    const capital = MAP.board.at(authority.players[seat].capitalIndex);
    armPhase(authority, { turnPhase: "AwaitingJinnang" });
    placePlayer(authority, seat, 12);
    grantProperty(authority, seat, own.propertyId, 3);
    grantProperty(authority, enemySeat, enemy.propertyId, 1);
    setDefense(authority, seat, capital.propertyId, 0);
    giveJinnang(authority, seat, ["布防", "布防"]);
    giveJinnang(authority, enemySeat, ["识破诡计"]);
    const replica = seatReplicaForTest(authority, seat);
    const submit = (command: GameCommand) =>
      submitAndFold(authority, replica, seat, JSON.parse(JSON.stringify(command)));
    const choose = { type: "useJinnang", cardId: "布防", handIndex: 0 } as const;

    submit(choose);
    expect(
      replica.snapshot.choices.flatMap(({ targetTileIndex }) =>
        targetTileIndex === undefined ? [] : [targetTileIndex],
      ),
    ).toEqual([own.index]);
    for (const invalid of [enemy.index, capital.index]) {
      expect(authority.submitCommand({ ...choose, targets: [invalid] })).toBe("所选目标不可用");
      expect(authority.gameEvents).toEqual([]);
      expect(authority.players[seat].jinnangHand).toEqual(["布防", "布防"]);
      expect(authority.pendingJinnang).toEqual({ cardId: "布防", handIndex: 0 });
      expect(authority.log.at(-1)?.warning).toEqual({
        kind: "commandGuard",
        code: "targetUnavailable",
      });
    }

    for (const points of [6, 12]) {
      const events = submit({ ...choose, targets: [own.index] });
      const shield = [{ points, expiresRound: authority.round + 3 }];
      expect(events).toContainEqual(
        expect.objectContaining({
          kind: "propertyShieldChanged",
          seat,
          propertyId: own.propertyId,
          reason: "granted",
          amount: 6,
          shield,
        }),
      );
      for (const view of [replica, seatReplicaForTest(authority, seat)]) {
        expect(view.snapshot.players[seat].properties).toContainEqual(
          expect.objectContaining({ propertyId: own.propertyId, defense: 20, shield }),
        );
        expect(view.snapshot.pendingReaction).toBeNull();
      }
      if (points === 6) submit(choose);
    }
    expect(replica.snapshot.players[seat].jinnangHand).toEqual([]);
  });

  it.each([
    {
      cardId: "投石",
      shield: 3,
      defense: 20,
      shieldLoss: 3,
      defenseLoss: 0,
      impact: null,
      rank: 3,
      award: 0,
    },
    {
      cardId: "冲车",
      shield: 0,
      defense: 17,
      shieldLoss: 6,
      defenseLoss: 3,
      impact: "hit",
      rank: 9,
      award: 15,
    },
  ])("$cardId 从 20 防御和 6 护盾扣除实际损失，按扣防发银", (example) => {
    const authority = makeEngine(7);
    const city = MAP.board.at(1);
    armPhase(authority, { phase: "Playing", activeIndex: 0, turnPhase: "AwaitingJinnang" });
    grantProperty(authority, 0, city.propertyId, 3);
    giveJinnang(authority, 0, ["布防"]);
    giveJinnang(authority, 1, [example.cardId]);
    placePlayer(authority, 1, 2);
    authority.submitCommand({ type: "useJinnang", cardId: "布防" });
    authority.submitCommand({ type: "useJinnang", cardId: "布防", targets: [city.index] });
    armPhase(authority, { turnPhase: "AwaitingDecision" });
    authority.submitCommand({ type: "endDecision" });
    expect(authority.activeIndex).toBe(1);

    const restored = makeEngine(7);
    restored.restoreFromSnapshot(JSON.parse(JSON.stringify(authority.snapshot())));
    const replica = seatReplicaForTest(restored, 1);
    const cash = replica.snapshot.players[1].cash;
    const use = { type: "useJinnang", cardId: example.cardId } as const;
    submitAndFold(restored, replica, 1, use);
    const events = submitAndFold(restored, replica, 1, { ...use, targets: [city.index] });
    const damageRanking = [{ seat: 1, damage: example.rank }];
    const shield = example.shield === 0 ? null : [{ points: example.shield, expiresRound: 4 }];
    expect(events).toContainEqual(
      expect.objectContaining({
        kind: "propertyDamaged",
        propertyId: city.propertyId,
        previousDefense: 20,
        defense: example.defense,
        shieldLoss: example.shieldLoss,
        defenseLoss: example.defenseLoss,
        impact: example.impact,
        shield,
        damageRanking,
      }),
    );
    expect(events.filter((event) => event.kind === "cashChanged")).toMatchObject(
      example.award === 0 ? [] : [{ seat: 1, delta: 15, reason: "city-damage" }],
    );
    expect(
      restored.log.filter(({ detail }) => detail.startsWith("cityDamageReward ")),
    ).toMatchObject(
      example.award === 0
        ? []
        : [{ brief: expect.stringContaining(`「${city.name}」实扣 3 点防御值，得即时奖励 15 两`) }],
    );
    for (const { snapshot } of [replica, seatReplicaForTest(restored, 1)]) {
      const [holding] = snapshot.players[0].properties;
      expect(holding).toMatchObject({ defense: example.defense, damageRanking });
      expect(holding.shield).toEqual(shield === null ? undefined : shield);
      expect(snapshot.players[1].cash).toBe(cash + example.award);
      const visibleOwner = readSeatBoard(snapshot.players, MAP).cities[city.index].owner;
      expect(visibleOwner).toMatchObject({
        seat: 0,
        defense: example.defense,
        fullDefense: 20,
        damageRanking,
      });
      expect(visibleOwner?.shield).toEqual(holding.shield);
    }
    expect(restored.matchStatistics.seats[0].city).toMatchObject({
      blocked: example.shieldLoss,
      taken: example.defenseLoss,
    });
    expect(restored.matchStatistics.seats[1].city.dealt).toBe(example.defenseLoss);
  });

  it("只拆盾的诸侯依伤害榜接城并参与分池，攻陷一击单独得赏", () => {
    const seats = ["魏", "蜀", "吴"].map((guohao) => ({ name: guohao, guohao, isBot: false }));
    const e = makeEngine(7, seats);
    const [city, attacker] = unownedRoute(
      e,
      2,
      ([tile]) => e.catalog.get(tile.propertyId)!.tier === "县",
    );
    armPhase(e, { phase: "Playing", activeIndex: 0, turnPhase: "AwaitingJinnang" });
    grantProperty(e, 0, city.propertyId, 1);
    setDefense(e, 0, city.propertyId, 4);
    giveJinnang(e, 0, ["布防"]);
    giveJinnang(e, 1, ["投石", "投石"]);
    giveJinnang(e, 2, ["冲车"]);
    setJinnangPiles(e, ["识破诡计", "略胜一筹", "半路杀出", "半路杀出"], []);
    placePlayer(e, 2, attacker.index);
    const replica = seatReplicaForTest(e, 2);
    const submit = (command: GameCommand) => submitAndFold(e, replica, 2, command);
    function cast(cardId: string) {
      submit({ type: "useJinnang", cardId });
      return submit({ type: "useJinnang", cardId, targets: [city.index] });
    }
    function finishTurn() {
      armPhase(e, { turnPhase: "AwaitingDecision" });
      submit({ type: "endDecision" });
    }

    cast("布防");
    finishTurn();
    cast("投石");
    cast("投石");
    expect(replica.snapshot.players[1].cash).toBe(10000);
    finishTurn();
    const events = cast("冲车");

    expect(events.find(({ kind }) => kind === "propertyDamaged")).toMatchObject({
      defenseLoss: 4,
      shieldLoss: 0,
      impact: "conquest",
      damageRanking: [
        { seat: 1, damage: 6 },
        { seat: 2, damage: 4 },
      ],
    });
    expect(events.filter(({ kind }) => kind === "cashChanged")).toMatchObject([
      { seat: 2, delta: 20, reason: "city-damage" },
      { seat: 2, delta: 75, reason: "city-conquest" },
      { seat: 2, delta: 60, reason: "city-conquest-pool" },
      { seat: 1, delta: 90, reason: "city-conquest-pool" },
    ]);
    for (const { snapshot } of [replica, seatReplicaForTest(e, 2)]) {
      expect(snapshot.players.map(({ cash }) => cash)).toEqual([10000, 10090, 10155]);
      expect(snapshot.players[0].properties).toEqual([]);
      expect(snapshot.players[1].properties).toMatchObject([
        { propertyId: city.propertyId, level: 1, defense: 40, damageRanking: [] },
      ]);
      expect(snapshot.players[1].properties[0].shield).toBeUndefined();
      expect(snapshot).toMatchObject({ activeIndex: 2, turnPhase: "Roll", decisionOwner: 2 });
    }
  });

  it("首轮布防经过额外回合和重连，第四轮轮到城主时两城同时到期", () => {
    const seats = ["魏", "蜀", "吴"].map((guohao) => ({ name: guohao, guohao, isBot: false }));
    const e = makeEngine(7, seats);
    const owner = 1;
    const cities = [MAP.board.at(1), MAP.board.at(2)];
    armPhase(e, { phase: "Playing", activeIndex: owner, turnPhase: "AwaitingJinnang" });
    giveJinnang(e, owner, ["布防", "布防", "挟天子以令诸侯"]);
    for (const { propertyId, index } of cities) {
      grantProperty(e, owner, propertyId, 1);
      setDefense(e, owner, propertyId, 1);
      e.submitCommand({ type: "useJinnang", cardId: "布防" });
      e.submitCommand({ type: "useJinnang", cardId: "布防", targets: [index] });
    }
    placePlayer(e, owner, 1);
    placePlayer(e, 2, 2);
    e.submitCommand({ type: "useJinnang", cardId: "挟天子以令诸侯" });
    armPhase(e, { turnPhase: "AwaitingDecision" });
    e.submitCommand({ type: "endDecision" });
    expect(e.snapshot()).toMatchObject({ round: 1, activeIndex: owner });

    const authority = makeEngine(7, seats);
    authority.restoreFromSnapshot(JSON.parse(JSON.stringify(e.snapshot())));
    const replica = seatReplicaForTest(authority, owner);
    const submit = (command: GameCommand) => submitAndFold(authority, replica, owner, command);
    function finishTurn() {
      armPhase(authority, { turnPhase: "AwaitingDecision" });
      const events = submit({ type: "endDecision" });
      return authority.turnPhase === "AwaitingRoundSkillDraft"
        ? [...events, ...answerRoundSkillDraft(authority, submit)]
        : events;
    }
    function shields() {
      return replica.snapshot.players[owner].properties.map(({ shield }) => shield);
    }
    const protectedCities = cities.map(() => [{ points: 6, expiresRound: 4 }]);
    expect(shields()).toEqual(protectedCities);
    finishTurn();
    expect(replica.snapshot.activeIndex).toBe(2);
    for (const round of [2, 3]) {
      finishTurn();
      finishTurn();
      expect(replica.snapshot).toMatchObject({ round, activeIndex: owner });
      expect(shields()).toEqual(protectedCities);
      finishTurn();
    }
    finishTurn();
    expect(replica.snapshot).toMatchObject({ round: 4, activeIndex: 0 });
    expect(shields()).toEqual(protectedCities);

    const events = finishTurn();
    expect(events.filter(({ seat }) => seat === owner).slice(0, 3)).toMatchObject([
      {
        kind: "propertyShieldChanged",
        propertyId: cities[0].propertyId,
        reason: "expired",
        shield: null,
        amount: 6,
      },
      {
        kind: "propertyShieldChanged",
        propertyId: cities[1].propertyId,
        reason: "expired",
        shield: null,
        amount: 6,
      },
      { kind: "turnStarted" },
    ]);
    expect(shields()).toEqual([undefined, undefined]);
    expect(seatReplicaForTest(authority, owner).snapshot.players[owner].properties).toEqual(
      replica.snapshot.players[owner].properties,
    );
    expect(authority.submitCommand({ type: "endDecision" })).toBe(
      "阶段不符（需要 AwaitingDecision，当前 AwaitingJinnang）",
    );
    expect(authority.gameEvents).toEqual([]);
  });

  it.each([
    { cardId: "投石", old: 3, recent: 6 },
    { cardId: "冲车", old: 0, recent: 3 },
  ])("跨轮布防后「$cardId」先扣旧盾，重连后按批到期", ({ cardId, old, recent }) => {
    const game = makeEngine(7);
    const city = MAP.board.at(1);
    grantProperty(game, 1, city.propertyId, 1);
    placePlayer(game, 0, 0);
    for (const round of [1, 2]) {
      armPhase(game, { phase: "Playing", round, activeIndex: 1, turnPhase: "AwaitingJinnang" });
      giveJinnang(game, 1, ["布防"]);
      expect(game.submitCommand({ type: "useJinnang", cardId: "布防" })).toBeUndefined();
      expect(
        game.submitCommand({ type: "useJinnang", cardId: "布防", targets: [city.index] }),
      ).toBeUndefined();
    }
    armPhase(game, { round: 3, activeIndex: 0, turnPhase: "AwaitingJinnang" });
    giveJinnang(game, 0, [cardId]);
    expect(game.submitCommand({ type: "useJinnang", cardId })).toBeUndefined();
    expect(
      game.submitCommand({ type: "useJinnang", cardId, targets: [city.index] }),
    ).toBeUndefined();

    const authority = makeEngine(7);
    authority.restoreFromSnapshot(JSON.parse(JSON.stringify(game.snapshot())));
    const replica = seatReplicaForTest(authority, 0);
    const shield = () => replica.snapshot.players[1].properties[0].shield;
    const newer = { points: recent, expiresRound: 5 };
    expect(shield()).toEqual(old === 0 ? [newer] : [{ points: old, expiresRound: 4 }, newer]);
    function startOwnerTurn(round: number) {
      armPhase(authority, { round, activeIndex: 0, turnPhase: "AwaitingDecision" });
      return submitAndFold(authority, replica, 0, { type: "endDecision" }).filter(
        ({ kind }) => kind === "propertyShieldChanged",
      );
    }
    expect(startOwnerTurn(4)).toMatchObject(
      old === 0 ? [] : [{ reason: "expired", amount: old, shield: [newer] }],
    );
    expect(shield()).toEqual([newer]);
    expect(seatReplicaForTest(authority, 1).snapshot.players[1].properties[0].shield).toEqual([
      newer,
    ]);
    expect(startOwnerTurn(5)).toMatchObject([{ reason: "expired", amount: recent, shield: null }]);
    expect(shield()).toBeUndefined();
  });

  it("临阵磨枪叠加影响火烧连营波及的各城，全被护盾吸收仍点燃并记榜", () => {
    const e = makeEngine(7);
    armPhase(e, { phase: "Playing", activeIndex: 1, turnPhase: "AwaitingJinnang" });
    const own = MAP.board.at(1);
    const other = MAP.board.at(2);
    grantProperty(e, 0, own.propertyId, 1);
    grantProperty(e, 1, other.propertyId, 1);
    giveJinnang(e, 0, ["临阵磨枪", "临阵磨枪", "火烧连营"]);
    giveJinnang(e, 1, ["布防", "识破诡计"]);
    const replica = seatReplicaForTest(e, 1);
    const submit = (command: GameCommand) => submitAndFold(e, replica, 1, command);

    submit({ type: "useJinnang", cardId: "布防" });
    const announced = submit({ type: "useJinnang", cardId: "布防", targets: [other.index] });
    expect(announced.find(({ kind }) => kind === "jinnangAnnounced")).toMatchObject({
      targetSeats: [1],
      targetTiles: [other.index],
    });
    expect(replica.snapshot.pendingReaction).toBeNull();
    armPhase(e, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
    submit({ type: "useJinnang", cardId: "临阵磨枪" });
    submit({ type: "useJinnang", cardId: "临阵磨枪" });

    for (const { snapshot } of [replica, seatReplicaForTest(e, 1)]) {
      expect(snapshot.cityDamageBonus).toBe(2);
      expect(snapshot.players[1].properties[0].shield).toEqual([{ points: 6, expiresRound: 4 }]);
    }

    submit({ type: "useJinnang", cardId: "火烧连营" });
    submit({ type: "useJinnang", cardId: "火烧连营", targets: [own.index] });
    submit({ type: "respondReaction", seat: 1, use: false });

    const { players, cityDamageBonus } = replica.snapshot;
    expect(cityDamageBonus).toBe(2);
    expect(players[0]).toMatchObject({
      cash: 10000,
      properties: [{ defense: 35, damageRanking: [] }],
    });
    expect(players[1].properties).toMatchObject([
      {
        propertyId: other.propertyId,
        defense: 40,
        shield: [{ points: 1, expiresRound: 4 }],
        burning: { sourceSeat: 0, marks: 3, progress: 0 },
        damageRanking: [{ seat: 0, damage: 5 }],
      },
    ]);
    expect(players.map(({ properties }) => properties)).toEqual(
      e.players.map(({ properties }) => properties.map(holdingRecordOf)),
    );
  });

  it("火烧连营对不同购入价的敌城逐城扣防发银，事件批同步伤害和到账金额", () => {
    const e = makeEngine(7);
    armPhase(e, { phase: "Playing", activeIndex: 0, turnPhase: "AwaitingJinnang" });
    const [county, prefecture] = unownedRoute(
      e,
      3,
      ([first, second]) =>
        e.catalog.get(first.propertyId)!.tier === "县" &&
        e.catalog.get(second.propertyId)!.tier === "郡",
    );
    for (const { propertyId } of [county, prefecture]) {
      grantProperty(e, 1, propertyId, 3);
      setDefense(e, 1, propertyId, 1);
    }
    placePlayer(e, 0, county.index);
    giveJinnang(e, 0, ["火烧连营"]);
    e.submitCommand({ type: "useJinnang", cardId: "火烧连营" });
    const replica = seatReplicaForTest(e, 1);
    using dispatchMoment = spyOn(e, "dispatchMoment");

    e.submitCommand({ type: "useJinnang", cardId: "火烧连营", targets: [county.index] });
    const events: GameEvent[] = JSON.parse(JSON.stringify(redactEvents(e.gameEvents, 1)));
    applySeatEventsForTest(replica, e, 1);

    const targetTiles = [county.index, prefecture.index];
    const announcement = events.find(({ kind }) => kind === "jinnangAnnounced");
    expect(announcement).toMatchObject({ cardId: "火烧连营", targetSeats: [1], targetTiles });
    expect(announcement).not.toHaveProperty("handIndex");
    expect(
      extractBatchEvents(fxView(replica), events).find(({ kind }) => kind === "publicCards"),
    ).toMatchObject({ table: { targets: { kind: "city", ids: targetTiles } } });
    const incomplete = events.map((event) => {
      if (event.kind !== "jinnangAnnounced") return event;
      const { targetTiles: _targetTiles, ...withoutCities } = event;
      return withoutCities;
    });
    expect(() => extractBatchEvents(fxView(replica), incomplete)).toThrow("缺少受影响的城格");
    expect(replica.snapshot.pendingReaction).toBeNull();
    expect(events.filter((event) => event.kind === "cashChanged")).toMatchObject([
      { seat: 0, reason: "city-damage", delta: 15 },
      { seat: 0, reason: "city-damage", delta: 15 },
    ]);
    expect(e.players[0].cash).toBe(10030);
    expect(replica.snapshot.players[0].cash).toBe(10030);
    expect(e.players[1].properties).toMatchObject([
      {
        propertyId: county.propertyId,
        level: 2,
        defense: 28,
        damageRanking: [{ seat: 0, damage: 3 }],
      },
      {
        propertyId: prefecture.propertyId,
        level: 2,
        defense: 28,
        damageRanking: [{ seat: 0, damage: 3 }],
      },
    ]);
    expect(replica.snapshot.players[1].properties).toEqual(
      e.players[1].properties.map(holdingRecordOf),
    );
    expect(
      dispatchMoment.mock.calls.filter(([moment]) => moment === "CashGained").map(([, ctx]) => ctx),
    ).toEqual([
      { subject: 0, amount: 15 },
      { subject: 0, amount: 15 },
    ]);
    expect(e.log.filter(({ detail }) => detail.startsWith("cityDamageReward"))).toMatchObject([
      {
        brief: expect.stringContaining(`「${county.name}」实扣 3 点防御值，得即时奖励 15 两`),
        amount: 15,
      },
      {
        brief: expect.stringContaining(`「${prefecture.name}」实扣 3 点防御值，得即时奖励 15 两`),
        amount: 15,
      },
    ]);
    const cues = extractBatchEvents(fxView(replica), events);
    expect(cues.filter((event) => event.kind === "strikeResult")).toMatchObject([
      { group: { rewards: [{ seat: 0, amount: 30, cashAfter: 10030 }] } },
    ]);
    expect(cues.some((event) => event.kind === "cashDelta")).toBe(false);
  });
});

describe("折叠投影器 · 商市收支", () => {
  it.each([
    { seed: 7, direction: "上涨", sign: 1 },
    { seed: 1, direction: "下跌", sign: -1 },
  ])("商市$direction的公开收支与权威一致", ({ seed, sign }) => {
    const e = makeEngine(seed);
    armPhase(e, { phase: "Playing", turnPhase: "AwaitingJinnang", activeIndex: 0 });
    const cashBefore = e.activePlayer.cash;
    const replica = seatReplicaForTest(e, e.activeIndex);

    expect(e.settleMarketSwing()).toBe("settled");
    const delta = e.activePlayer.cash - cashBefore;
    expect(Math.sign(delta)).toBe(sign);
    expect(e.gameEvents).toContainEqual(
      expect.objectContaining({ kind: "cashChanged", reason: "stock", delta }),
    );
    applySeatEventsForTest(replica, e, 0);

    expect(replica.snapshot.players[0].cash).toBe(e.activePlayer.cash);
    expect(replica.snapshot).toMatchObject({
      turnPhase: "AwaitingJinnang",
      pendingLand: null,
      lastLandOutcome: null,
    });
  });
});

describe("折叠投影器 · 锦囊族", () => {
  it("原计加五张识破按实扣顺序公开，折叠与活窗恢复一致", () => {
    const seats = ["魏", "蜀", "吴"].map((guohao) => ({ name: guohao, guohao, isBot: false }));
    const authority = makeEngine(7, seats);
    armPhase(authority, { phase: "Playing", activeIndex: 0, turnPhase: "AwaitingJinnang" });
    giveJinnang(authority, 0, ["横征暴敛", "识破诡计", "识破诡计", "识破诡计"]);
    giveJinnang(authority, 1, ["识破诡计", "识破诡计", "识破诡计"]);
    const replica = seatReplicaForTest(authority, 2);
    const submit = (command: GameCommand) => submitAndFold(authority, replica, 2, command);
    const reply = { type: "respondReaction", use: true, cardId: "识破诡计" } as const;
    const root = submit({ type: "useJinnang", cardId: "横征暴敛", handIndex: 0 }).find(
      (event) => event.kind === "reactionOpened",
    );
    if (root === undefined) throw new Error("根计缺少响应窗");
    for (const seat of [1, 0, 1, 0]) submit({ ...reply, seat, handIndex: 1 });
    const opened = submit({ ...reply, seat: 1, handIndex: 0 }).find(
      (event) => event.kind === "reactionOpened",
    );
    const published = opened?.view;
    expect(published).toMatchObject({
      kind: "jinnang",
      userSeat: 1,
      cardId: "识破诡计",
      queriedBySeat: [],
    });
    if (published?.kind !== "jinnang") throw new Error("第五环缺少锦囊公告");
    expect(published.counter).toEqual({
      rootSeq: root.seq,
      rootCardId: "横征暴敛",
      rootUserSeat: 0,
      negatesRoot: true,
      previous: [1, 0, 1, 0].map((seat) => ({ seat, cardId: "识破诡计" })),
    });
    expect(replica.snapshot.pendingReaction?.view).toEqual(published);

    const active = authority.pendingReaction?.view;
    const saved = authority.snapshot();
    const savedView = saved.pendingReaction?.view;
    if (active?.kind !== "jinnang" || savedView?.kind !== "jinnang")
      throw new Error("第五环缺少权威快照");
    expect(published.counter?.previous[0]).not.toBe(active.counter?.previous[0]);
    expect(savedView.counter?.previous[0]).not.toBe(active.counter?.previous[0]);
    const restored = makeEngine(7, seats);
    restored.restoreFromSnapshot(JSON.parse(JSON.stringify(saved)));
    expect(seatReplicaForTest(restored, 2).snapshot.pendingReaction?.view).toEqual(published);
  });

  it("反识破跨批保留根计范围，最终折叠两座受击城和即时奖励", () => {
    const authority = makeEngine(7);
    armPhase(authority, { phase: "Playing", activeIndex: 0, turnPhase: "AwaitingJinnang" });
    giveJinnang(authority, 0, ["火烧连营", "识破诡计"]);
    giveJinnang(authority, 1, ["识破诡计"]);
    const [first, second] = unownedRoute(authority, 3);
    grantProperty(authority, 1, first.propertyId, 3);
    grantProperty(authority, 1, second.propertyId, 3);
    const replica = seatReplicaForTest(authority, 1);

    function submit(command: GameCommand) {
      submitAndFold(authority, replica, 1, command);
    }

    submit({ type: "useJinnang", cardId: "火烧连营" });
    submit({ type: "useJinnang", cardId: "火烧连营", targets: [first.index] });
    expect(replica.snapshot).not.toHaveProperty("reaction");
    expect(replica.snapshot.pendingReaction?.view).toMatchObject({
      cardId: "火烧连营",
      targets: { kind: "city", ids: [first.index, second.index] },
      queriedBySeat: [1],
    });
    submit({
      type: "respondReaction",
      seat: 1,
      use: true,
      cardId: "识破诡计",
    });
    expect(replica.snapshot.pendingReaction?.view).toMatchObject({
      cardId: "识破诡计",
      targets: { kind: "city", ids: [first.index, second.index] },
      queriedBySeat: [],
      counter: { rootCardId: "火烧连营", rootUserSeat: 0, negatesRoot: true },
    });
    const recovered = seatReplicaForTest(authority, 1);
    expect(recovered.snapshot.pendingReaction).toEqual(replica.snapshot.pendingReaction);
    expect(
      replica.snapshot.events.find((event) => event.kind === "reactionOpened")?.view,
    ).toMatchObject({
      queriedBySeat: [],
    });

    submit({ type: "respondReaction", seat: 0, use: true, cardId: "识破诡计" });
    expect(replica.snapshot.pendingReaction).toBeNull();
    expect(replica.snapshot.players.map((p) => p.jinnangHandCount)).toEqual([0, 0]);
    expect(replica.snapshot.players.map((p) => p.jinnangHand)).toEqual([[], []]);
    expect(replica.snapshot.jinnangDiscard).toEqual(["火烧连营", "识破诡计", "识破诡计"]);
    for (const engine of [authority, replica.snapshot]) {
      expect(engine.players[1].properties).toMatchObject([
        { propertyId: first.propertyId, defense: 17, damageRanking: [{ seat: 0, damage: 3 }] },
        { propertyId: second.propertyId, defense: 17, damageRanking: [{ seat: 0, damage: 3 }] },
      ]);
      expect(engine.players[0].cash).toBe(10030);
    }
  });
});

describe("折叠投影器 · 破产族", () => {
  it("同批完成破产扫账和托管归堆后，下一席仍能购入债主接收的珍宝", () => {
    const e = makeEngine(
      7,
      ["魏", "蜀", "吴"].map((guohao) => ({ name: guohao, guohao, isBot: false })),
    );
    finishSetupLeavingCitiesUnowned(e);
    const [start, { propertyId: city }] = unownedRoute(
      e,
      2,
      ([, tile]) => e.catalog.get(tile.propertyId)!.tier === "县",
    );
    const debtor = e.activeIndex;
    const buyer = (debtor + 1) % 3;
    const seller = (debtor + 2) % 3;
    const [reservedItem, otherItem, inherited] = takeTreasures(e, "小斛", "小斛", "豆袋");
    giveTreasure(e, debtor, [inherited, otherItem]);
    giveTreasure(e, seller, [reservedItem]);
    setCash(e, debtor, 50);
    setCash(e, seller, 4000);
    grantProperty(e, seller, city, 1);
    placePlayer(e, buyer, start.index);
    pinDice(e, "march", [1]);
    armVisitor(e, city, seller);
    armPhase(e, { turnPhase: "AwaitingTreasureOwner" });

    const replica = seatReplicaForTest(e, buyer);
    const afterBankruptcy = seatReplicaForTest(e, buyer);
    const sell = (treasureId: string): GameCommand => ({
      type: "resolveTreasureOwner",
      action: { type: "fair", treasureId },
    });
    function submit(command: GameCommand) {
      expect(e.submitCommand(command)).toBeUndefined();
      return e.gameEvents;
    }

    const reserved = submit(sell(reservedItem.id));
    expect(e.turnPhase).toBe("AwaitingBankruptcySettle");
    const bankruptcy = [...reserved, ...submit({ type: "declareBankruptcy" })];
    applySeatEventsForTest(afterBankruptcy, e, buyer, bankruptcy);
    expect(e.treasureDeck.at(-1)).toMatchObject(reservedItem);
    expect(e.treasureDeck.filter(({ id }) => id === reservedItem.id)).toHaveLength(1);
    expect(e.activeIndex).toBe(buyer);
    const pass = submit({ type: "useJinnang", cardId: null });
    const march = submit({ type: "rollAndMove" });
    expect(e.turnPhase).toBe("AwaitingTreasureOwner");
    const resold = submit(sell(inherited.id));
    expect(resold).toContainEqual(
      expect.objectContaining({
        kind: "treasureTraded",
        treasureId: inherited.id,
        sellerSeat: seller,
      }),
    );
    applySeatEventsForTest(replica, e, buyer, [...bankruptcy, ...pass, ...march, ...resold]);

    expect(afterBankruptcy.snapshot.players[debtor]).toMatchObject({
      cash: 0,
      treasures: [],
      isBankrupt: true,
    });
    expect(afterBankruptcy.snapshot.players[seller].cash).toBe(4050);
    expect(afterBankruptcy.snapshot.players[seller].treasures.map(({ id }) => id)).toEqual([
      inherited.id,
      otherItem.id,
    ]);
    expect(replica.snapshot.players[seller].cash).toBe(e.players[seller].cash);
    expect(replica.snapshot.players[seller].treasures.map(({ id }) => id)).toEqual([otherItem.id]);
    expect(replica.snapshot.players[buyer].treasures.map(({ id }) => id)).toEqual([inherited.id]);
    expect(replica.snapshot.activeIndex).toBe(seller);
  });

  it("破产后都城回到无主、手牌进弃堆，离场诸侯失去持技", () => {
    const e = makeEngine(7);
    finishSetup(e);
    const debtor = e.activeIndex;
    const creditor = 1 - debtor;
    const { capitalIndex } = e.activePlayer;
    const discardedBefore = [...e.jinnangDiscard];
    e.gainSkill(debtor, "yingzi");
    giveJinnang(e, debtor, ["兵粮寸断"]);
    setCash(e, debtor, 50);
    e.payOrLiquidate(e.activePlayer, e.players[creditor], 200);
    const replica = seatReplicaForTest(e, e.activeIndex);

    e.submitCommand({ type: "declareBankruptcy" });
    applySeatEventsForTest(replica, e, debtor);

    expect(replica.snapshot.players[debtor]).toMatchObject({
      isBankrupt: true,
      capitalIndex: -1,
      properties: [],
      heldSkills: [],
      jinnangHandCount: 0,
    });
    expect(e.players[debtor].heldSkills).toEqual([]);
    expect(e.players[debtor].learnedSkillIds).toEqual(["yingzi"]);
    expect(replica.snapshot.players[creditor].heldSkills).toEqual([]);
    for (const snapshot of [e.snapshot(), replica.snapshot]) {
      expect(readSeatBoard(snapshot.players, MAP).cities[capitalIndex]).toMatchObject({
        capital: null,
        owner: null,
      });
    }
    expect(replica.snapshot.jinnangDiscard).toEqual([...discardedBefore, "兵粮寸断"]);
  });
});

it("事件引用不存在的座位或反应窗时揭示契约错误，保留原副本", () => {
  const authority = makeEngine(7);
  const { snapshot } = seatReplicaForTest(authority, 0);
  expect(() =>
    foldEventBatch(snapshot, [
      { kind: "cashChanged", seat: 0, delta: 100, reason: "supply", round: 1, turn: 1 },
      { kind: "cashChanged", seat: 9, delta: 200, reason: "supply", round: 1, turn: 1 },
    ]),
  ).toThrow("无有效座位");
  expect(snapshot.players[0].cash).toBe(10000);
  expect(() =>
    foldEventBatch(snapshot, [
      { kind: "reactionAnswered", seat: 1, use: false, round: 1, turn: 1 },
    ]),
  ).toThrow("反应应答缺少开窗公告");
});
