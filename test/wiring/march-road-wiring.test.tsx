import { afterAll, beforeAll, expect, it, spyOn } from "bun:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { TokenLayer } from "@app/components/board/TokenLayer";
import { BoardHost } from "@app/components/board/boardHost";
import { readBoardOccupancy } from "@app/components/board/board-occupancy";
import { computeBoardLayout, type CityCenters } from "@app/components/board/board-viewport";
import { TOKEN_SLOT_OFFSETS } from "@dafung/core/engine/constants";
import { readEffectCounts, useFxStore } from "@app/fx/fxStore";
import { resetFxOrchestration } from "@app/fx/orchestrator";
import { MARCH, nextFrame } from "@app/fx/timings";
import { syncMarchPosition } from "@app/fx/useMarch";
import { startFrameDiag } from "@app/frameDiag";
import { installMotionPreference } from "@app/hooks/use-media-query";
import { SnapshotEffects } from "@app/net/snapshot-effects";
import { ResourceMarch } from "@app/screens/game/MarchPanel";
import { useNetStore } from "@app/store/netStore";
import { GameEngine, type GameCommand } from "@dafung/core/engine/authority";
import { loadMap, type LoadedMap } from "@dafung/core/engine/board-loader";
import { createDice } from "@dafung/core/engine/dice";
import {
  armFirstTrend,
  armPhase,
  giveJinnang,
  grantProperty,
  pinDice,
  placePlayer,
  setCash,
  setTreasureDeck,
} from "@dafung/core/engine/planter";
import { createTreasureDeck } from "@dafung/core/engine/treasures";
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
        <ResourceMarch snapshot={replica.snapshot} board={board} order={null} />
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
      const before = replica.snapshot;
      const from = before.players.map((player) => player.position);
      expect(engine.submitCommand(command)).toBeUndefined();
      applySeatEventsForTest(replica, engine, 0);
      await act(async () => {
        useNetStore.getState().pushEventBatch(replica.snapshot.events);
        effects.play(from, null, before.pendingReaction, before);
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
  // WebView 可能先开跑，主线程很晚才收到就绪通知。这里只延迟通知，不替棋子暂停。
  const frame = Promise.withResolvers<void>();
  const animate = pawn.animate.bind(pawn);
  pawn.animate = (...args) => {
    const animation = animate(...args);
    Object.defineProperty(animation, "ready", { value: frame.promise.then(() => animation) });
    return animation;
  };
  const draw = () => act(async () => frame.resolve());
  // 冷启时就绪通知先到。绘制暂停期间计时器仍可唤醒，玩家也可能再次定位。
  async function stallAfterReady(ms: number, locate?: () => void) {
    const request = globalThis.requestAnimationFrame;
    const pending: FrameRequestCallback[] = [];
    globalThis.requestAnimationFrame = (callback) => pending.push(callback);
    try {
      await draw();
      await view.clock.advance(ms, { stalled: true });
      if (locate) act(locate);
    } finally {
      globalThis.requestAnimationFrame = request;
      for (const callback of pending) request(callback);
    }
    await act(nextFrame);
  }
  return { pawn, draw, stallAfterReady };
}

function captureFrames() {
  const frames = startFrameDiag(readEffectCounts);
  return { collect: frames.collect, [Symbol.dispose]: frames.stop };
}

it("WebView 没有 AbortSignal.any 时照常亮牌，从下邳走到长安后额外回合再到汉中", async () => {
  const { map, engine } = guanzhong();
  armPhase(engine, { phase: "Playing", activeIndex: 0, turnPhase: "AwaitingJinnang" });
  placePlayer(engine, 0, 6);
  setCash(engine, 0, 1360);
  giveJinnang(engine, 0, ["挟天子以令诸侯"]);
  pinDice(engine, "march", [4, 1]);
  using view = mountMarch(map, engine);
  const descriptor = Object.getOwnPropertyDescriptor(AbortSignal, "any")!;
  Reflect.deleteProperty(AbortSignal, "any");
  try {
    await view.submit({ type: "useJinnang", cardId: "挟天子以令诸侯" });
    expect(useFxStore.getState().publicCards?.table).toMatchObject({
      root: { cardId: "挟天子以令诸侯" },
    });
    await view.clock.frames(3000);
    await view.submit({ type: "rollAndMove" });
    expect(engine.players[0].position).toBe(10);
    await act(nextFrame);
    const pawn = view.host.querySelector<HTMLElement>(
      `[data-token-player="${engine.players[0].id}"]`,
    )!;
    await view.clock.frames(MARCH.maxSegMs);
    expect(useFxStore.getState().marchReadout).toMatchObject({
      stage: "moving",
      walked: 1,
      totalSteps: 4,
    });
    expect(Number(pawn.getAnimations()[0].currentTime)).toBeGreaterThan(0);
    await view.clock.frames(3 * MARCH.maxSegMs);
    expect(pawn.dataset.pawnTile).toBe("10");
    await view.submit({ type: "useJinnang", cardId: null });
    await view.submit({ type: "rollAndMove" });
    await act(nextFrame);
    await view.clock.frames(MARCH.maxSegMs);
    expect(pawn.dataset.pawnTile).toBe("11");
    expect(view.effects.playing).toBe(false);
  } finally {
    Object.defineProperty(AbortSignal, "any", descriptor);
  }
});

it("棋子启动位移报错时交还已确认的落点，下一席仍能行军", async () => {
  const { map, engine } = guanzhong();
  armPhase(engine, { phase: "Playing", activeIndex: 0, turnPhase: "Roll" });
  placePlayer(engine, 0, 4);
  placePlayer(engine, 1, 6);
  pinDice(engine, "march", [2, 1]);
  using view = mountMarch(map, engine);
  view.relayout(view.centers);
  const pawn = view.host.querySelector<HTMLElement>(
    `[data-token-player="${engine.players[0].id}"]`,
  )!;
  const failure = new Error("无法启动棋子位移");
  pawn.animate = () => {
    throw failure;
  };
  using report = spyOn(console, "error").mockImplementation(() => {});
  await view.submit({ type: "rollAndMove" });
  await act(nextFrame);
  expect(report).toHaveBeenCalledTimes(1);
  expect(report).toHaveBeenCalledWith(expect.any(String), failure);
  expect(pawn.dataset.pawnTile).toBe("6");
  expect(useFxStore.getState().marching.size).toBe(0);
  await view.submit({ type: "endDecision" });
  await view.submit({ type: "rollAndMove" });
  await act(nextFrame);
  await view.clock.frames(MARCH.maxSegMs);
  expect(useFxStore.getState().marchArrival).toMatchObject({ seat: 1, walked: 1 });
});

it("卧龙岗定位后，就绪至第一帧和下一帧各长停一次也不跳过首格", async () => {
  const { map, engine } = guanzhong();
  armPhase(engine, { phase: "Playing", activeIndex: 0, turnPhase: "Roll" });
  placePlayer(engine, 0, 13);
  pinDice(engine, "march", [6]);
  using view = mountMarch(map, engine);
  using frames = captureFrames();
  const mover = engine.players[0].id;
  const { pawn, stallAfterReady } = delayFirstPaint(view, mover);
  await view.submit({ type: "rollAndMove" });
  await act(nextFrame);
  act(() => syncMarchPosition(mover));
  await stallAfterReady(6620, () => syncMarchPosition(mover));
  expect(frames.collect().marches).toMatchObject([
    { firstPosition: { from: 13, to: 14, fraction: 0 } },
  ]);
  const [travel] = pawn.getAnimations();
  await view.clock.advance(1319, { stalled: true });
  await act(nextFrame);
  act(() => syncMarchPosition(mover));
  expect(Number(travel.currentTime)).toBeGreaterThan(0);
  expect(Number(travel.currentTime)).toBeLessThan(MARCH.maxSegMs);
  for (const selector of ["#bv-flow svg", ".march-step-strip"]) {
    const [animation] = view.host.querySelector(selector)!.getAnimations();
    expect(animation.currentTime).toBe(travel.currentTime);
  }
  expect(useFxStore.getState().marchReadout).toMatchObject({ walked: 0 });
  await view.clock.frames(MARCH.maxSegMs - Number(travel.currentTime));
  expect(useFxStore.getState().marchReadout).toMatchObject({
    walked: 1,
  });
});

it("减动从江州直达剑阁，行军交接期间棋子始终有位置", async () => {
  using _preference = { [Symbol.dispose]: installMotionPreference({ current: () => "0" }) };
  const { map, engine } = guanzhong();
  armPhase(engine, { phase: "Playing", activeIndex: 0, turnPhase: "Roll" });
  placePlayer(engine, 0, 20);
  pinDice(engine, "march", [2]);
  using view = mountMarch(map, engine);
  view.relayout(view.centers);
  const pawn = view.host.querySelector<HTMLElement>(
    `[data-token-player="${engine.players[0].id}"]`,
  )!;
  // 只看提交后的终点会漏掉交接时被清空的位移。减动下只允许出现起点和落点。
  const origin = pawn.style.transform;
  const positions = new Set<string>();
  const style = document.createElement("div").style;
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      style.cssText = record.oldValue!;
      positions.add(style.transform);
    }
  });
  observer.observe(pawn, { attributeFilter: ["style"], attributeOldValue: true });
  await view.submit({ type: "rollAndMove" });
  observer.disconnect();
  positions.add(pawn.style.transform);
  const { x, y } = view.centers[22];
  const landing = `translate(${x + TOKEN_SLOT_OFFSETS[0].x}px, ${y + TOKEN_SLOT_OFFSETS[0].y}px)`;
  expect(pawn.style.transform).toBe(landing);
  expect([...positions]).toEqual([origin, landing]);
});

