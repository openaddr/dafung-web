import { TREASURES } from "@dafung/core/engine/treasures";
import { afterEach, expect, it } from "bun:test";
import { withGlobal } from "@sinonjs/fake-timers";
import { GameEngine, type GameCommand } from "@dafung/core/engine/authority";
import { loadMap } from "@dafung/core/engine/board-loader";
import { createDice } from "@dafung/core/engine/dice";
import {
  armPhase,
  giveJinnang,
  grantProperty,
  pinDice,
  placePlayer,
  giveTreasure,
  setJinnangPiles,
} from "@dafung/core/engine/planter";
import { projectSeatSummary, redactEvents } from "@dafung/core/room/seat-projection";
import { WarReportReader } from "@dafung/core/protocol/seat-queries";
import { warReportView } from "@app/fx/war-report";
import { visibleStrikeAction } from "@app/fx/action-visibility";
import { PublicActions } from "@app/fx/public-actions";
import { setSnapPin } from "@app/fx/catchup";
import { actionCounterChain } from "@app/fx/counter-chain";
import { createExtractCursors, extractBatchEvents } from "@app/fx/event-extract";
import { useFxStore, type PublicCardsFx } from "@app/fx/fxStore";
import { present, resetFxOrchestration } from "@app/fx/orchestrator";
import { marchInspectionOf, type SeatChange } from "@app/fx/presentation";
import { publicCardsForSnapshot, visiblePublicCards } from "@app/fx/public-cards";
import { createMemorySink } from "@app/fx/sinks";
import { PUBLIC_CARDS } from "@app/fx/timings";
import { SnapshotEffects } from "@app/net/snapshot-effects";
import { useNetStore } from "@app/store/netStore";
import { unownedRoute } from "../city-route";
import guanzhongData from "../../packages/core/maps/guanzhong.json";
import { applySeatEventsForTest, seatReplicaForTest } from "../online/seat-replica-fixture";

const map = loadMap(guanzhongData);

function match(secondIsBot = false, thirdSeat = false) {
  const engine = new GameEngine(map.board, map.catalog, createDice(7), {
    seats: [
      { name: "甲", guohao: "魏", isBot: false },
      { name: "乙", guohao: "吴", isBot: secondIsBot },
      ...(thirdSeat ? [{ name: "丙", guohao: "蜀", isBot: false }] : []),
    ],
    targetNetWorth: 99_999,
    startingCash: 10_000,
    startingTreasures: 0,
  });
  armPhase(engine, { phase: "Playing", turnPhase: "AwaitingJinnang", activeIndex: 0 });
  return engine;
}

afterEach(resetFxOrchestration);

it("直接对齐已生效的过河拆桥，缺少弃牌回执不能当作空手", () => {
  const game = match();
  giveJinnang(game, 0, ["过河拆桥"]);
  giveJinnang(game, 1, ["冲车"]);
  const play = { type: "useJinnang", cardId: "过河拆桥" } as const;
  expect(game.submitCommand(play)).toBeUndefined();
  expect(game.submitCommand({ ...play, targets: [1] })).toBeUndefined();
  const broken = game.gameEvents.filter((e) => e.kind !== "dismantleResolved");
  const card = extractBatchEvents(game, broken).find((cue) => cue.kind === "publicCards")!;
  expect(() => useFxStore.getState().showPublicCards(card, true)).toThrow(
    "生效的过河拆桥缺少弃牌回执",
  );
});

it("横征无人能应答时亮出来源和目标，落线后到时收起", async () => {
  const game = match();
  placePlayer(game, 0, 1);
  placePlayer(game, 1, 5);
  giveJinnang(game, 0, ["横征暴敛"]);
  expect(game.submitCommand({ type: "useJinnang", cardId: "横征暴敛" })).toBeUndefined();
  expect(game.pendingReaction).toBeNull();

  const clock = withGlobal(globalThis).install({
    toFake: ["setTimeout", "clearTimeout", "performance"],
  });
  try {
    const sink = createMemorySink();
    const playback = present(extractBatchEvents(game, game.gameEvents), sink);
    expect(useFxStore.getState().publicCards?.enter).toBe("root");
    await clock.tickAsync(1000);
    await playback;
    expect(useFxStore.getState().publicCards).toMatchObject({
      enter: null,
      table: {
        kind: "jinnang",
        root: { seat: 0, cardId: "横征暴敛" },
        sourceTileIndex: 1,
        targets: { kind: "seat", ids: [1], tileIndices: [5] },
        responses: [],
        stage: "played",
      },
    });
    await clock.tickAsync(PUBLIC_CARDS.holdMs + PUBLIC_CARDS.exitMs);
    expect(useFxStore.getState().publicCards).toBeNull();
    await present([{ kind: "diceRolled", die: 1 }], sink);
    expect(useFxStore.getState().publicCards).toBeNull();
  } finally {
    clock.uninstall();
  }
});

