import { afterAll, beforeAll, expect, it, spyOn } from "bun:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { BoardView } from "@app/components/board/BoardView";
import { computeBoardLayout } from "@app/components/board/board-viewport";
import { cityHighlight, citySceneOf } from "@app/components/board/city-scene";
import { setAudio } from "@app/fx/audio";
import { useFxStore } from "@app/fx/fxStore";
import { resetFxOrchestration } from "@app/fx/orchestrator";
import { marchInspectionOf } from "@app/fx/presentation";
import { publicCardsForSnapshot } from "@app/fx/public-cards";
import { warReportView } from "@app/fx/war-report";
import { MARCH, nextFrame } from "@app/fx/timings";
import { restoreMarch } from "@app/fx/useMarch";
import { SnapshotEffects } from "@app/net/snapshot-effects";
import { MarchPanel, ResourceMarch } from "@app/screens/game/MarchPanel";
import { useMatchSeats } from "@app/screens/game/match-seats";
import { TESTIDS } from "@app/screens/game/testids";
import { useGameStore } from "@app/store/gameStore";
import { useNetStore } from "@app/store/netStore";
import { GameEngine, type GameCommand } from "@dafung/core/engine/authority";
import { loadMap } from "@dafung/core/engine/board-loader";
import { createDice } from "@dafung/core/engine/dice";
import { TREASURES } from "@dafung/core/engine/treasures";
import { SeatInteraction } from "@dafung/core/protocol/seat-interaction";
import { readSeatBoard, WarReportReader } from "@dafung/core/protocol/seat-queries";
import { projectSeatSummary } from "@dafung/core/room/seat-projection";
import {
  armFirstTrend,
  armPhase,
  giveJinnang,
  giveTreasure,
  grantProperty,
  pinDice,
  placePlayer,
} from "@dafung/core/engine/planter";
import mapData from "../../packages/core/maps/guanzhong.json";
import { applySeatEventsForTest, seatReplicaForTest } from "../online/seat-replica-fixture";
import { installControlledClock } from "./controlled-clock";
import { ensureHappyDom, releaseHappyDom } from "./happy-dom-register";
import { recordAudio } from "./record-audio";

beforeAll(ensureHappyDom);
afterAll(releaseHappyDom);

