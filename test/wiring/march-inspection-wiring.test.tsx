import { afterAll, beforeAll, expect, it } from "bun:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { TokenLayer } from "@app/components/board/TokenLayer";
import { computeBoardLayout } from "@app/components/board/board-viewport";
import { useFxStore } from "@app/fx/fxStore";
import { resetFxOrchestration } from "@app/fx/orchestrator";
import { marchInspectionOf } from "@app/fx/presentation";
import { visibleWarReport } from "@app/fx/recent-broadcast";
import { MARCH, nextFrame } from "@app/fx/timings";
import { restoreMarch } from "@app/fx/useMarch";
import { SnapshotEffects } from "@app/net/snapshot-effects";
import { MarchPanel } from "@app/screens/game/MarchPanel";
import { useNetStore } from "@app/store/netStore";
import { GameEngine, type GameCommand } from "@dafung/core/engine/authority";
import { loadMap } from "@dafung/core/engine/board-loader";
import { createDice } from "@dafung/core/engine/dice";
import { readWarReport } from "@dafung/core/protocol/seat-queries";
import { projectSeatSummary } from "@dafung/core/room/seat-projection";
import {
  armPhase,
  giveJinnang,
  grantProperty,
  pinDice,
  placePlayer,
} from "@dafung/core/engine/planter";
import mapData from "../../packages/core/maps/guanzhong.json";
import { applySeatEventsForTest, seatReplicaForTest } from "../online/seat-replica-fixture";
import { installControlledClock } from "./controlled-clock";
import { ensureHappyDom, releaseHappyDom } from "./happy-dom-register";

beforeAll(ensureHappyDom);
afterAll(releaseHappyDom);

function march(viewer: number, earlierWuCity = false) {
  const { board, catalog } = loadMap(mapData);
  let { centers } = computeBoardLayout(board, { mapId: "guanzhong", width: 421, height: 273 });
  const engine = new GameEngine(board, catalog, createDice(7), {
    seats: ["魏", "蜀", "吴"].map((guohao) => ({ name: guohao, guohao, isBot: false })),
    targetNetWorth: 30_000,
    startingCash: 10_000,
    startingTreasures: 0,
  });
  armPhase(engine, { phase: "Playing", activeIndex: 0, turnPhase: "Roll" });
  // 从倒数第五城启程，蜀城到吴城的余段恰好跨过地图首尾。
  const route = Array.from({ length: 7 }, (_, step) => board.at(step - 5));
  const [start, , , own, first, second] = route;
  placePlayer(engine, 0, start.index);
  grantProperty(engine, 0, own.propertyId, 1);
  grantProperty(engine, 1, first.propertyId, 1);
  grantProperty(engine, 2, second.propertyId, 1);
  if (earlierWuCity) grantProperty(engine, 2, route[2].propertyId, 1);
  giveJinnang(engine, 1, ["半路杀出"]);
  giveJinnang(engine, 2, ["半路杀出"]);
  pinDice(engine, "march", [6]);

  resetFxOrchestration();
  let replica = seatReplicaForTest(engine, viewer);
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
      <>
        <TokenLayer
          centers={centers}
          players={replica.snapshot.players}
          setupUnselected={false}
          skipTokenIds={marching}
          cities={[]}
        />
        <aside>
          <MarchPanel snapshot={replica.snapshot} board={board} />
        </aside>
      </>
    );
  }
  return {
    route,
    get status() {
      return host.querySelector("aside")!.textContent;
    },
    get reportedStop() {
      const { log } = projectSeatSummary(engine, viewer);
      const { strike, progress } = useFxStore.getState();
      return visibleWarReport(
        readWarReport(log),
        log,
        fx.broadcasts.store.getState(),
        strike,
        progress,
      ).some(({ offset }) =>
        log[offset].broadcast?.some(
          (event) => event.kind === "marchArrived" && event.interceptedBy,
        ),
      );
    },
    reconnect() {
      centers = computeBoardLayout(board, { mapId: "guanzhong", width: 648, height: 319 }).centers;
      act(() => {
        fx.resetEventFace("reconnect");
        replica = seatReplicaForTest(engine, viewer);
        fx.broadcasts.calibrate(replica.snapshot, board);
        restoreMarch(replica.snapshot, board);
        root.render(<Pawns />);
      });
      const origin = host.querySelector<HTMLElement>(".bv-march-origin")!;
      expect(parseFloat(origin.style.left)).toBeCloseTo(centers[start.index].x);
      expect(host.querySelectorAll(".bv-march-road")).toHaveLength(4);
      expect(useFxStore.getState().marching.size).toBe(0);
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
          before,
        );
        root.render(<Pawns />);
      });
    },
    async step() {
      await act(nextFrame);
      await clock.frames(MARCH.maxSegMs);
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

it("行军中重连后立即接收首座拦检城拦停，不等旧路段结束，也不再出现暂驻", async () => {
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
    targetTileIndex: run.route[4].index,
  });
  const arrived = useFxStore.getState().marchReadout;
  expect(arrived).toMatchObject({
    stage: "arrived",
    tileIndex: run.route[4].index,
    interceptedBy: { guohao: "蜀", cardId: "半路杀出" },
  });
  await run.step();
  expect(useFxStore.getState().marchReadout).toBe(arrived);
});