it("识破先从拆牌人指回原席，再落废印，判词读完收起整叠", async () => {
  const game = match();
  giveJinnang(game, 0, ["横征暴敛"]);
  giveJinnang(game, 1, ["识破诡计"]);
  placePlayer(game, 0, 1);
  placePlayer(game, 1, 5);
  game.submitCommand({ type: "useJinnang", cardId: "横征暴敛" });
  const previous = projectSeatSummary(game, 0);
  game.submitCommand({ type: "respondReaction", seat: 1, use: true, cardId: "识破诡计" });
  const events = extractBatchEvents(
    game,
    game.gameEvents,
    undefined,
    0,
    undefined,
    null,
    previous.pendingReaction,
  );
  const sink = createMemorySink();
  const clock = withGlobal(globalThis).install({
    toFake: ["setTimeout", "clearTimeout", "performance"],
  });
  try {
    const playback = present(events, sink);
    expect(sink.calls.filter(({ op }) => op === "jinnangLine")).toHaveLength(1);
    expect(useFxStore.getState().publicCards?.table.stage).toBe("settling");
    await clock.tickAsync(PUBLIC_CARDS.enterMs);
    await playback;
    expect(useFxStore.getState().publicCards?.table).toMatchObject({
      root: { seat: 0, cardId: "横征暴敛" },
      responses: [{ seat: 1, cardId: "识破诡计" }],
      stage: "voided",
    });
    await clock.tickAsync(PUBLIC_CARDS.holdMs + PUBLIC_CARDS.exitMs);
    expect(useFxStore.getState().publicCards).toBeNull();
    await present([{ kind: "diceRolled", die: 1 }], sink);
    expect(useFxStore.getState().publicCards).toBeNull();
  } finally {
    clock.uninstall();
  }
});

it("横征与识破合批时，已打开的战报随入叠和终判分别揭晓", async () => {
  const game = match();
  giveJinnang(game, 0, ["横征暴敛"]);
  giveJinnang(game, 1, ["识破诡计"]);
  const fx = new SnapshotEffects(
    () => game,
    () => 0,
  );
  const clock = withGlobal(globalThis).install({
    toFake: ["setTimeout", "clearTimeout", "performance"],
  });
  try {
    expect(game.submitCommand({ type: "useJinnang", cardId: "横征暴敛" })).toBeUndefined();
    const root = redactEvents(game.gameEvents, 0);
    expect(
      game.submitCommand({ type: "respondReaction", seat: 1, use: true, cardId: "识破诡计" }),
    ).toBeUndefined();
    const { log } = projectSeatSummary(game, 0);
    useNetStore.getState().pushEventBatch(root.concat(redactEvents(game.gameEvents, 0)));
    fx.play(game.players.map(({ position }) => position));
    const visibleAction = () => {
      const { strike, progress } = useFxStore.getState();
      return visibleStrikeAction(
        fx.publicActions.store.getState()[0].actions[0],
        strike,
        progress?.seq,
      );
    };
    const report = () => {
      const { strike, progress } = useFxStore.getState();
      return warReportView(
        new WarReportReader(),
        log,
        fx.publicActions.store.getState(),
        strike,
        progress,
        useFxStore.getState().pendingSeatChanges,
        false,
      )
        .slice(0)
        .map((entry) => entry.brief)
        .join("");
    };
    await clock.tickAsync(0);
    expect(report()).not.toMatch(/识破|作废/);
    expect(visibleAction().receipts).toHaveLength(1);
    expect(visibleAction().verdict).toBeUndefined();
    await clock.tickAsync(PUBLIC_CARDS.enterMs);
    expect(report()).toContain("识破诡计");
    expect(report()).not.toContain("作废");
    expect(visibleAction().receipts.at(-1)).toMatchObject({
      response: { kind: "played", seat: 1, cardId: "识破诡计" },
    });
    expect(visibleAction().verdict).toBeUndefined();
    await clock.tickAsync(PUBLIC_CARDS.enterMs);
    expect(report()).toContain("作废");
    expect(visibleAction().verdict?.event).toMatchObject({ result: { verdict: "voided" } });
    expect(game.players.map(({ cash }) => cash)).toEqual([10_000, 10_000]);
  } finally {
    fx.resetEventFace();
    clock.uninstall();
  }
});