function march(
  viewer: number,
  routeKind: "环尾" | "吴有两城" | "汉中直行" | "汉中拦检" | "急行千里" | "凉州" = "环尾",
) {
  const map = loadMap(mapData);
  const { board, catalog } = map;
  const engine = new GameEngine(board, catalog, createDice(7), {
    seats: ["魏", "蜀", "吴", "晋"].map((guohao) => ({ name: guohao, guohao, isBot: false })),
    targetNetWorth: 30_000,
    startingCash: 10_000,
    startingTreasures: 0,
  });
  const short = routeKind === "汉中直行" || routeKind === "汉中拦检";
  const mover = short ? 1 : 0;
  armPhase(engine, { phase: "Playing", activeIndex: mover, turnPhase: "Roll" });
  // 从倒数第五城启程，蜀城到吴城的余段恰好跨过地图首尾。
  const route = short
    ? [10, 11, 12].map((index) => board.at(index))
    : routeKind === "凉州"
      ? [0, 1, 2, 3, 4].map((index) => board.at(index))
      : Array.from({ length: 7 }, (_, step) => board.at(step - 5));
  const [start] = route;
  placePlayer(engine, mover, start.index);
  if (short) {
    grantProperty(engine, 1, start.propertyId, 1);
    grantProperty(engine, 0, route[1].propertyId, 1);
    if (routeKind === "汉中拦检") giveJinnang(engine, 0, ["半路杀出"]);
  } else if (routeKind === "凉州") {
    for (const index of [1, 3]) grantProperty(engine, 1, route[index].propertyId, 1);
    grantProperty(engine, 2, route[2].propertyId, 1);
    for (const owner of [1, 2]) {
      giveJinnang(engine, owner, ["半路杀出"]);
      giveTreasure(engine, owner, [TREASURES[owner]]);
    }
    engine.gainSkill(1, "shengougolei");
  } else {
    grantProperty(engine, 0, route[3].propertyId, 1);
    grantProperty(engine, 1, route[4].propertyId, 1);
    grantProperty(engine, 2, route[5].propertyId, 1);
    if (routeKind === "吴有两城") {
      grantProperty(engine, 2, route[2].propertyId, 1);
      for (const owner of [1, 2]) engine.gainSkill(owner, "shengougolei");
    }
    giveJinnang(engine, 1, ["半路杀出"]);
    giveJinnang(engine, 2, ["半路杀出"]);
  }
  if (routeKind === "急行千里") {
    armPhase(engine, { round: 8, turnNumber: 29 });
    armFirstTrend(engine, "急行千里");
    pinDice(engine, "march", [5]);
  } else pinDice(engine, "march", [route.length - 1]);

  resetFxOrchestration();
  let replica = seatReplicaForTest(engine, viewer);
  const fx = new SnapshotEffects(
    () => ({ ...replica.snapshot, board }),
    () => viewer,
  );
  const clock = installControlledClock({ monotonic: true });
  const sounds = recordAudio();
  let frame = new DOMRect(0, 0, 421, 273);
  const size = spyOn(SVGSVGElement.prototype, "getBoundingClientRect").mockImplementation(
    () => frame,
  );
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  let located = mover;
  const seat = new SeatInteraction<typeof replica.snapshot>(() => {
    throw new Error("定位不提交命令");
  });
  function render() {
    useGameStore.setState({ snapshot: replica.snapshot });
    const view = seat.publish({
      ...replica.decision,
      snapshot: replica.snapshot,
      seat: viewer,
      autopilotOn: false,
      interactive: false,
    });
    root.render(<Pawns view={view} />);
  }
  function Pawns({ view }: { view: typeof seat.view }) {
    const marching = useFxStore((s) => s.marching);
    const { tokenBoard, warlords } = useMatchSeats(view, map, fx.publicActions.store.getState());
    const table = publicCardsForSnapshot(view.snapshot);
    return (
      <>
        <BoardView
          key={frame.width}
          mapId="guanzhong"
          board={board}
          seatBoard={tokenBoard}
          locatedSeat={located}
          inspectionTile={table?.kind === "inspection" ? table.tileIndex : undefined}
          skipTokenIds={marching}
        />
        <div data-testid={TESTIDS.seatRail}>
          {warlords.map((p, i) => (
            <span key={p.id} data-testid={TESTIDS.seatCash(i)}>
              {p.cash}
            </span>
          ))}
        </div>
        <aside>
          <MarchPanel snapshot={view.snapshot} board={board} />
        </aside>
        <ResourceMarch snapshot={view.snapshot} board={board} order={null} />
      </>
    );
  }
  return {
    route,
    sounds,
    align() {
      act(() => fx.alignMarch(mover));
    },
    get shuCash() {
      return Number(host.querySelector(`[data-testid="${TESTIDS.seatCash(1)}"]`)!.textContent);
    },
    get location() {
      return host.querySelector('#bv-seat-location[role="status"]')!.textContent;
    },
    // 行军时可见的逐格文字由 CSS content: attr(data-steps) 绘制。
    get locationStrip() {
      return host.querySelector("#bv-seat-location [data-steps]")!.getAttribute("data-steps");
    },
    get markedCity() {
      return host.querySelector("[data-city-seat-location]")!.getAttribute("aria-label");
    },
    locate(seat: number) {
      located = seat;
      act(render);
    },
    get inspectionHighlight() {
      const tile = host.querySelector<SVGGElement>('[data-city-reaction-target="march"]')!;
      const city = readSeatBoard(replica.snapshot.players, map).cities[Number(tile.dataset.tile)];
      return cityHighlight({
        ...citySceneOf(city).state,
        reactionTarget: "march",
        isSeatHolding: tile.hasAttribute("data-city-seat-holding"),
      });
    },
    get status() {
      return host.querySelector("aside")!.textContent;
    },
    get progress() {
      return host.querySelector('[aria-label="行军进度"]')!.textContent;
    },
    get canceled() {
      return host.querySelectorAll("#bv-tokens [data-march-step][data-void]").length;
    },
    get blocker() {
      return host.querySelector("#bv-tokens [data-march-step] .match-actor")?.textContent;
    },
    get snapshot() {
      return replica.snapshot;
    },
    get receipt() {
      return fx.publicActions.store
        .getState()
        .flatMap(({ actions }) => actions)
        .find((action) => action.march)?.march;
    },
    get reportedStop() {
      const { log } = projectSeatSummary(engine, viewer);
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
        .some(({ offset }) =>
          log[offset].broadcast?.some(
            (event) => event.kind === "marchArrived" && event.interceptedBy,
          ),
        );
    },
    reconnect(roads = 4) {
      frame = new DOMRect(0, 0, 648, 319);
      const { width, height } = frame;
      const { centers } = computeBoardLayout(board, { mapId: "guanzhong", width, height });
      act(() => {
        fx.resetEventFace("reconnect");
        replica = seatReplicaForTest(engine, viewer);
        fx.publicActions.calibrate(replica.snapshot, board);
        restoreMarch(replica.snapshot, board, fx.publicActions.store.getState());
        render();
      });
      const origin = host.querySelector<HTMLElement>(".bv-march-origin")!;
      expect(parseFloat(origin.style.left)).toBeCloseTo(centers[start.index].x);
      expect(host.querySelectorAll(".bv-march-road")).toHaveLength(roads);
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
        render();
      });
    },
    async step(ms = MARCH.maxSegMs) {
      await act(nextFrame);
      await clock.frames(ms);
    },
    [Symbol.dispose]() {
      act(() => root.unmount());
      fx.dropStalledBatch();
      setAudio(null);
      resetFxOrchestration();
      useNetStore.getState().reset();
      useGameStore.getState().reset();
      host.remove();
      size.mockRestore();
      clock.restore();
    },
  };
}

