import { afterAll, beforeAll, expect, it } from "bun:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { TokenLayer } from "@app/components/board/TokenLayer";
import { BoardHost } from "@app/components/board/boardHost";
import { computeBoardLayout, type CityCenters } from "@app/components/board/board-viewport";
import { TOKEN_SLOT_OFFSETS } from "@dafung/core/engine/constants";
import { useFxStore } from "@app/fx/fxStore";
import { resetFxOrchestration } from "@app/fx/orchestrator";
import { MARCH, nextFrame } from "@app/fx/timings";
import { SnapshotEffects } from "@app/net/snapshot-effects";
import { useNetStore } from "@app/store/netStore";
import { GameEngine } from "@dafung/core/engine/authority";
import { loadMap, type LoadedMap } from "@dafung/core/engine/board-loader";
import { createDice } from "@dafung/core/engine/dice";
import { armPhase, giveJinnang, pinDice, placePlayer } from "@dafung/core/engine/planter";
import { readSeatBoard } from "@dafung/core/protocol/seat-queries";
import zhongyuan from "../../packages/core/maps/zhongyuan.json";
import mapData from "../../packages/core/maps/guanzhong.json";
import { applySeatEventsForTest, seatReplicaForTest } from "../online/seat-replica-fixture";
import { installControlledClock } from "./controlled-clock";
import { ensureHappyDom, releaseHappyDom } from "./happy-dom-register";

beforeAll(ensureHappyDom);
afterAll(releaseHappyDom);

function mountMarch(map: LoadedMap, engine: GameEngine) {
  const { board } = map;
  const replica = seatReplicaForTest(engine, 0);
  const from = replica.snapshot.players.map((player) => player.position);
  expect(engine.submitCommand({ type: "rollAndMove" })).toBeUndefined();
  applySeatEventsForTest(replica, engine, 0);
  const seatBoard = readSeatBoard(replica.snapshot.players, map);
  const { centers } = computeBoardLayout(board, { mapId: engine.mapId, width: 421, height: 273 });
  const svgRef = { current: null };
  function MapView({ positions }: { positions: CityCenters }) {
    const marching = useFxStore((s) => s.marching);
    return (
      <>
        <BoardHost id="bv-flow" svgRef={svgRef} />
        <TokenLayer
          centers={positions}
          cities={[]}
          players={seatBoard.seats}
          setupUnselected={false}
          skipTokenIds={marching}
          svgRef={svgRef}
        />
      </>
    );
  }
  resetFxOrchestration();
  const effects = new SnapshotEffects(
    () => ({ ...replica.snapshot, board }),
    () => 0,
  );
  const clock = installControlledClock({ monotonic: true });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  useNetStore.getState().pushEventBatch(replica.snapshot.events);
  return {
    clock,
    host,
    effects,
    async start() {
      await act(async () => {
        effects.play(from, null, null);
        root.render(<MapView positions={centers} />);
      });
    },
    relayout(positions: CityCenters) {
      act(() => root.render(<MapView positions={positions} />));
    },
    [Symbol.dispose]() {
      act(() => root.unmount());
      effects.dropStalledBatch();
      resetFxOrchestration();
      useNetStore.getState().reset();
      host.remove();
      clock.restore();
    },
  };
}