it.each(["合批", "分批"])(
  "横征和下一席投石%s对齐，旧牌不能顶替掷骰后的识破链",
  async (delivery) => {
    const game = match(false, true);
    const [start, , , target] = unownedRoute(game, 4);
    placePlayer(game, 0, start.index);
    placePlayer(game, 1, start.index);
    grantProperty(game, 0, target.propertyId, 1);
    giveJinnang(game, 0, ["横征暴敛", "识破诡计"]);
    giveJinnang(game, 1, ["识破诡计", "投石"]);
    // 下一席正常摸两张，避免洗回刚打出的识破诡计再开反识破窗。
    setJinnangPiles(game, ["急行令", "临阵磨枪"], []);
    pinDice(game, "march", [2]);
    const replica = seatReplicaForTest(game, 2);
    const play = { type: "useJinnang", cardId: "投石" } as const;
    const first: GameCommand[] = [
      { type: "useJinnang", cardId: "横征暴敛" },
      { type: "respondReaction", seat: 1, use: true, cardId: "识破诡计" },
      { type: "respondReaction", seat: 0, use: false },
      { type: "rollAndMove" },
      { type: "endDecision" },
    ];
    const second: GameCommand[] = [
      play,
      { ...play, targets: [target.index] },
      { type: "respondReaction", seat: 0, use: true, cardId: "识破诡计" },
    ];
    const fx = new SnapshotEffects(
      () => ({ ...replica.snapshot, board: map.board }),
      () => 2,
    );
    const clock = withGlobal(globalThis).install({
      toFake: ["setTimeout", "clearTimeout", "performance"],
    });
    try {
      for (const commands of delivery === "合批" ? [first.concat(second)] : [first, second]) {
        const before = replica.snapshot;
        const batch = commands.flatMap((command) => {
          expect(game.submitCommand(command)).toBeUndefined();
          return [...game.gameEvents];
        });
        applySeatEventsForTest(replica, game, 2, batch);
        useNetStore.getState().pushEventBatch(replica.snapshot.events);
        fx.play(before.players.map(({ position }) => position));
      }
      fx.alignMarch(0);
      useFxStore.getState().alignStrikes("reduce");
      await clock.tickAsync(0);
      expect(useFxStore.getState().publicCards?.table).toMatchObject({
        root: { seat: 1, cardId: "投石" },
        responses: [{ seat: 0, cardId: "识破诡计" }],
        targets: { kind: "city", ids: [target.index] },
        stage: "voided",
      });
      expect(useFxStore.getState().strike.frame).toMatchObject({
        strike: { tileIndex: target.index, cardId: "投石" },
        stage: "voided",
      });
      await clock.tickAsync(4200);
      expect(useFxStore.getState().publicCards).toBeNull();
    } finally {
      fx.resetEventFace();
      clock.uninstall();
    }
  },
);