it.each([
  { response: "拦停", seat: 2, city: "晋阳", walked: 2, passed: [1] },
  { response: "放行", seat: 1, city: "幽州", walked: 3, passed: [1, 2] },
])(
  "魏从凉州走四步，蜀在咸阳放行，吴在晋阳$response，归座只见实际拦停者",
  async ({ response, seat, city, walked, passed }) => {
    using run = march(3, "凉州");
    await run.submit({ type: "rollAndMove" });
    expect(run.progress).toMatch(/魏.*0\/4.*等待蜀/);
    await run.step();
    expect(run.progress).toMatch(/魏.*1\/4.*暂驻咸阳.*等待蜀/);
    expect(run.shuCash).toBe(10_000);
    const answer = {
      type: "respondReaction",
      use: true,
      cardId: "半路杀出",
      handIndex: 0,
    } as const;
    await run.submit({ type: "respondReaction", seat: 1, use: false });
    expect(run.progress).toMatch(/1\/4.*继续行军.*等待吴/);
    expect(run.progress).not.toMatch(/等待蜀|幽州|半路杀出/);
    expect(run.receipt?.arrival).toBeNull();
    await run.step();
    expect(run.shuCash).toBe(10_030);
    expect(run.progress).toMatch(/魏.*2\/4.*暂驻晋阳.*等待吴/);
    expect(run.canceled).toBe(0);
    expect(run.blocker).toBeUndefined();
    if (response === "拦停") {
      await run.submit({ ...answer, seat: 2, targetTileIndex: run.route[2].index });
      expect(run.progress).not.toMatch(/等待|幽州|蜀/);
    } else {
      await run.submit({ type: "respondReaction", seat: 2, use: false });
      expect(run.progress).toMatch(/2\/4.*继续行军/);
      expect(run.progress).toContain("等待蜀");
      expect(run.reportedStop).toBe(false);
      await run.step();
      expect(run.progress).toMatch(/3\/4.*暂驻幽州.*等待蜀/);
      await run.submit({ ...answer, seat: 1, targetTileIndex: run.route[3].index });
    }
    const arrival = { cityName: city, walked, passed, interceptedBy: { seat, cardId: "半路杀出" } };
    expect(run.receipt).toMatchObject({ die: 4, totalSteps: 4, arrival });
    expect(run.snapshot.players[1].jinnangHandCount).toBe(seat === 1 ? 0 : 1);
    expect(run.snapshot.players[2].jinnangHandCount).toBe(seat === 2 ? 0 : 1);
    expect(run.shuCash).toBe(10_030);
    expect(run.snapshot.turnPhase).toBe("AwaitingTreasureOwner");
    expect(run.snapshot.decisionOwner).toBe(seat);
    expect(useFxStore.getState().publicCards?.table).toMatchObject({ response: { seat } });
    const progress = run.progress;
    expect(progress).toContain(`${walked}/4止步${city}`);
    expect(progress).toContain(`余 ${4 - walked} 步作废`);
    expect(run.canceled).toBe(4 - walked);
    expect(run.blocker).toBe(run.snapshot.players[seat].guohao);
    expect(progress).toContain(run.snapshot.players[seat].guohao);
    run.reconnect(1);
    expect(run.canceled).toBe(0);
    expect(run.progress).toBe(progress);
    expect(run.receipt?.arrival).toMatchObject(arrival);
    expect(useFxStore.getState().publicCards).toBeNull();
    expect(run.shuCash).toBe(10_030);
  },
);