it("同城出发途中改变城距，沿当前路迹续走，提前对齐只留实际抵达的末段", async () => {
  const map = loadMap(mapData);
  const { board, catalog } = map;
  const engine = new GameEngine(board, catalog, createDice(7), {
    mapId: "guanzhong",
    seats: ["魏", "蜀", "吴"].map((guohao) => ({ name: guohao, guohao, isBot: false })),
    targetNetWorth: 30_000,
    startingCash: 10_000,
    startingTreasures: 0,
  });
  armPhase(engine, { phase: "Playing", activeIndex: 0, turnPhase: "Roll" });
  const origin = 11;
  const steps = 6;
  const landing = origin + steps;
  for (const seat of [0, 1, 2]) placePlayer(engine, seat, origin);
  pinDice(engine, "march", [steps]);
  using view = mountMarch(map, engine);
  const { host, effects, clock } = view;
  await view.start();
  await act(nextFrame);
  const activeRoads = host.querySelector("#bv-flow")!.children;
  expect(activeRoads).toHaveLength(1);
  const road = activeRoads[0] as SVGSVGElement;
  const pawn = host.querySelector<HTMLElement>(".bv-token-marching")!;
  const duration = parseFloat(road.style.animationDuration);
  const half = Math.floor(duration / 2);
  await clock.advance(half);
  const { centers: shifted } = computeBoardLayout(board, {
    mapId: "guanzhong",
    width: 560,
    height: 286,
  });
  view.relayout(shifted);
  const next = shifted[origin + 1];
  expect(pawn.style.transform).toBe(`translate(${next.x}px, ${next.y}px)`);
  expect(pawn.style.transitionDelay).toBe(`-${half}ms`);
  expect(activeRoads[0]).toBe(road);
  expect(parseFloat(road.style.left)).toBeCloseTo(shifted[origin].x);
  expect(parseFloat(host.querySelector<HTMLElement>(".bv-march-origin")!.style.top)).toBeCloseTo(
    shifted[origin].y,
  );
  await clock.advance(Math.ceil(duration) - half);
  expect(activeRoads).toHaveLength(2);
  act(() => effects.alignMarch(0));
  expect(activeRoads).toHaveLength(0);
  expect(pawn.style.transitionDelay).toBe("");
  expect(pawn.dataset.pawnTile).toBe(String(landing));
  expect(pawn.style.transform).toBe(
    `translate(${shifted[landing].x + TOKEN_SLOT_OFFSETS[0].x}px, ${shifted[landing].y + TOKEN_SLOT_OFFSETS[0].y}px)`,
  );
  const last = host.querySelectorAll<SVGSVGElement>("#bv-tokens .bv-march-road");
  expect(last).toHaveLength(1);
  expect(parseFloat(last[0].style.left)).toBeCloseTo(shifted[landing - 1].x);
  await clock.advance(MARCH.maxSegMs);
  expect(activeRoads).toHaveLength(0);
});

it("中原争霸走满一圈回都，首段提前对齐立即回到原都槽位", async () => {
  const map = loadMap(zhongyuan);
  const engine = new GameEngine(map.board, map.catalog, createDice(7), {
    mapId: "zhongyuan",
    seats: ["魏", "蜀"].map((guohao) => ({ name: guohao, guohao, isBot: false })),
    targetNetWorth: 30_000,
    startingCash: 10_000,
    startingTreasures: 0,
  });
  engine.beginCapitalSelection();
  while (engine.phase === "Setup") {
    expect(engine.pickCapital(engine.currentSetupPlayerIndex, engine.offeredCapitals[0]).ok).toBe(
      true,
    );
  }
  const mover = engine.activeIndex;
  const capital = engine.players[mover].position;
  giveJinnang(engine, 1 - mover, []);
  giveJinnang(engine, mover, ["急行令", "急行令"]);
  armPhase(engine, { turnPhase: "AwaitingJinnang" });
  pinDice(engine, "march", [6]);
  for (const handIndex of [1, 0]) {
    expect(
      engine.submitCommand({ type: "useJinnang", cardId: "急行令", handIndex }),
    ).toBeUndefined();
  }
  using view = mountMarch(map, engine);
  await view.start();
  const pawn = view.host.querySelector<HTMLElement>(".bv-token-marching")!;
  const origin = pawn.style.transform;
  await act(nextFrame);
  expect(pawn.style.transform).not.toBe(origin);
  act(() => view.effects.alignMarch(mover));
  expect(pawn.dataset.pawnTile).toBe(String(capital));
  expect(pawn.style.transform).toBe(origin);
  await act(nextFrame);
  expect(pawn.style.transform).toBe(origin);
});