it("原牌和五张实扣识破在跨批、合批与活窗重连时同序，未采用的应答不亮牌", () => {
  const game = match(false, true);
  giveJinnang(game, 0, ["横征暴敛", "识破诡计", "识破诡计", "识破诡计"]);
  giveJinnang(game, 1, ["识破诡计", "识破诡计", "识破诡计"]);
  giveJinnang(game, 2, ["识破诡计"]);
  expect(game.submitCommand({ type: "useJinnang", cardId: "横征暴敛" })).toBeUndefined();
  const rootSeq = game.pendingReaction!.seq;
  const combined = [...redactEvents(game.gameEvents, 0)];
  const defender = new PublicActions();
  const rejoined = new PublicActions();
  defender.accept(game, redactEvents(game.gameEvents, 1));
  const play = (seat: number) => {
    const previous = projectSeatSummary(game, 0);
    expect(
      game.submitCommand({ type: "respondReaction", seat, use: true, cardId: "识破诡计" }),
    ).toBeUndefined();
    const batch = redactEvents(game.gameEvents, 0);
    defender.accept(game, redactEvents(game.gameEvents, 1));
    combined.push(...batch);
    return extractBatchEvents(
      game,
      batch,
      previous.players.map(({ position }) => position),
      0,
      undefined,
      null,
      previous.pendingReaction,
    ).filter((cue) => cue.kind === "publicCards");
  };

  expect(play(2)).toEqual([]);
  const responses = [1, 0, 1, 0, 1].map((seat) => ({ seat, cardId: "识破诡计" }));
  for (const [index, { seat }] of responses.entries()) {
    const turn = play(seat);
    expect(turn).toMatchObject([{ enter: "response", table: { stage: "waiting", rootSeq } }]);
    const table = turn[0].table;
    if (table.kind !== "jinnang") throw new Error("缺少亮牌");
    expect(table.responses).toEqual(responses.slice(0, index + 1));
    if (index === 1) rejoined.calibrate(seatReplicaForTest(game, 2).snapshot, map.board);
    if (index > 1) rejoined.accept(game, redactEvents(game.gameEvents, 2));
    for (const viewer of [0, 1, 2]) {
      const live = projectSeatSummary(game, viewer);
      expect(visiblePublicCards(live, null)).toEqual({ table, frame: null });
    }
  }
  const cards = extractBatchEvents(game, combined).filter((cue) => cue.kind === "publicCards");
  expect(cards).toHaveLength(6);
  const live = projectSeatSummary(game, 2);
  const table = publicCardsForSnapshot(live);
  expect(table).toMatchObject({
    root: { seat: 0, cardId: "横征暴敛" },
    rootSeq,
    responses,
    negatesRoot: true,
  });
  expect(table).toEqual(cards.at(-1)!.table);
  expect(visiblePublicCards(live, cards[1])).toEqual({ table, frame: null });
  expect(game.players[2].jinnangHand).toEqual(["识破诡计"]);
  expect(game.submitCommand({ type: "respondReaction", seat: 0, use: false })).toBeUndefined();
  defender.accept(game, redactEvents(game.gameEvents, 1));
  rejoined.accept(game, redactEvents(game.gameEvents, 2));
  const attacker = new PublicActions();
  attacker.accept(game, combined.concat(redactEvents(game.gameEvents, 0)));
  const history = new PublicActions();
  history.calibrate(seatReplicaForTest(game, 2).snapshot, map.board);
  const original = attacker.store.getState()[0].actions[0];
  const chain = actionCounterChain(original)!;
  expect(
    chain.links.map(({ order, card, target }) => [order, card.seat, target.seat, target.cardId]),
  ).toEqual([
    [1, 1, 0, "横征暴敛"],
    [2, 0, 1, "识破诡计"],
    [3, 1, 0, "识破诡计"],
    [4, 0, 1, "识破诡计"],
    [5, 1, 0, "识破诡计"],
  ]);
  expect(chain.verdict).toBe("voided");
  expect(JSON.stringify(chain)).not.toMatch(/handIndex|queriedBySeat|answers/);
  for (const source of [attacker, defender, rejoined, history]) {
    const action = source.store.getState()[0].actions[0];
    expect(action.id).toBe(original.id);
    if (source !== history) expect(action.rootSeq).toBe(rootSeq);
    expect(actionCounterChain(action)).toEqual(chain);
  }
  const settled = extractBatchEvents(
    game,
    redactEvents(game.gameEvents, 2),
    undefined,
    2,
    undefined,
    null,
    live.pendingReaction,
  );
  expect(settled.find((cue) => cue.kind === "publicCards")).toMatchObject({
    enter: null,
    table: { rootSeq, responses, stage: "voided" },
  });
  expect(publicCardsForSnapshot(projectSeatSummary(game, 2))).toBeNull();
});