it.each(["直行", "放行", "拦停"])("蜀从长安走两步，汉中%s时定位与已走步数一致", async (action) => {
  using run = march(2, action === "直行" ? "汉中直行" : "汉中拦检");
  await run.submit({ type: "rollAndMove" });
  expect(run.location).toBe("蜀在长安 · 城主为蜀");
  await run.step();
  expect(run.markedCity).toBe("汉中");
  expect(run.status).toContain("1/2");
  if (action !== "直行") {
    expect(run.location).toBe("蜀暂驻汉中");
    if (action === "拦停") {
      // 拦检仍在等魏应答。汉中是否标为名下城池只随定位席切换。
      expect(run.inspectionHighlight).not.toBe("focus");
      run.locate(0);
      expect(run.inspectionHighlight).toBe("focus");
      run.locate(1);
      expect(run.inspectionHighlight).not.toBe("focus");
      await run.submit({
        type: "respondReaction",
        seat: 0,
        use: true,
        cardId: "半路杀出",
        handIndex: 0,
        targetTileIndex: run.route[1].index,
      });
      expect(run.location).toBe("蜀在汉中 · 城主为魏");
      expect(run.status).toContain("止步汉中");
      return;
    }
    await run.submit({ type: "respondReaction", seat: 0, use: false });
    expect(run.location).toBe("蜀暂驻汉中");
    await run.step(MARCH.minSegMs / 2);
  }
  expect(run.location).toBe("蜀经过汉中");
  await run.step();
  expect(run.location).toBe("蜀在襄阳");
  expect(run.markedCity).toBe("襄阳");
  expect(run.status).toContain("2/2");
  expect(run.sounds).not.toContain("ambushClash");
});

it("急行千里途中重连后立即拦停，仍显示原骰与实走格数，不补走余步", async () => {
  using run = march(2, "急行千里");
  await run.submit({ type: "rollAndMove" });
  await run.step();
  expect(run.status).toMatch(/骰 5\+1.*1\/6.*急行千里\+1/);
  run.reconnect();
  expect(useFxStore.getState().marchReadout).toMatchObject({ stage: "inspection", walked: 4 });
  expect(run.status).toMatch(/骰 5\+1.*4\/6.*急行千里\+1/);
  expect(run.location).toBe(`魏暂驻${run.route[4].name}`);
  await run.submit({
    type: "respondReaction",
    seat: 1,
    use: true,
    cardId: "半路杀出",
    handIndex: 0,
    targetTileIndex: run.route[4].index,
  });
  const arrived = useFxStore.getState().marchReadout;
  expect(run.location).toBe(`魏在${run.route[4].name} · 城主为蜀`);
  expect(run.status).toContain("余 2 步作废");
  expect(arrived).toMatchObject({
    stage: "arrived",
    tileIndex: run.route[4].index,
    interceptedBy: { guohao: "蜀", cardId: "半路杀出" },
  });
  // 两枪在合环期间相交，起枪时仍应留白。
  await run.step(100);
  expect(run.sounds).not.toContain("ambushClash");
  await run.step();
  expect(run.sounds.filter((event) => event === "ambushClash")).toHaveLength(1);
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
    expect(run.location).toBe(`魏经过${run.route[walked].name}`);
    expect(useFxStore.getState().marchReadout).toMatchObject({
      stage: "moving",
      walked,
      totalSteps: 6,
    });
    expect(useFxStore.getState().marchArrival).toBeNull();
    expect(run.canceled).toBe(0);
    expect(run.blocker).toBeUndefined();
    await run.step();
  }
  expect(run.location).toBe(`魏在${run.route[4].name} · 城主为蜀`);
  expect(run.canceled).toBe(2);
  expect(useFxStore.getState().marchArrival).toMatchObject({
    stage: "arrived",
    walked: 4,
    tileIndex: run.route[4].index,
    interceptedBy: { guohao: "蜀", cardId: "半路杀出" },
  });
});

