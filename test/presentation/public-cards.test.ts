import { afterEach, expect, it, spyOn } from "bun:test";
import { withGlobal } from "@sinonjs/fake-timers";
import { GameEngine } from "@dafung/core/engine/authority";
import { loadMap } from "@dafung/core/engine/board-loader";
import { createDice } from "@dafung/core/engine/dice";
import {
  armPhase,
  giveJinnang,
  grantProperty,
  pinDice,
  placePlayer,
} from "@dafung/core/engine/planter";
import { projectSeatSummary, redactEvents } from "@dafung/core/room/seat-projection";
import { setSnapPin } from "@app/fx/catchup";
import { diceApi } from "@app/fx/DiceOverlay";
import { extractBatchEvents } from "@app/fx/event-extract";
import { useFxStore } from "@app/fx/fxStore";
import { present, resetFxOrchestration } from "@app/fx/orchestrator";
import { marchInspectionOf } from "@app/fx/presentation";
import { publicCardsForSnapshot, visiblePublicCards } from "@app/fx/public-cards";
import { createMemorySink } from "@app/fx/sinks";
import { PUBLIC_CARDS } from "@app/fx/timings";
import { SnapshotEffects } from "@app/net/snapshot-effects";
import { useNetStore } from "@app/store/netStore";
import guanzhongData from "../../packages/core/maps/guanzhong.json";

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

