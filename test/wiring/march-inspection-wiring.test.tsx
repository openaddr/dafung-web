import { afterAll, beforeAll, expect, it } from "bun:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { TokenLayer } from "@app/components/board/TokenLayer";
import { useFxStore } from "@app/fx/fxStore";
import { resetFxOrchestration } from "@app/fx/orchestrator";
import { marchInspectionOf } from "@app/fx/presentation";
import { MARCH, nextFrame } from "@app/fx/timings";
import { restoreMarch } from "@app/fx/useMarch";
import { SnapshotEffects } from "@app/net/snapshot-effects";
import { useNetStore } from "@app/store/netStore";
import { GameEngine, type GameCommand } from "@dafung/core/engine/authority";
import { loadMap } from "@dafung/core/engine/board-loader";
import { createDice } from "@dafung/core/engine/dice";
import {
  armPhase,
  giveJinnang,
  grantProperty,
  pinDice,
  placePlayer,
  setJinnangPiles,
} from "@dafung/core/engine/planter";
import mapData from "../../packages/core/maps/guanzhong.json";
import { applySeatEventsForTest, seatReplicaForTest } from "../online/seat-replica-fixture";
import { installControlledClock } from "./controlled-clock";
import { ensureHappyDom, releaseHappyDom } from "./happy-dom-register";

beforeAll(ensureHappyDom);
afterAll(releaseHappyDom);

function march(viewer: number) {
  const { board, catalog } = loadMap(mapData);
  const engine = new GameEngine(board, catalog, createDice(7), {
    seats: ["魏", "蜀", "吴"].map((guohao) => ({ name: guohao, guohao, isBot: false })),
    targetNetWorth: 30_000,
    startingCash: 10_000,
    startingTreasures: 0,
  });
  armPhase(engine, { phase: "Playing", activeIndex: 0, turnPhase: "Roll" });
  placePlayer(engine, 0, 11);
  grantProperty(engine, 0, "prop-jieting", 1);
  grantProperty(engine, 1, "prop-xianyang", 1);
  grantProperty(engine, 2, "prop-liangzhou", 1);
  giveJinnang(engine, 1, ["半路杀出"]);
  giveJinnang(engine, 2, ["半路杀出"]);
  setJinnangPiles(engine, ["投石"], []);
  pinDice(engine, "march", [6]);

  resetFxOrchestration();
  const replica = seatReplicaForTest(engine, viewer);
  const fx = new SnapshotEffects(
    () => ({ ...replica.snapshot, board }),
    () => viewer,
  );
  const clock = installControlledClock({ monotonic: true });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  function Pawns() {
    const marching = useFxStore((s) => s.marching);
    return (
      <TokenLayer
        board={board}
        players={replica.snapshot.players}
        setupUnselected={false}
        skipTokenIds={marching}
        cities={[]}
        svgRef={{ current: null }}
      />
    );
  }
  return {
    board,
    reconnect() {
      act(() => {
        fx.resetEventFace();
        restoreMarch(replica.snapshot, board);
      });
    },
    async submit(command: GameCommand) {
      const before = replica.snapshot;
      expect(engine.submitCommand(command)).toBeUndefined();
      applySeatEventsForTest(replica, engine, viewer);
      await act(async () => {
        useNetStore.getState().pushEventBatch(replica.snapshot.events);
        fx.play(
          before.players.map((p) => p.position),
          marchInspectionOf(before),
          before.pendingReaction,
        );
        root.render(<Pawns />);
      });
    },
    async step() {
      await act(nextFrame);
      await clock.advance(MARCH.maxSegMs);
    },
    [Symbol.dispose]() {
      act(() => root.unmount());
      fx.dropStalledBatch();
      resetFxOrchestration();
      useNetStore.getState().reset();
      host.remove();
      clock.restore();
    },
  };
}

it("行军中重连后立即接收咸阳拦停，不等旧路段结束，也不再出现暂驻", async () => {
  using run = march(2);
  await run.submit({ type: "rollAndMove" });
  await run.step();
  run.reconnect();
  expect(useFxStore.getState().marchReadout).toMatchObject({ stage: "inspection", walked: 4 });
  await run.submit({
    type: "respondReaction",
    seat: 1,
    use: true,
    cardId: "半路杀出",
    handIndex: 0,
  });
  const arrived = useFxStore.getState().marchReadout;
  expect(arrived).toMatchObject({
    stage: "arrived",
    tileIndex: 15,
    interceptedBy: { guohao: "蜀", cardId: "半路杀出" },
  });
  await run.step();
  expect(useFxStore.getState().marchReadout).toBe(arrived);
});

it("走完一格收到半路杀出，旁观席看完到咸阳的四格才闭环", async () => {
  using run = march(2);
  await run.submit({ type: "rollAndMove" });
  await run.step();
  await run.submit({
    type: "respondReaction",
    seat: 1,
    use: true,
    cardId: "半路杀出",
    handIndex: 0,
  });
  for (const walked of [1, 2, 3]) {
    expect(useFxStore.getState().marchReadout).toMatchObject({
      stage: "moving",
      walked,
      totalSteps: 6,
    });
    expect(useFxStore.getState().marchArrival).toBeNull();
    await run.step();
  }
  expect(useFxStore.getState().marchArrival).toMatchObject({
    stage: "arrived",
    walked: 4,
    tileIndex: 15,
    interceptedBy: { guohao: "蜀", cardId: "半路杀出" },
    passedDraws: [{ tileIndex: 14, count: 1 }],
  });
});

it("起步即获放行，行军者离开街亭才摸牌，只在仍待应答的凉州暂驻", async () => {
  using run = march(0);
  await run.submit({ type: "rollAndMove" });
  await run.submit({ type: "respondReaction", seat: 1, use: false });
  const stops: number[] = [];
  const unsubscribe = useFxStore.subscribe(
    (s) => s.marchReadout,
    (readout) => {
      if (readout?.stage === "inspection") stops.push(readout.tileIndex);
    },
  );
  try {
    for (const walked of [0, 1, 2, 3, 4]) {
      expect(useFxStore.getState().marchReadout).toMatchObject({
        stage: "moving",
        walked,
        passedDraws: walked < 3 ? [] : [{ tileIndex: 14, count: 1 }],
      });
      await run.step();
    }
    expect(stops).toEqual([16]);
    const approach = [12, 13, 14, 15, 16].map((tile) => run.board.positionOf(tile));
    expect(useFxStore.getState().marchReadout).toMatchObject({
      stage: "inspection",
      walked: 5,
      approach,
    });
    await run.submit({ type: "respondReaction", seat: 2, use: false });
    expect(useFxStore.getState().marchReadout).toMatchObject({
      stage: "moving",
      walked: 5,
      approach,
    });
    await run.step();
    expect(useFxStore.getState().marchArrival).toMatchObject({
      stage: "arrived",
      walked: 6,
      tileIndex: 17,
      passedDraws: [{ tileIndex: 14, count: 1 }],
    });
  } finally {
    unsubscribe();
  }
});