it("单格行军等到棋子可绘制才起步，就绪前后的长停都不计入路迹和步数", async () => {
  const { map, engine } = guanzhong();
  armPhase(engine, { phase: "Playing", activeIndex: 0, turnPhase: "Roll" });
  placePlayer(engine, 0, 2);
  pinDice(engine, "march", [1]);
  using view = mountMarch(map, engine);
  using frames = captureFrames();
  const { pawn, stallAfterReady } = delayFirstPaint(view, engine.players[0].id);
  await view.submit({ type: "rollAndMove" });
  await act(nextFrame);
  await view.clock.advance(661, { stalled: true });
  await stallAfterReady(1083);
  const [travel] = pawn.getAnimations();
  const duration = Number(travel.effect!.getTiming().duration);
  const half = Math.floor(duration / 2);
  await view.clock.frames(half);
  await act(nextFrame);
  expect(travel.currentTime).toBe(half);
  const [road] = view.host.querySelector("#bv-flow svg")!.getAnimations();
  const [counter] = view.host.querySelector(".march-step-strip")!.getAnimations();
  expect(road.currentTime).toBe(half);
  expect(counter.currentTime).toBe(half);
  expect(useFxStore.getState().marchReadout).toMatchObject({ stage: "moving", walked: 0 });
  const finished = Promise.all([travel.finished, road.finished, counter.finished]);
  await view.clock.frames(Math.ceil(duration) - half);
  await finished;
  expect(pawn.dataset.pawnTile).toBe("3");
  expect(pawn.getAnimations()).toHaveLength(0);
  expect(frames.collect().marches).toMatchObject([
    {
      from: 2,
      to: 3,
      receivedAt: 0,
      playback: { readyAt: 661, startTime: 1744, scale: 1 },
      firstPosition: { from: 2, to: 3, fraction: 0 },
      end: { reason: "complete" },
    },
  ]);
});