it("没有应答窗的锦囊仍从实际席位亮出，短停后收牌", async () => {
  const game = match();
  giveJinnang(game, 0, ["横征暴敛"]);
  expect(game.submitCommand({ type: "useJinnang", cardId: "横征暴敛" })).toBeUndefined();
  expect(game.pendingReaction).toBeNull();

  const clock = withGlobal(globalThis).install({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    await present(extractBatchEvents(game, game.gameEvents), createMemorySink());
    expect(useFxStore.getState().publicCards).toMatchObject({
      enter: "root",
      table: {
        kind: "jinnang",
        root: { seat: 0, cardId: "横征暴敛" },
        targets: { kind: "seat", ids: [1] },
        response: null,
        stage: "played",
      },
    });
    clock.tick(2_000);
    expect(useFxStore.getState().publicCards).toBeNull();
  } finally {
    clock.uninstall();
  }
});

it("收窗只亮实际扣除的识破，重连后的反识破仍恢复原牌", () => {
  const game = match(false, true);
  giveJinnang(game, 0, ["横征暴敛", "识破诡计"]);
  giveJinnang(game, 1, ["识破诡计", "识破诡计"]);
  giveJinnang(game, 2, ["识破诡计"]);
  expect(game.submitCommand({ type: "useJinnang", cardId: "横征暴敛" })).toBeUndefined();
  const play = (seat: number) => {
    const previous = projectSeatSummary(game, 0);
    expect(
      game.submitCommand({ type: "respondReaction", seat, use: true, cardId: "识破诡计" }),
    ).toBeUndefined();
    return extractBatchEvents(
      game,
      redactEvents(game.gameEvents, 0),
      previous.players.map(({ position }) => position),
      0,
      undefined,
      null,
      previous.pendingReaction?.view,
    ).filter(({ kind }) => kind === "publicCards");
  };

  expect(play(2)).toEqual([]);
  expect(play(1)).toMatchObject([
    {
      enter: "response",
      table: { root: { seat: 0 }, response: { seat: 1 }, stage: "waiting", negatesRoot: true },
    },
  ]);
  expect(game.players[2].jinnangHand).toEqual(["识破诡计"]);
  expect(publicCardsForSnapshot(projectSeatSummary(game, 2))).toMatchObject({
    root: { seat: 0, cardId: "横征暴敛" },
    response: { seat: 1, cardId: "识破诡计" },
    countered: null,
    negatesRoot: true,
    stage: "waiting",
  });
  expect(play(0)).toMatchObject([
    {
      enter: "response",
      table: {
        root: { seat: 0 },
        countered: { seat: 1, cardId: "识破诡计" },
        response: { seat: 0 },
        negatesRoot: false,
        stage: "waiting",
      },
    },
  ]);
  expect(game.players[0].jinnangHand).toEqual([]);
  expect(game.players[2].jinnangHand).toEqual(["识破诡计"]);
  expect(publicCardsForSnapshot(projectSeatSummary(game, 2))).toMatchObject({
    root: { seat: 0, cardId: "横征暴敛" },
    countered: { seat: 1, cardId: "识破诡计" },
    response: { seat: 0, cardId: "识破诡计" },
    negatesRoot: false,
    stage: "waiting",
  });
  expect(game.respondReaction(1, false)).toBeUndefined();
  expect(game.players[0].cash).toBe(10400);
  expect(publicCardsForSnapshot(projectSeatSummary(game, 2))).toBeNull();
});

it("拼点前亮实际半路杀出，签面收场后报拦停地点和结果", async () => {
  const game = match();
  armPhase(game, { activeIndex: 0, turnPhase: "Roll" });
  placePlayer(game, 0, 14);
  grantProperty(game, 1, "prop-xianyang", 2);
  giveJinnang(game, 1, ["半路杀出"]);
  pinDice(game, "march", [2]);
  pinDice(game, "duel", [6, 1]);
  expect(game.submitCommand({ type: "rollAndMove" })).toBeUndefined();
  const before = projectSeatSummary(game, 0);
  expect(publicCardsForSnapshot(before)).toMatchObject({
    moverSeat: 0,
    tileIndex: 15,
    response: null,
  });
  expect(
    game.submitCommand({ type: "respondReaction", seat: 1, use: true, cardId: "半路杀出" }),
  ).toBeUndefined();

  const events = extractBatchEvents(
    game,
    redactEvents(game.gameEvents, 0),
    before.players.map(({ position }) => position),
    0,
    undefined,
    null,
    before.pendingReaction?.view,
  );
  const atDuel: unknown[] = [];
  const sink = createMemorySink();
  const showDuelSigns = sink.showDuelSigns;
  sink.showDuelSigns = async (event) => {
    atDuel.push(useFxStore.getState().publicCards);
    await showDuelSigns(event);
  };
  const clock = withGlobal(globalThis).install({
    toFake: ["setTimeout", "clearTimeout", "performance"],
  });
  try {
    const playback = present(events, sink);
    await clock.tickAsync(1_100);
    await playback;
    expect(atDuel).toMatchObject([
      {
        enter: "response",
        table: {
          moverSeat: 0,
          tileIndex: 15,
          response: { seat: 1, cardId: "半路杀出" },
          stage: "dueling",
        },
      },
    ]);
    expect(useFxStore.getState().publicCards).toMatchObject({
      table: { tileIndex: 15, stage: "stopped" },
    });
  } finally {
    clock.uninstall();
  }
});

it.each(["播放", "吸附", "重连"] as const)(
  "骰签未收场时第二城的拦检不先闪现（%s）",
  async (path) => {
    const game = match(false, true);
    armPhase(game, { activeIndex: 0, turnPhase: "Roll" });
    placePlayer(game, 0, 14);
    grantProperty(game, 1, "prop-xianyang", 2);
    grantProperty(game, 2, "prop-liangzhou", 2);
    giveJinnang(game, 1, ["半路杀出"]);
    giveJinnang(game, 2, ["半路杀出"]);
    pinDice(game, "march", [3]);
    pinDice(game, "duel", [1, 6]);
    const fx = new SnapshotEffects(
      () => game,
      () => 0,
    );
    const sign = Promise.withResolvers<void>();
    using roll = spyOn(diceApi, "roll").mockReturnValue(sign.promise);
    const clock = withGlobal(globalThis).install({
      toFake: ["setTimeout", "clearTimeout", "performance"],
    });
    function queue(command: Parameters<GameEngine["submitCommand"]>[0]) {
      const before = projectSeatSummary(game, 0);
      expect(game.submitCommand(command)).toBeUndefined();
      useNetStore.getState().pushEventBatch(redactEvents(game.gameEvents, 0));
      fx.play(
        before.players.map(({ position }) => position),
        marchInspectionOf({ ...before, events: [] }),
        before.pendingReaction?.view,
      );
    }
    const visible = () => {
      const { publicCards, pendingPublicCards } = useFxStore.getState();
      return visiblePublicCards(projectSeatSummary(game, 0), publicCards, pendingPublicCards).table;
    };
    const seen: unknown[] = [];
    const stop = useFxStore.subscribe(
      (state) => state.publicCards,
      (frame) => {
        if (!frame?.leaving) seen.push(visible());
      },
    );
    try {
      queue({ type: "rollAndMove" });
      await clock.tickAsync(0);
      expect(roll).toHaveBeenCalledWith(3);
      expect(game.pendingReaction?.view).toMatchObject({ kind: "march", tileIndex: 15 });

      queue({ type: "respondReaction", seat: 1, use: true, cardId: "半路杀出" });
      expect(game.pendingReaction?.view).toMatchObject({ kind: "march", tileIndex: 16 });
      expect(useFxStore.getState().publicCards).toBeNull();
      expect(visible()).toBeNull();

      if (path === "吸附") setSnapPin(true);
      if (path === "重连") {
        fx.resetEventFace();
        expect(visible()).toMatchObject({ tileIndex: 16, stage: "waiting", response: null });
      }
      sign.resolve();
      await clock.tickAsync(0);
      if (path === "播放") {
        await clock.tickAsync(PUBLIC_CARDS.enterMs + PUBLIC_CARDS.holdMs + PUBLIC_CARDS.exitMs);
        expect(seen).toMatchObject([
          { tileIndex: 15, stage: "dueling", response: { seat: 1, cardId: "半路杀出" } },
          { tileIndex: 15, stage: "escaped", response: { seat: 1, cardId: "半路杀出" } },
          { tileIndex: 16, stage: "waiting", response: null },
        ]);
      } else {
        expect(seen).toEqual([]);
      }
      expect(visible()).toMatchObject({ tileIndex: 16, stage: "waiting", response: null });
    } finally {
      stop();
      setSnapPin(false);
      fx.resetEventFace();
      sign.resolve();
      await clock.tickAsync(0);
      clock.uninstall();
    }
  },
);

it("同批由 bot 打出的识破在根牌旁亮相，随后显示整张作废", async () => {
  const game = match(true);
  giveJinnang(game, 0, ["横征暴敛"]);
  giveJinnang(game, 1, ["识破诡计"]);
  expect(game.submitCommand({ type: "useJinnang", cardId: "横征暴敛" })).toBeUndefined();
  expect(game.pendingReaction).toBeNull();
  expect(game.players[1].jinnangHand).toEqual([]);

  const clock = withGlobal(globalThis).install({
    toFake: ["setTimeout", "clearTimeout", "performance"],
  });
  const frames: unknown[] = [];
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
      { enter: "root", table: { root: { seat: 0, cardId: "横征暴敛" }, response: null } },
      {
        enter: "response",
        table: { root: { seat: 0 }, response: { seat: 1, cardId: "识破诡计" } },
      },
      { enter: null, table: { root: { seat: 0 }, response: { seat: 1 }, stage: "voided" } },
    ]);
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
  function queue(command: Parameters<GameEngine["submitCommand"]>[0]) {
    const before = projectSeatSummary(game, 0);
    expect(game.submitCommand(command)).toBeUndefined();
    useNetStore.getState().pushEventBatch(redactEvents(game.gameEvents, 0));
    fx.play(
      before.players.map(({ position }) => position),
      null,
      before.pendingReaction?.view,
    );
  }
  try {
    queue({ type: "useJinnang", cardId: "横征暴敛" });
    queue({ type: "respondReaction", seat: 1, use: true, cardId: "识破诡计" });
    queue({ type: "respondReaction", seat: 0, use: true, cardId: "识破诡计" });
    expect(game.turnPhase).toBe("AwaitingReaction");
    await clock.tickAsync(PUBLIC_CARDS.enterMs * 2);
    expect(frames).toHaveLength(3);

    queue({ type: "respondReaction", seat: 1, use: false });
    await clock.tickAsync(PUBLIC_CARDS.enterMs);
    expect(frames.map(({ frame }) => frame)).toMatchObject([
      { enter: "root", table: { root: { seat: 0, cardId: "横征暴敛" }, response: null } },
      { enter: "response", table: { response: { seat: 1 }, stage: "waiting" } },
      {
        enter: "response",
        table: {
          response: { seat: 0 },
          countered: { seat: 1 },
          stage: "waiting",
          negatesRoot: false,
        },
      },
      {
        enter: null,
        table: { response: { seat: 0 }, countered: { seat: 1 }, stage: "restored" },
      },
    ]);
    for (const [index, { at }] of frames.slice(1).entries()) {
      expect(at - frames[index].at).toBeGreaterThanOrEqual(PUBLIC_CARDS.enterMs);
    }
  } finally {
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
      before.pendingReaction?.view,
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
      response: { seat: 1, cardId: "识破诡计" },
      stage: "waiting",
    });
  } finally {
    setSnapPin(false);
    fx.resetEventFace();
    clock.uninstall();
  }
});

it("同回合两张横征依次亮牌和结算，再亮出第二张的识破", async () => {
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
      seen.push({ table: visible.table, enter: visible.frame?.enter });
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
        before.pendingReaction?.view,
      );
    }
    expect(game.pendingReaction?.view).toMatchObject({ cardId: "识破诡计", userSeat: 1 });
    await clock.tickAsync(PUBLIC_CARDS.enterMs * 2 + PUBLIC_CARDS.readMs);
    expect(seen).toMatchObject([
      { enter: "root", table: { root: { cardId: "横征暴敛" }, response: null, stage: "waiting" } },
      { enter: null, table: { root: { cardId: "横征暴敛" }, response: null, stage: "played" } },
      { enter: "root", table: { root: { cardId: "横征暴敛" }, response: null, stage: "waiting" } },
      { enter: "response", table: { response: { seat: 1, cardId: "识破诡计" }, stage: "waiting" } },
    ]);
  } finally {
    stop();
    fx.resetEventFace();
    clock.uninstall();
  }
});