it("吴在第一城放行，蜀放行后吴再拦停，旁观席在落点同时见到亮牌和扣牌", async () => {
  using run = march(3, "吴有两城");
  const wuHand = () =>
    useFxStore.getState().pendingSeatChanges.find(({ seat, hand }) => seat === 2 && hand)?.hand;
  await run.submit({ type: "rollAndMove" });
  await run.submit({ type: "respondReaction", seat: 2, use: false });
  expect(useFxStore.getState().publicCards).toBeNull();
  expect(wuHand()).toBeUndefined();
  run.reconnect();
  const temporary = `魏暂驻${run.route[4].name}`;
  expect(run.location).toBe(temporary);
  expect(run.progress).toMatch(/4\/6.*等待蜀/);
  expect(run.progress).not.toContain(run.route[5].name);
  await run.submit({ type: "respondReaction", seat: 1, use: false });
  expect(useFxStore.getState().marchReadout).toMatchObject({ stage: "moving", walked: 4 });
  expect(run.progress).toContain("等待吴");
  await run.submit({
    type: "respondReaction",
    seat: 2,
    use: true,
    cardId: "半路杀出",
    handIndex: 0,
    targetTileIndex: run.route[5].index,
  });
  // 已放行但棋子还没离开，不能宣读经过或下一格的拦停结果。
  await run.step(0);
  expect(run.location).toBe(temporary);
  expect(run.shuCash).toBe(10_000);
  expect(useFxStore.getState().seatSkills.size).toBe(0);
  await run.step(MARCH.minSegMs / 2);
  expect(run.shuCash).toBe(10_030);
  expect(useFxStore.getState().seatSkills.get(1)).toMatchObject({
    skillId: "shengougolei",
    cash: 30,
    source: { tileIndex: run.route[4].index, name: run.route[4].name },
  });
  expect(run.location).toBe(`魏经过${run.route[4].name}`);
  expect(run.locationStrip).toBe(`经过${run.route[4].name}`);
  expect(run.status).toContain("4/6");
  expect(useFxStore.getState().publicCards).toBeNull();
  expect(run.reportedStop).toBe(false);
  expect(run.sounds).not.toContain("ambushClash");
  expect(wuHand()).toMatchObject({ count: 1, change: { kind: "spend" } });
  expect(wuHand()?.change).not.toHaveProperty("handIndex", expect.any(Number));
  await run.step();
  expect(useFxStore.getState().publicCards?.table).toMatchObject({
    tileIndex: run.route[5].index,
    response: { seat: 2, cardId: "半路杀出" },
  });
  expect(run.reportedStop).toBe(true);
  expect(useFxStore.getState().seatSkills.get(2)).toBeUndefined();
  expect(run.location).toBe(`魏在${run.route[5].name} · 城主为吴`);
  expect(wuHand()).toBeUndefined();
  await run.step();
  expect(run.sounds.filter((event) => event === "ambushClash")).toHaveLength(1);
});

it("查阅交还行军时只静显已确认的离城收入，同城主待拦检的城不结算", async () => {
  using run = march(3, "吴有两城");
  await run.submit({ type: "rollAndMove" });
  await run.submit({ type: "respondReaction", seat: 2, use: false });
  await run.step(0);
  expect(useFxStore.getState().seatSkills.size).toBe(0);
  run.align();
  expect(useFxStore.getState().seatSkills.get(2)).toMatchObject({
    source: { tileIndex: run.route[2].index },
    cash: 30,
  });
  await run.step();
  expect(useFxStore.getState().seatSkills.get(2)?.pending).toEqual([]);
  expect(useFxStore.getState().pulses).toEqual([]);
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
      if (walked === 4) expect(run.location).toBe(`魏经过${run.route[4].name}`);
      expect(useFxStore.getState().marchReadout).toMatchObject({
        stage: "moving",
        walked,
      });
      await run.step();
    }
    expect(stops).toEqual([run.route[5].index]);
    expect(run.location).toBe(`魏暂驻${run.route[5].name}`);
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