it("蜀放行时不亮牌，吴途中拦停只亮吴的半路杀出，播报同步实际落点", async () => {
  const game = match(false, true);
  armPhase(game, { activeIndex: 0, turnPhase: "Roll" });
  const [start, first, checkpoint, later] = unownedRoute(game, 5);
  placePlayer(game, 0, start.index);
  placePlayer(game, 1, first.index);
  grantProperty(game, 2, first.propertyId, 1);
  grantProperty(game, 1, checkpoint.propertyId, 2);
  grantProperty(game, 2, later.propertyId, 1);
  giveJinnang(game, 1, ["半路杀出", "半路杀出"]);
  giveJinnang(game, 2, ["半路杀出"]);
  pinDice(game, "march", [4]);
  expect(game.submitCommand({ type: "rollAndMove" })).toBeUndefined();
  const asked = seatReplicaForTest(game, 2).snapshot;
  expect(game.submitCommand({ type: "respondReaction", seat: 2, use: false })).toBeUndefined();
  const intermediate = extractBatchEvents(
    game,
    redactEvents(game.gameEvents, 2),
    asked.players.map(({ position }) => position),
    2,
    undefined,
    marchInspectionOf(asked),
    asked.pendingReaction,
  );
  expect(
    intermediate.some((cue) => cue.kind === "publicCards" || cue.kind === "jinnangPlayed"),
  ).toBe(false);
  const sink = createMemorySink();
  const clashes = () =>
    sink.calls.filter((call) => call.op === "sound" && call.event === "ambushClash");
  await present(intermediate, sink);
  expect(clashes()).toHaveLength(0);
  const before = seatReplicaForTest(game, 1).snapshot;
  expect(publicCardsForSnapshot(before)).toMatchObject({
    kind: "inspection",
    tileIndex: checkpoint.index,
    response: null,
  });
  expect(
    game.submitCommand({
      type: "respondReaction",
      seat: 1,
      use: true,
      cardId: "半路杀出",
      handIndex: 1,
      targetTileIndex: checkpoint.index,
    }),
  ).toBeUndefined();

  const batch = redactEvents(game.gameEvents, 1);
  const cursors = createExtractCursors();
  const events = extractBatchEvents(
    game,
    batch,
    before.players.map(({ position }) => position),
    1,
    cursors,
    marchInspectionOf(before),
    before.pendingReaction,
  );
  const publicActions = new PublicActions();
  const changes: SeatChange[] = [];
  publicActions.accept(game, batch, [], {
    cues: events,
    starts: cursors.cueStarts,
    trades: cursors.trades,
    skillIncomes: cursors.skillIncomes,
    changes,
    previous: before,
  });
  expect(changes.filter(({ hand }) => hand?.change.kind === "spend")).toMatchObject([
    { seat: 1, hand: { count: 2, change: { handIndex: 1 } } },
  ]);
  await present(events, sink);
  expect(clashes()).toHaveLength(1);
  expect(events.filter((cue) => cue.kind === "publicCards")).toHaveLength(1);
  const frame = useFxStore.getState().publicCards;
  expect(frame?.enter).toBe("response");
  expect(frame?.table).toEqual({
    kind: "inspection",
    sourceTileIndex: first.index,
    tileIndex: checkpoint.index,
    stage: "stopped",
    turn: before.turnNumber,
    response: { seat: 1, cardId: "半路杀出" },
  });
  expect(sink.calls.some(({ op }) => op === "duelSigns")).toBe(false);
  const march = publicActions.store
    .getState()
    .flatMap(({ actions }) => actions)
    .find((action) => action.march)?.march;
  expect(march?.arrival).toMatchObject({
    tileIndex: checkpoint.index,
    interceptedBy: { guohao: "吴", cardId: "半路杀出" },
  });
  expect(game.players[0].position).toBe(checkpoint.index);
  expect(game.players[2].jinnangHand).toEqual(["半路杀出"]);
});

