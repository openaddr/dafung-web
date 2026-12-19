import { afterAll, beforeAll, expect, it } from "bun:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { TokenLayer } from "@app/components/board/TokenLayer";
import { BoardHost } from "@app/components/board/boardHost";
import { readBoardOccupancy } from "@app/components/board/board-occupancy";
import { computeBoardLayout, type CityCenters } from "@app/components/board/board-viewport";
import { TOKEN_SLOT_OFFSETS } from "@dafung/core/engine/constants";
import { useFxStore } from "@app/fx/fxStore";
import { resetFxOrchestration } from "@app/fx/orchestrator";
import { MARCH, nextFrame } from "@app/fx/timings";
import { startFrameDiag } from "@app/frameDiag";
import { SnapshotEffects } from "@app/net/snapshot-effects";
import { MarchPanel } from "@app/screens/game/MarchPanel";
import { useNetStore } from "@app/store/netStore";
import { GameEngine, type GameCommand } from "@dafung/core/engine/authority";
import { loadMap, type LoadedMap } from "@dafung/core/engine/board-loader";
import { createDice } from "@dafung/core/engine/dice";
import {
  armPhase,
  giveJinnang,
  grantProperty,
  pinDice,
  placePlayer,
  setJinnangPiles,
} from "@dafung/core/engine/planter";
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
  const { centers } = computeBoardLayout(board, { mapId: engine.mapId, width: 421, height: 273 });
  function MapView({ positions }: { positions: CityCenters }) {
    const marching = useFxStore((s) => s.marching);
    const seatBoard = readSeatBoard(replica.snapshot.players, map);
    return (
      <>
        <BoardHost id="bv-flow" />
        <TokenLayer
          centers={positions}
          cities={[]}
          players={seatBoard.seats}
          setupUnselected={false}
          skipTokenIds={marching}
        />
        <MarchPanel snapshot={replica.snapshot} board={board} />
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
  return {
    clock,
    host,
    effects,
    centers,
    async submit(command: GameCommand) {
      const from = replica.snapshot.players.map((player) => player.position);
      expect(engine.submitCommand(command)).toBeUndefined();
      applySeatEventsForTest(replica, engine, 0);
      await act(async () => {
        useNetStore.getState().pushEventBatch(replica.snapshot.events);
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

function guanzhong() {
  const map = loadMap(mapData);
  const { board, catalog } = map;
  const engine = new GameEngine(board, catalog, createDice(7), {
    mapId: "guanzhong",
    seats: ["魏", "蜀", "吴"].map((guohao) => ({ name: guohao, guohao, isBot: false })),
    targetNetWorth: 30_000,
    startingCash: 10_000,
    startingTreasures: 0,
  });
  return { map, engine };
}

function delayFirstPaint(view: ReturnType<typeof mountMarch>, playerId: string) {
  view.relayout(view.centers);
  const pawn = view.host.querySelector<HTMLElement>(`[data-token-player="${playerId}"]`)!;
  // happy-dom 创建动画即开跑。让棋子的合成层晚一帧才给出实际起步时刻。
  const frame = Promise.withResolvers<void>();
  const animate = pawn.animate.bind(pawn);
  pawn.animate = (...args) => {
    const animation = animate(...args);
    animation.pause();
    Object.defineProperty(animation, "ready", {
      value: frame.promise.then(() => {
        if (animation.playState === "paused") animation.play();
        return animation;
      }),
    });
    return animation;
  };
  return { pawn, draw: () => act(async () => frame.resolve()) };
}

function captureFrames() {
  const frames = startFrameDiag();
  return { collect: frames.collect, [Symbol.dispose]: frames.stop };
}

it("单格行军等到棋子可绘制才起步，首帧前的长停不计入路迹和步数", async () => {
  const { map, engine } = guanzhong();
  armPhase(engine, { phase: "Playing", activeIndex: 0, turnPhase: "Roll" });
  placePlayer(engine, 0, 11);
  pinDice(engine, "march", [1]);
  using view = mountMarch(map, engine);
  using frames = captureFrames();
  const { pawn, draw } = delayFirstPaint(view, engine.players[0].id);
  await view.submit({ type: "rollAndMove" });
  await act(nextFrame);
  await view.clock.advance(661, { stalled: true });
  await draw();
  const [travel] = pawn.getAnimations();
  const duration = Number(travel.effect!.getTiming().duration);
  const half = Math.floor(duration / 2);
  await view.clock.advance(half);
  await act(nextFrame);
  expect(travel.currentTime).toBe(half);
  const [road] = view.host.querySelector("#bv-flow svg")!.getAnimations();
  const [counter] = view.host.querySelector(".march-step-strip")!.getAnimations();
  expect(road.currentTime).toBe(half);
  expect(counter.currentTime).toBe(half);
  expect(useFxStore.getState().marchReadout).toMatchObject({ stage: "moving", walked: 0 });
  await view.clock.advance(Math.ceil(duration) - half);
  expect(pawn.dataset.pawnTile).toBe("12");
  expect(pawn.getAnimations()).toHaveLength(0);
  expect(frames.collect().marches).toMatchObject([
    {
      from: 11,
      to: 12,
      receivedAt: 0,
      playback: { readyAt: 661, startTime: 661, scale: 1 },
      firstPosition: { from: 11, to: 12 },
      end: { reason: "complete" },
    },
  ]);
});

it("棋子首帧之前操作立即落位并交还队列，迟到的帧不能重开行军", async () => {
  const { map, engine } = guanzhong();
  armPhase(engine, { phase: "Playing", activeIndex: 0, turnPhase: "Roll" });
  placePlayer(engine, 0, 11);
  pinDice(engine, "march", [5]);
  using view = mountMarch(map, engine);
  using frames = captureFrames();
  const { pawn, draw } = delayFirstPaint(view, engine.players[0].id);
  await view.submit({ type: "rollAndMove" });
  await act(nextFrame);
  act(() => view.effects.alignMarch(0));
  await view.clock.settle();
  expect(view.effects.playing).toBe(false);
  expect(pawn.dataset.pawnTile).toBe("16");
  await draw();
  expect(pawn.getAnimations()).toHaveLength(0);
  expect(view.host.querySelector("#bv-flow")!.children).toHaveLength(0);
  expect(useFxStore.getState().marchReadout).toMatchObject({ stage: "arrived", walked: 5 });
  expect(frames.collect().marches).toMatchObject([{ end: { reason: "aligned" } }]);
});

it("临淄至汉中跨过长帧，读数跟棋子在下邳和长安同时换格，沿途摸牌各一次", async () => {
  const { map, engine } = guanzhong();
  armPhase(engine, { phase: "Playing", activeIndex: 0, turnPhase: "AwaitingJinnang" });
  placePlayer(engine, 0, 4);
  giveJinnang(engine, 0, ["急行令"]);
  setJinnangPiles(engine, ["寻宝", "投石"], []);
  for (const tile of [6, 9]) grantProperty(engine, 0, map.board.at(tile).propertyId, 1);
  pinDice(engine, "march", [6]);
  expect(
    engine.submitCommand({ type: "useJinnang", cardId: "急行令", handIndex: 0 }),
  ).toBeUndefined();
  using view = mountMarch(map, engine);
  await view.submit({ type: "rollAndMove" });
  await act(nextFrame);
  const pawn = view.host.querySelector<HTMLElement>(".bv-token-marching")!;
  const [travel] = pawn.getAnimations();
  const route = travel.effect as KeyframeEffect;
  const label = view.host.querySelector('[aria-label="已走 0 格，计划 7 格"]')!;
  // 定时器尚未执行，合成层已有与棋子共用时间轴的过格读数。
  const [counter] = Array.from(label.querySelectorAll("*")).flatMap((node) => node.getAnimations());
  expect(counter).toBeDefined();
  const steps = counter.effect as KeyframeEffect;
  expect(counter.startTime).toBe(travel.startTime);
  expect(steps.getTiming().duration).toBe(route.getTiming().duration);
  const flow = view.host.querySelector("#bv-flow")!;
  const toXuchang = flow.children[2];
  expect(toXuchang).toBeDefined();
  const [trace] = toXuchang.getAnimations();
  expect(trace.startTime).toBe(travel.startTime);
  expect(trace.effect!.getTiming().delay).toBeCloseTo(
    route.getKeyframes()[2].computedOffset * Number(route.getTiming().duration),
  );
  for (const [ms, walked] of [
    [1000, 2],
    [1850, 6],
  ]) {
    await view.clock.advance(ms, { stalled: true });
    expect(counter.currentTime).toBe(travel.currentTime);
    const step = steps.getKeyframes()[walked];
    expect(step.computedOffset).toBe(route.getKeyframes()[walked].computedOffset);
    expect(step.transform).toBe(walked === 2 ? "translateY(-200%)" : "translateY(-600%)");
    expect(step.easing).toBe("step-end");
    expect(label.getAttribute("aria-label")).toBe(`已走 ${walked} 格，计划 7 格`);
    expect(readBoardOccupancy(flow, flow).occupied).toHaveLength(walked + 1);
  }
  expect(useFxStore.getState().marchReadout).toMatchObject({
    stage: "moving",
    passedDraws: [{ tileIndex: 6 }, { tileIndex: 9 }],
  });
  expect(pawn.getAnimations()).toEqual([travel]);
  await view.clock.advance(MARCH.maxSegMs);
  expect(pawn.dataset.pawnTile).toBe("11");
  expect(counter.playState).toBe("idle");
});

it("同城出发途中改变城距，沿当前路迹续走，提前对齐只留实际抵达的末段", async () => {
  const { map, engine } = guanzhong();
  const { board } = map;
  armPhase(engine, { phase: "Playing", activeIndex: 0, turnPhase: "Roll" });
  const origin = 11;
  const steps = 6;
  const landing = origin + steps;
  for (const seat of [0, 1, 2]) placePlayer(engine, seat, origin);
  pinDice(engine, "march", [steps]);
  using view = mountMarch(map, engine);
  const { host, effects, clock } = view;
  await view.submit({ type: "rollAndMove" });
  await act(nextFrame);
  const flow = host.querySelector("#bv-flow")!;
  // 未起步的路段不参与亮牌与操作避让。
  expect(readBoardOccupancy(flow, flow).occupied).toHaveLength(1);
  const road = flow.firstElementChild as SVGSVGElement;
  const pawn = host.querySelector<HTMLElement>(".bv-token-marching")!;
  // happy-dom 不渲染像素，直接检查提交给合成层的路径与受控时钟。
  // 只用定时器逐格写终点，在起点、转角和尾段都没有在途位移。
  const [travel] = pawn.getAnimations();
  expect(travel).toBeDefined();
  const effect = travel.effect as KeyframeEffect;
  const duration = effect.getKeyframes()[1].computedOffset * Number(effect.getTiming().duration);
  const half = Math.floor(duration / 2);
  await clock.advance(half);
  expect(Number(travel.currentTime)).toBeGreaterThan(0);
  expect(Number(travel.currentTime)).toBeLessThan(duration);
  const { centers: shifted } = computeBoardLayout(board, {
    mapId: "guanzhong",
    width: 560,
    height: 286,
  });
  view.relayout(shifted);
  expect(pawn.getAnimations()).toEqual([travel]);
  expect(travel.currentTime).toBe(half);
  expect(
    effect
      .getKeyframes()
      .slice(1, -1)
      .map((frame) => frame.transform),
  ).toEqual(shifted.slice(origin + 1, landing).map(({ x, y }) => `translate(${x}px, ${y}px)`));
  expect(flow.firstElementChild).toBe(road);
  expect(parseFloat(road.style.left)).toBeCloseTo(shifted[origin].x);
  expect(parseFloat(host.querySelector<HTMLElement>(".bv-march-origin")!.style.top)).toBeCloseTo(
    shifted[origin].y,
  );
  // JS 计时器已到，但文档动画仍停在上一帧，不能提前过城。
  const { timeline } = document;
  Object.defineProperty(timeline, "currentTime", {
    configurable: true,
    value: timeline.currentTime,
  });
  try {
    await clock.advance(Math.ceil(duration) - half);
    expect(useFxStore.getState().marchReadout).toMatchObject({ walked: 0 });
  } finally {
    Reflect.deleteProperty(timeline, "currentTime");
  }
  await clock.advance(Math.ceil(duration) - half);
  expect(useFxStore.getState().marchReadout).toMatchObject({ walked: 1 });
  expect(readBoardOccupancy(flow, flow).occupied).toHaveLength(2);
  act(() => effects.alignMarch(0));
  expect(flow.children).toHaveLength(0);
  expect(pawn.getAnimations()).toHaveLength(0);
  expect(pawn.dataset.pawnTile).toBe(String(landing));
  expect(pawn.style.transform).toBe(
    `translate(${shifted[landing].x + TOKEN_SLOT_OFFSETS[0].x}px, ${shifted[landing].y + TOKEN_SLOT_OFFSETS[0].y}px)`,
  );
  const last = host.querySelectorAll<SVGSVGElement>("#bv-tokens .bv-march-road");
  expect(last).toHaveLength(1);
  expect(parseFloat(last[0].style.left)).toBeCloseTo(shifted[landing - 1].x);
  await clock.advance(MARCH.maxSegMs);
  expect(flow.children).toHaveLength(0);
});

it.each(["看完", "查上一回合"] as const)(
  "额外回合的单格行军先到包，%s都从前次落点接续",
  async (action) => {
    const { map, engine } = guanzhong();
    armPhase(engine, { phase: "Playing", activeIndex: 0, turnPhase: "AwaitingJinnang" });
    placePlayer(engine, 0, 11);
    giveJinnang(engine, 0, ["挟天子以令诸侯"]);
    grantProperty(engine, 0, map.board.at(13).propertyId, 4);
    pinDice(engine, "march", [2, 1]);
    expect(engine.submitCommand({ type: "useJinnang", cardId: "挟天子以令诸侯" })).toBeUndefined();
    const firstTurn = engine.turnNumber;
    using view = mountMarch(map, engine);
    await view.submit({ type: "rollAndMove" });
    await act(nextFrame);
    const pawn = view.host.querySelector<HTMLElement>(
      `[data-token-player="${engine.players[0].id}"]`,
    )!;
    const [first] = pawn.getAnimations();
    await view.clock.advance(MARCH.maxSegMs / 2);
    await view.submit({ type: "useJinnang", cardId: null });
    await view.submit({ type: "rollAndMove" });
    expect(engine.activePlayer.position).toBe(14);
    expect(pawn.getAnimations()[0]).toBe(first);
    if (action === "查上一回合") {
      act(() => view.effects.alignMarch(0, firstTurn));
      await view.clock.settle();
    } else {
      await view.clock.advance(MARCH.maxSegMs);
      expect(useFxStore.getState().marchReadout).toMatchObject({ turn: firstTurn, walked: 1 });
      await view.clock.advance(MARCH.maxSegMs);
    }
    await act(nextFrame);
    const [next] = pawn.getAnimations();
    expect(next).toBeDefined();
    expect(next).not.toBe(first);
    const firstFrames = (first.effect as KeyframeEffect).getKeyframes();
    const secondFrames = (next.effect as KeyframeEffect).getKeyframes();
    expect(secondFrames[0].transform).toBe(firstFrames.at(-1)!.transform);
    await view.clock.advance(MARCH.maxSegMs / 2);
    expect(Number(next.currentTime)).toBeGreaterThan(0);
    expect(Number(next.currentTime)).toBeLessThan(Number(next.effect!.getTiming().duration));
    expect(pawn.dataset.pawnTile).toBeUndefined();
    await view.clock.advance(MARCH.maxSegMs / 2);
    expect(pawn.dataset.pawnTile).toBe("14");
    expect(pawn.getAnimations()).toHaveLength(0);
  },
);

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
  await view.submit({ type: "rollAndMove" });
  const pawn = view.host.querySelector<HTMLElement>(".bv-token-marching")!;
  const origin = pawn.style.transform;
  await act(nextFrame);
  const [travel] = pawn.getAnimations();
  const route = (travel.effect as KeyframeEffect).getKeyframes();
  expect(route[0].transform).toBe(origin);
  expect(route[1].transform).not.toBe(origin);
  expect(route.at(-1)!.transform).toBe(origin);
  act(() => view.effects.alignMarch(mover));
  expect(pawn.dataset.pawnTile).toBe(String(capital));
  expect(pawn.style.transform).toBe(origin);
  await act(nextFrame);
  expect(pawn.style.transform).toBe(origin);
});