it("走完一格收到半路杀出，旁观席看完到首座拦检城的四格才闭环", async () => {
  using run = march(2);
  await run.submit({ type: "rollAndMove" });
  await run.step();
  await run.submit({
    type: "respondReaction",
    seat: 1,
    use: true,
    cardId: "半路杀出",
    handIndex: 0,
    targetTileIndex: run.route[4].index,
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
    tileIndex: run.route[4].index,
    interceptedBy: { guohao: "蜀", cardId: "半路杀出" },
  });
});

it("吴指定后城，蜀放行后才走完余段，旁观席在落点同时见到亮牌和扣牌", async () => {
  using run = march(0, true);
  const wuHand = () =>
    useFxStore.getState().pendingSeatChanges.find(({ seat, hand }) => seat === 2 && hand)?.hand;
  await run.submit({ type: "rollAndMove" });
  await run.submit({
    type: "respondReaction",
    seat: 2,
    use: true,
    cardId: "半路杀出",
    handIndex: 0,
    targetTileIndex: run.route[5].index,
  });
  expect(useFxStore.getState().publicCards).toBeNull();
  expect(wuHand()).toBeUndefined();
  run.reconnect();
  await run.submit({ type: "respondReaction", seat: 1, use: false });
  expect(useFxStore.getState().marchReadout).toMatchObject({ stage: "moving", walked: 4 });
  expect(useFxStore.getState().publicCards).toBeNull();
  expect(run.reportedStop).toBe(false);
  expect(wuHand()).toMatchObject({ count: 1, change: { kind: "spend" } });
  expect(wuHand()?.change).not.toHaveProperty("handIndex", expect.any(Number));
  await run.step();
  expect(useFxStore.getState().publicCards?.table).toMatchObject({
    tileIndex: run.route[5].index,
    response: { seat: 2, cardId: "半路杀出" },
  });
  expect(run.reportedStop).toBe(true);
  expect(wuHand()).toBeUndefined();
});

it("起步即获放行，只在仍待应答的第二座城暂驻", async () => {
  using run = march(0);
  await run.submit({ type: "rollAndMove" });
  expect(run.status).toContain("蜀");
  expect(run.status).not.toContain("半路杀出");
  await run.submit({ type: "respondReaction", seat: 1, use: false });
  expect(run.status).not.toContain("蜀");
  expect(run.status).toContain("吴");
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
      });
      await run.step();
    }
    expect(stops).toEqual([run.route[5].index]);
    const approach = run.route.slice(1, 6).map((tile) => tile.index);
    expect(useFxStore.getState().marchReadout).toMatchObject({
      stage: "inspection",
      walked: 5,
      approach,
    });
    expect(run.status).toContain("吴");
    await run.submit({ type: "respondReaction", seat: 2, use: false });
    expect(run.status).not.toContain("吴");
    expect(useFxStore.getState().marchReadout).toMatchObject({
      stage: "moving",
      walked: 5,
      approach,
    });
    await run.step();
    expect(useFxStore.getState().marchArrival).toMatchObject({
      stage: "arrived",
      walked: 6,
      tileIndex: run.route[6].index,
    });
  } finally {
    unsubscribe();
  }
});