it("旁观六张拆招后立即开拦检，原计已可回查整链终判，旧窗不回盖", async () => {
  const game = match(false, true);
  const [start, checkpoint, target] = unownedRoute(game, 3);
  placePlayer(game, 0, start.index);
  grantProperty(game, 2, checkpoint.propertyId, 1);
  grantProperty(game, 1, target.propertyId, 1);
  giveJinnang(game, 0, ["投石", "识破诡计", "识破诡计"]);
  giveJinnang(game, 1, ["识破诡计", "识破诡计", "识破诡计"]);
  giveJinnang(game, 2, ["半路杀出"]);
  pinDice(game, "march", [2]);
  const replica = seatReplicaForTest(game, 2);
  const fx = new SnapshotEffects(
    () => ({ ...replica.snapshot, board: map.board }),
    () => 2,
  );
  const clock = withGlobal(globalThis).install({
    toFake: ["setTimeout", "clearTimeout", "performance"],
  });
  const play = { type: "useJinnang", cardId: "投石" } as const;
  try {
    const before = replica.snapshot;
    const commands: GameCommand[] = [
      play,
      { ...play, targets: [target.index] },
      ...[1, 0, 1, 0, 1].map(
        (seat) => ({ type: "respondReaction", seat, use: true, cardId: "识破诡计" }) as const,
      ),
      { type: "rollAndMove" },
    ];
    const batch = commands.flatMap((command) => {
      expect(game.submitCommand(command)).toBeUndefined();
      return [...game.gameEvents];
    });
    applySeatEventsForTest(replica, game, 2, batch);
    useNetStore.getState().pushEventBatch(replica.snapshot.events);
    fx.play(before.players.map(({ position }) => position));
    const { publicCards, pendingPublicCards, strike, progress } = useFxStore.getState();
    expect(visiblePublicCards(replica.snapshot, publicCards).table).toMatchObject({
      kind: "inspection",
      tileIndex: checkpoint.index,
    });
    expect(pendingPublicCards.map((card) => card.table.stage)).toEqual([]);
    expect(strike.pending).toEqual([]);
    const original = fx.publicActions.store.getState()[0].actions.find((row) => row.verdict)!;
    const visible = visibleStrikeAction(original, strike, progress?.seq);
    const chain = actionCounterChain(visible)!;
    expect(chain.links.map(({ card }) => card.seat)).toEqual([1, 0, 1, 0, 1]);
    expect(chain.targetSeats).toEqual([1]);
    expect(visible.receipts.at(-1)).toMatchObject({
      response: { kind: "voided", seat: 1, cardId: "投石" },
    });
    fx.alignMarch(0);
    await clock.tickAsync(0);
    expect(useFxStore.getState().publicCards).toBeNull();
  } finally {
    fx.resetEventFace();
    clock.uninstall();
  }
});

it("同批由 bot 打出的识破在根牌旁亮相，随后显示整张作废", async () => {
  const game = match(true);
  const play = { type: "useJinnang", cardId: "窃玉偷香" } as const;
  giveJinnang(game, 0, [play.cardId]);
  giveJinnang(game, 1, ["识破诡计"]);
  giveTreasure(game, 1, [TREASURES.find(({ id }) => id === "seal")!]);
  expect(game.submitCommand(play)).toBeUndefined();
  expect(game.submitCommand({ ...play, targets: [1] })).toBeUndefined();
  expect(game.pendingReaction).toBeNull();
  expect(game.players[1].jinnangHand).toEqual([]);

  const clock = withGlobal(globalThis).install({
    toFake: ["setTimeout", "clearTimeout", "performance"],
  });
  const frames: PublicCardsFx[] = [];
  const unsubscribe = useFxStore.subscribe(
    (state) => state.publicCards,
    (frame) => {
      if (frame !== null) frames.push(frame);
    },
  );
  try {
    const playback = present(extractBatchEvents(game, game.gameEvents), createMemorySink());
    await clock.tickAsync(1_100);
    await playback;
    expect(frames).toMatchObject([
      { enter: "root", table: { root: { seat: 0, cardId: play.cardId }, responses: [] } },
      {
        enter: "response",
        table: { root: { seat: 0 }, responses: [{ seat: 1, cardId: "识破诡计" }] },
      },
      { enter: null, table: { root: { seat: 0 }, responses: [{ seat: 1 }], stage: "failed" } },
    ]);
    expect(frames.some((frame) => frame.pawnBeat !== undefined)).toBe(false);
  } finally {
    unsubscribe();
    clock.uninstall();
  }
});