it("卧龙岗起步前定位本席，就绪通知和文档帧滞后时仍从首格走到合肥", async () => {
  const { map, engine } = guanzhong();
  armPhase(engine, { phase: "Playing", activeIndex: 0, turnPhase: "Roll" });
  placePlayer(engine, 0, 13);
  pinDice(engine, "march", [6]);
  using view = mountMarch(map, engine);
  using frames = captureFrames();
  const mover = engine.players[0].id;
  const { pawn, draw } = delayFirstPaint(view, mover);
  await view.submit({ type: "rollAndMove" });
  await act(nextFrame);
  const [travel] = pawn.getAnimations();
  act(() => syncMarchPosition(mover));
  await view.clock.advance(1720, { stalled: true });
  expect(travel.currentTime).toBe(0);
  // 恢复时文档仍在上一帧。下一帧才追上单调时钟。
  const { timeline } = document;
  Object.defineProperty(timeline, "currentTime", { configurable: true, value: 1364 });
  try {
    await draw();
    await act(nextFrame);
  } finally {
    Reflect.deleteProperty(timeline, "currentTime");
  }
  expect(frames.collect().marches).toMatchObject([
    { firstPosition: { from: 13, to: 14, fraction: 0 } },
  ]);
  const [counter] = view.host.querySelector(".march-step-strip")!.getAnimations();
  const half = MARCH.maxSegMs / 2;
  await view.clock.frames(half);
  expect(travel.currentTime).toBe(half);
  expect(counter.currentTime).toBe(half);
  expect(useFxStore.getState().marchReadout).toMatchObject({ walked: 0 });
  await view.clock.frames(half);
  expect(useFxStore.getState().marchReadout).toMatchObject({
    walked: 1,
  });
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

function prepareMarchBonuses() {
  const { map, engine } = guanzhong();
  armPhase(engine, {
    phase: "Playing",
    activeIndex: 0,
    turnPhase: "AwaitingJinnang",
    round: 8,
    turnNumber: 22,
  });
  armFirstTrend(engine, "急行千里");
  placePlayer(engine, 0, 4);
  return { map, engine };
}

it.each(["逐格", "减动"] as const)(
  "%s行军时原骰和两项加步穿过拦检仍对应同一条驿道",
  async (mode) => {
    using _motion = {
      [Symbol.dispose]: installMotionPreference({ current: () => (mode === "减动" ? "0" : "1") }),
    };
    const { map, engine } = prepareMarchBonuses();
    giveJinnang(engine, 0, ["急行令"]);
    giveJinnang(engine, 1, ["半路杀出"]);
    grantProperty(engine, 1, map.board.at(6).propertyId, 1);
    pinDice(engine, "march", [1]);
    expect(engine.submitCommand({ type: "useJinnang", cardId: "急行令" })).toBeUndefined();
    using view = mountMarch(map, engine);
    const steps = (selector = "") =>
      Array.from(
        view.host.querySelectorAll<HTMLElement>("#bv-tokens [data-march-step]" + selector),
        (mark) => mark.dataset.marchStep,
      );
    await view.submit({ type: "rollAndMove" });
    if (mode === "逐格") {
      await act(nextFrame);
      expect(steps("[data-walked]")).toEqual([]);
      await view.clock.frames(MARCH.maxSegMs);
      expect(steps("[data-walked]")).toEqual(["die"]);
      await view.clock.frames(MARCH.maxSegMs);
    }
    const rotated = computeBoardLayout(map.board, { mapId: "guanzhong", width: 560, height: 286 });
    view.relayout(rotated.centers);
    expect(steps()).toEqual(["die", "jinnang", "jinnang", "trend"]);
    expect(steps("[data-walked]")).toEqual(["die", "jinnang"]);
    expect(useFxStore.getState().marchReadout).toMatchObject({
      stage: "inspection",
      tileIndex: 6,
      die: 1,
      walked: 2,
      totalSteps: 4,
    });
    await view.submit({ type: "respondReaction", seat: 1, use: false });
    if (mode === "逐格") {
      await act(nextFrame);
      await view.clock.frames(MARCH.maxSegMs);
      expect(steps("[data-walked]")).toEqual(["die", "jinnang", "jinnang"]);
      await view.clock.frames(MARCH.maxSegMs);
    }
    expect(useFxStore.getState().marchReadout).toMatchObject({
      stage: "arrived",
      tileIndex: 8,
      die: 1,
      walked: 4,
      totalSteps: 4,
    });
    expect(steps("[data-walked]")).toEqual(["trend"]);
  },
);

it("急行令出牌后归座，临淄至汉中仍列两项加成，读数和棋子同时换格", async () => {
  const { map, engine } = prepareMarchBonuses();
  giveJinnang(engine, 0, ["急行令"]);
  pinDice(engine, "march", [4]);
  expect(
    engine.submitCommand({ type: "useJinnang", cardId: "急行令", handIndex: 0 }),
  ).toBeUndefined();
  using view = mountMarch(map, engine);
  await view.submit({ type: "rollAndMove" });
  await act(nextFrame);
  expect(view.host.textContent).toMatch(/骰 4\+3.*急行令\+2.*急行千里\+1/);
  const pawn = view.host.querySelector<HTMLElement>(".bv-token-marching")!;
  const [travel] = pawn.getAnimations();
  const route = travel.effect as KeyframeEffect;
  const label = view.host.querySelector('[aria-label="已走 0 格，计划 7 格"]')!;
  // 路迹和读数共用行军时钟。
  const [counter] = Array.from(label.querySelectorAll("*")).flatMap((node) => node.getAnimations());
  expect(counter).toBeDefined();
  const steps = counter.effect as KeyframeEffect;
  expect(steps.getTiming().duration).toBe(route.getTiming().duration);
  const flow = view.host.querySelector("#bv-flow")!;
  const toXuchang = flow.children[2];
  expect(toXuchang).toBeDefined();
  const [trace] = toXuchang.getAnimations();
  expect(trace.effect!.getTiming().delay).toBeCloseTo(
    route.getKeyframes()[2].computedOffset * Number(route.getTiming().duration),
  );
  for (const [ms, walked] of [
    [1000, 2],
    [1850, 6],
  ]) {
    await view.clock.frames(ms);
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
  });
  expect(pawn.getAnimations()).toEqual([travel]);
  await view.clock.frames(MARCH.maxSegMs);
  expect(pawn.dataset.pawnTile).toBe("11");
  const action = view.effects.publicActions.store
    .getState()
    .flatMap(({ actions }) => actions)
    .find(({ march }) => march !== null);
  expect(action?.march).toMatchObject({
    die: 4,
    totalSteps: 7,
    bonuses: [
      { kind: "jinnang", cardId: "急行令", steps: 2 },
      { kind: "trend", steps: 1 },
    ],
    arrival: { cityName: "汉中", walked: 7, passed: [5, 6, 7, 8, 9, 10] },
  });
  expect(counter.playState).toBe("idle");
});

it.each([
  ["投石", "识破诡计", 1],
  ["寻宝", "略胜一筹", 0],
] as const)(
  "%s应答时归座，打出%s后行军播报和首段路迹保留此前的急行令",
  async (cardId, response, seat) => {
    const { map, engine } = prepareMarchBonuses();
    if (cardId === "投石") {
      grantProperty(engine, 1, map.board.at(5).propertyId, 1);
      giveJinnang(engine, 0, ["急行令", cardId]);
      giveJinnang(engine, 1, [response]);
    } else {
      setTreasureDeck(engine, createTreasureDeck());
      giveJinnang(engine, 0, ["急行令", cardId, response]);
    }
    pinDice(engine, "march", [2]);
    expect(engine.submitCommand({ type: "useJinnang", cardId: "急行令" })).toBeUndefined();
    const play = { type: "useJinnang", cardId } as const;
    expect(engine.submitCommand(play)).toBeUndefined();
    if (cardId === "投石") expect(engine.submitCommand({ ...play, targets: [5] })).toBeUndefined();

    using view = mountMarch(map, engine);
    await view.submit({ type: "respondReaction", seat, use: true, cardId: response });
    await view.clock.frames(3000);
    await view.submit({ type: "rollAndMove" });
    await act(nextFrame);
    expect(view.host.textContent).toMatch(/骰 2\+3.*急行令\+2.*急行千里\+1/);
    expect(view.host.querySelector('[aria-label="已走 0 格，计划 5 格"]')).not.toBeNull();
    expect(view.host.querySelector("#bv-flow svg:first-child .road-flow-order")).not.toBeNull();
  },
);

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
  await clock.frames(half);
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
    await clock.frames(Math.ceil(duration) - half);
    expect(useFxStore.getState().marchReadout).toMatchObject({ walked: 0 });
  } finally {
    Reflect.deleteProperty(timeline, "currentTime");
  }
  await clock.frames(Math.ceil(duration) - half);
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
  await clock.frames(MARCH.maxSegMs);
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
    await view.clock.frames(MARCH.maxSegMs / 2);
    await view.submit({ type: "useJinnang", cardId: null });
    await view.submit({ type: "rollAndMove" });
    expect(engine.activePlayer.position).toBe(14);
    expect(pawn.getAnimations()[0]).toBe(first);
    if (action === "查上一回合") {
      act(() => view.effects.alignMarch(0, firstTurn));
      await view.clock.settle();
    } else {
      await view.clock.frames(MARCH.maxSegMs);
      expect(useFxStore.getState().marchReadout).toMatchObject({ turn: firstTurn, walked: 1 });
      await view.clock.frames(MARCH.maxSegMs);
    }
    await act(nextFrame);
    const [next] = pawn.getAnimations();
    expect(next).toBeDefined();
    expect(next).not.toBe(first);
    const firstFrames = (first.effect as KeyframeEffect).getKeyframes();
    const secondFrames = (next.effect as KeyframeEffect).getKeyframes();
    expect(secondFrames[0].transform).toBe(firstFrames.at(-1)!.transform);
    await view.clock.frames(MARCH.maxSegMs / 2);
    expect(Number(next.currentTime)).toBeGreaterThan(0);
    expect(Number(next.currentTime)).toBeLessThan(Number(next.effect!.getTiming().duration));
    expect(pawn.dataset.pawnTile).toBeUndefined();
    await view.clock.frames(MARCH.maxSegMs / 2);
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
