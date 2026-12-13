import { afterAll, beforeAll, expect, it } from "bun:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { BoardView } from "@app/components/board/BoardView";
import { useFxStore } from "@app/fx/fxStore";
import { resetFxOrchestration } from "@app/fx/orchestrator";
import { MARCH, nextFrame } from "@app/fx/timings";
import { SnapshotEffects } from "@app/net/snapshot-effects";
import { useNetStore } from "@app/store/netStore";
import { GameEngine } from "@dafung/core/engine/authority";
import { loadMap } from "@dafung/core/engine/board-loader";
import { createDice } from "@dafung/core/engine/dice";
import { armPhase, pinDice, placePlayer } from "@dafung/core/engine/planter";
import { readSeatBoard } from "@dafung/core/protocol/seat-queries";
import mapData from "../../packages/core/maps/guanzhong.json";
import { applySeatEventsForTest, seatReplicaForTest } from "../online/seat-replica-fixture";
import { installControlledClock } from "./controlled-clock";
import { ensureHappyDom, releaseHappyDom } from "./happy-dom-register";

beforeAll(ensureHappyDom);
afterAll(releaseHappyDom);

it("成都出发走完一格后提前对齐，立即撤下途中路迹，只留函谷关的末段", async () => {
  const map = loadMap(mapData);
  const { board, catalog } = map;
  const engine = new GameEngine(board, catalog, createDice(7), {
    seats: ["魏", "蜀", "吴"].map((guohao) => ({ name: guohao, guohao, isBot: false })),
    targetNetWorth: 30_000,
    startingCash: 10_000,
    startingTreasures: 0,
  });
  armPhase(engine, { phase: "Playing", activeIndex: 0, turnPhase: "Roll" });
  for (const seat of [0, 1, 2]) placePlayer(engine, seat, 11);
  pinDice(engine, "march", [6]);
  resetFxOrchestration();
  const replica = seatReplicaForTest(engine, 0);
  const effects = new SnapshotEffects(
    () => ({ ...replica.snapshot, board }),
    () => 0,
  );
  const clock = installControlledClock({ monotonic: true });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    const from = replica.snapshot.players.map((player) => player.position);
    expect(engine.submitCommand({ type: "rollAndMove" })).toBeUndefined();
    applySeatEventsForTest(replica, engine, 0);
    useNetStore.getState().pushEventBatch(replica.snapshot.events);
    const seatBoard = readSeatBoard(replica.snapshot.players, map);
    function MapView() {
      const marching = useFxStore((s) => s.marching);
      return <BoardView board={board} seatBoard={seatBoard} skipTokenIds={marching} />;
    }
    await act(async () => {
      effects.play(from, null, null);
      root.render(<MapView />);
    });
    await act(nextFrame);
    const activeRoads = host.querySelector("#bv-flow")!.children;
    expect(activeRoads).toHaveLength(1);
    await clock.advance(MARCH.maxSegMs);
    expect(activeRoads).toHaveLength(2);
    act(() => effects.alignMarch(0));
    expect(activeRoads).toHaveLength(0);
    expect(useFxStore.getState().marchArrival?.lastRoad).toEqual([
      board.positionOf(16),
      board.positionOf(17),
    ]);
    await clock.advance(MARCH.maxSegMs);
    expect(activeRoads).toHaveLength(0);
  } finally {
    act(() => root.unmount());
    effects.dropStalledBatch();
    resetFxOrchestration();
    useNetStore.getState().reset();
    host.remove();
    clock.restore();
  }
});