it("连到三批快速下行仍按顺序落定根牌、识破和反识破", async () => {
  const game = match();
  giveJinnang(game, 0, ["横征暴敛", "识破诡计"]);
  giveJinnang(game, 1, ["识破诡计", "识破诡计"]);
  const fx = new SnapshotEffects(
    () => game,
    () => 0,
  );
  const clock = withGlobal(globalThis).install({
    toFake: ["setTimeout", "clearTimeout", "performance"],
  });
  const frames: Array<{ at: number; frame: unknown }> = [];
  const unsubscribe = useFxStore.subscribe(
    (state) => state.publicCards,
    (frame) => {
      if (frame !== null && !frame.leaving) frames.push({ at: performance.now(), frame });
    },
  );
  function queue(command: GameCommand) {
    const before = projectSeatSummary(game, 0);
    expect(game.submitCommand(command)).toBeUndefined();
    const events = redactEvents(game.gameEvents, 0);
    const firstCash = events.findIndex((event) => event.kind === "cashChanged");
    const income = firstCash < 0 ? [] : events.splice(firstCash);
    useNetStore.getState().pushEventBatch(events);
    fx.play(
      before.players.map(({ position }) => position),
      null,
      before.pendingReaction,
    );
    return income;
  }
  try {
    queue({ type: "useJinnang", cardId: "横征暴敛" });
    queue({ type: "respondReaction", seat: 1, use: true, cardId: "识破诡计" });
    queue({ type: "respondReaction", seat: 0, use: true, cardId: "识破诡计" });
    expect(game.turnPhase).toBe("AwaitingReaction");
    const { log } = projectSeatSummary(game, 0);
    const visible = () => {
      const groups = fx.publicActions.store.getState();
      const { progress, strike } = useFxStore.getState();
      const report = warReportView(
        new WarReportReader(),
        log,
        groups,
        strike,
        progress,
        useFxStore.getState().pendingSeatChanges,
        false,
      ).slice(0);
      return {
        report: report.map(({ brief }) => brief).join(""),
        action: visibleStrikeAction(groups[0].actions[0], strike, progress?.seq),
      };
    };
    await clock.tickAsync(0);
    expect(visible().report).not.toContain("识破诡计");
    await clock.tickAsync(PUBLIC_CARDS.enterMs);
    expect(visible().report).toContain("吴 打出【识破诡计】");
    expect(visible().report).not.toContain("魏 打出【识破诡计】");
    expect(visible().action.receipts).toHaveLength(2);
    await clock.tickAsync(PUBLIC_CARDS.enterMs);
    expect(visible().report).toContain("魏 打出【识破诡计】");
    expect(visible().action.verdict).toBeUndefined();
    expect(frames).toHaveLength(3);

    const income = queue({ type: "respondReaction", seat: 1, use: false });
    await clock.tickAsync(PUBLIC_CARDS.enterMs);
    expect(useFxStore.getState().jinnangLines).toEqual([]);
    expect(frames.map(({ frame }) => frame)).toMatchObject([
      { enter: "root", table: { root: { seat: 0, cardId: "横征暴敛" }, responses: [] } },
      { enter: "response", table: { responses: [{ seat: 1 }], stage: "waiting" } },
      {
        enter: "response",
        table: {
          responses: [{ seat: 1 }, { seat: 0 }],
          stage: "waiting",
          negatesRoot: false,
        },
      },
      {
        enter: null,
        table: { responses: [{ seat: 1 }, { seat: 0 }], stage: "restored" },
      },
    ]);
    for (const [index, { at }] of frames.slice(1).entries()) {
      expect(at - frames[index].at).toBeGreaterThanOrEqual(PUBLIC_CARDS.enterMs);
    }
    // 横征生效后的收支另批吸附，反识破和终判仍按原时限收起。
    expect(income[0].kind).toBe("cashChanged");
    setSnapPin(true);
    useNetStore.getState().pushEventBatch(income);
    fx.play(game.players.map(({ position }) => position));
    await clock.tickAsync(0);
    expect(useFxStore.getState().publicCards?.table).toMatchObject({
      responses: [{ seat: 1 }, { seat: 0 }],
      stage: "restored",
    });
    await clock.tickAsync(4200);
    expect(useFxStore.getState().publicCards).toBeNull();
    queue({ type: "rollAndMove" });
    await clock.tickAsync(0);
    expect(useFxStore.getState().publicCards).toBeNull();
  } finally {
    setSnapPin(false);
    unsubscribe();
    fx.resetEventFace();
    clock.uninstall();
  }
});

it("丢弃积压时撤下旧牌，仍在等答的反识破可从摘要恢复", async () => {
  const game = match();
  giveJinnang(game, 0, ["横征暴敛", "识破诡计"]);
  giveJinnang(game, 1, ["识破诡计"]);
  const fx = new SnapshotEffects(
    () => game,
    () => 0,
  );
  const net = useNetStore.getState();
  const clock = withGlobal(globalThis).install({ toFake: ["setTimeout", "clearTimeout"] });
  const act = (command: Parameters<GameEngine["submitCommand"]>[0]) => {
    const before = projectSeatSummary(game, 0);
    expect(game.submitCommand(command)).toBeUndefined();
    net.pushEventBatch(redactEvents(game.gameEvents, 0));
    fx.play(
      before.players.map(({ position }) => position),
      null,
      before.pendingReaction,
    );
  };
  try {
    act({ type: "useJinnang", cardId: "横征暴敛" });
    await clock.tickAsync(0);
    expect(useFxStore.getState().publicCards).toMatchObject({ enter: "root" });
    setSnapPin(true);
    act({ type: "respondReaction", seat: 1, use: true, cardId: "识破诡计" });
    await clock.tickAsync(0);
    expect(useFxStore.getState().publicCards).toBeNull();
    expect(publicCardsForSnapshot(projectSeatSummary(game, 0))).toMatchObject({
      root: { seat: 0, cardId: "横征暴敛" },
      responses: [{ seat: 1, cardId: "识破诡计" }],
      stage: "waiting",
    });
  } finally {
    setSnapPin(false);
    fx.resetEventFace();
    clock.uninstall();
  }
});

it("同回合连发两次横征，第一张的旧牌和结算不能覆盖第二张的活窗", async () => {
  const game = match();
  giveJinnang(game, 0, ["横征暴敛", "横征暴敛", "识破诡计"]);
  giveJinnang(game, 1, ["识破诡计"]);
  const fx = new SnapshotEffects(
    () => game,
    () => 0,
  );
  const clock = withGlobal(globalThis).install({
    toFake: ["setTimeout", "clearTimeout", "performance"],
  });
  const seen: unknown[] = [];
  const stop = useFxStore.subscribe(
    (state) => state.publicCards,
    (frame) => {
      if (frame === null || frame.leaving) return;
      const visible = visiblePublicCards(projectSeatSummary(game, 0), frame);
      seen.push(visible);
    },
  );
  try {
    for (const command of [
      { type: "useJinnang", cardId: "横征暴敛" },
      { type: "respondReaction", seat: 1, use: false },
      { type: "useJinnang", cardId: "横征暴敛" },
      { type: "respondReaction", seat: 1, use: true, cardId: "识破诡计" },
    ] as const) {
      const before = projectSeatSummary(game, 0);
      expect(game.submitCommand(command)).toBeUndefined();
      useNetStore.getState().pushEventBatch(redactEvents(game.gameEvents, 0));
      fx.play(
        before.players.map(({ position }) => position),
        null,
        before.pendingReaction,
      );
    }
    expect(game.pendingReaction?.view).toMatchObject({ cardId: "识破诡计", userSeat: 1 });
    const [second, first] = fx.publicActions.store.getState()[0].actions;
    expect(first.rootSeq).not.toBe(second.rootSeq);
    expect(actionCounterChain(first)).toBeUndefined();
    expect(actionCounterChain(second)).toMatchObject({
      root: { seat: 0, cardId: "横征暴敛" },
      targetSeats: [1],
      links: [{ order: 1, card: { seat: 1 } }],
      verdict: undefined,
    });
    await clock.tickAsync(PUBLIC_CARDS.enterMs * 2 + PUBLIC_CARDS.readMs);
    const current = publicCardsForSnapshot(projectSeatSummary(game, 0));
    expect(seen).toMatchObject([
      { table: current, frame: null },
      { table: current, frame: null },
      { table: current, frame: null },
      { table: current, frame: { enter: "response" } },
    ]);
  } finally {
    stop();
    fx.resetEventFace();
    clock.uninstall();
  }
});
