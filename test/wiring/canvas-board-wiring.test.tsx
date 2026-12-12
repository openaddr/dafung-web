// 使用真实棋盘接线，控制解码完成的先后次序。平台替身只记录最终提交到可见画布的次数。
import { expect, it } from "bun:test";
import { act } from "react";
import { GameEngine } from "@dafung/core/engine/authority";
import { loadMap } from "@dafung/core/engine/board-loader";
import { createDice } from "@dafung/core/engine/dice";
import {
  armPhase,
  giveJinnang,
  grantProperty,
  pinDice,
  placePlayer,
  setDefense,
} from "@dafung/core/engine/planter";
import { readSeatBoard } from "@dafung/core/protocol/seat-queries";
import { projectSeatSummary } from "@dafung/core/room/seat-projection";
import { CanvasBoard } from "@app/components/board/CanvasBoard";
import { CITY_ART_URLS } from "@app/components/board/city-art";
import { citySceneOf } from "@app/components/board/city-scene";
import { TileThumb } from "@app/screens/game/TileThumb";
import { TESTIDS } from "@app/screens/game/testids";
import { resetFxOrchestration } from "@app/fx/orchestrator";
import { publicCardsForSnapshot } from "@app/fx/public-cards";
import mapData from "../../packages/core/maps/zhongyuan.json";
import { ensureHappyDom, releaseHappyDom } from "./happy-dom-register";

it("公开范围显示火烧连营实际受击城与拦检暂驻城，收窗后撤下", async () => {
  ensureHappyDom();
  resetFxOrchestration();
  const { BoardView } = await import("@app/components/board/BoardView");
  Object.defineProperties(SVGSVGElement.prototype, {
    clientWidth: { get: () => 844, configurable: true },
    clientHeight: { get: () => 390, configurable: true },
  });
  const { createRoot } = await import("react-dom/client");
  const map = loadMap(mapData);
  const { board, catalog } = map;
  const game = new GameEngine(board, catalog, createDice(7), {
    seats: [
      { name: "魏", guohao: "魏", isBot: false },
      { name: "燕", guohao: "燕", isBot: false },
    ],
    targetNetWorth: 30000,
    startingCash: 10000,
    startingTreasures: 0,
  });
  // 无主的洛阳作火源，前方虎牢关、开封有主。
  grantProperty(game, 1, "prop-hulaoguan", 1);
  grantProperty(game, 0, "prop-kaifeng", 1);
  giveJinnang(game, 0, ["火烧连营", "识破诡计"]);
  giveJinnang(game, 1, ["识破诡计"]);
  armPhase(game, { phase: "Playing", activeIndex: 0, turnPhase: "AwaitingJinnang" });
  const seatBoard = readSeatBoard(projectSeatSummary(game, 0).players, map);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const play = { type: "useJinnang", cardId: "火烧连营", handIndex: 0 } as const;

  function expectMarkedCities(seat: number, description: string, expected: string[]) {
    const table = publicCardsForSnapshot(projectSeatSummary(game, seat));
    act(() =>
      root.render(
        <BoardView
          board={board}
          seatBoard={seatBoard}
          announcedCities={
            table?.kind === "jinnang" && table.targets.kind === "city" ? table.targets : undefined
          }
          inspectionTile={table?.kind === "inspection" ? table.tileIndex : undefined}
        />,
      ),
    );
    const marked = [...container.querySelectorAll(`[aria-description*="${description}"]`)];
    expect(marked.map((city) => city.getAttribute("aria-label"))).toEqual(expected);
    expect(container.querySelector(TESTIDS.cityTargetAny)).toBeNull();
    expect(marked.some((city) => city.matches('[role="button"], [tabindex], [aria-pressed]'))).toBe(
      false,
    );
  }

  try {
    const pendingFire = "火烧连营待结算";
    expect(game.submitCommand(play)).toBeUndefined();
    expect(game.submitCommand({ ...play, targets: [0] })).toBeUndefined();
    expectMarkedCities(0, "火源", ["洛阳"]);
    expectMarkedCities(0, pendingFire, ["虎牢关", "开封"]);
    expectMarkedCities(1, pendingFire, ["虎牢关", "开封"]);
    expect(game.respondReaction(1, true, "识破诡计", 0)).toBeUndefined();
    expectMarkedCities(0, "火源", ["洛阳"]);
    expectMarkedCities(0, pendingFire, ["虎牢关", "开封"]);
    expect(game.respondReaction(0, true, "识破诡计", 0)).toBeUndefined();
    expectMarkedCities(0, "火源", []);
    expectMarkedCities(0, pendingFire, []);

    const pendingInspection = "行军暂驻，等待拦检";
    giveJinnang(game, 1, ["半路杀出"]);
    placePlayer(game, 0, 0);
    pinDice(game, "march", [2]);
    expect(game.submitCommand({ type: "rollAndMove" })).toBeUndefined();
    expectMarkedCities(0, pendingInspection, ["虎牢关"]);
    expect(game.respondReaction(1, false)).toBeUndefined();
    expectMarkedCities(0, pendingInspection, []);
  } finally {
    act(() => root.unmount());
    container.remove();
    await releaseHappyDom();
  }
});

it("棋盘只提交最新城池贴图，复用地形与城楼，并与城池卡显示同一城况", async () => {
  ensureHappyDom();
  const { createRoot } = await import("react-dom/client");
  const map = loadMap(mapData);
  const { board, catalog } = map;
  const tile = board.at(0);
  const game = new GameEngine(board, catalog, createDice(7), {
    seats: [
      { name: "魏", guohao: "魏", isBot: false },
      { name: "燕", guohao: "燕", isBot: false },
    ],
    targetNetWorth: 30000,
    startingCash: 10000,
    startingTreasures: 0,
  });
  grantProperty(game, 1, tile.propertyId, 1);
  placePlayer(game, 0, tile.index);
  game.gainSkill(0, "huogong");
  armPhase(game, { phase: "Playing", activeIndex: 0, turnPhase: "AwaitingJinnang" });
  game.submitCommand({ type: "useSkill", skillId: "huogong" });
  game.submitCommand({
    type: "useSkill",
    skillId: "huogong",
    targets: [tile.index],
  });
  for (let ended = 0; ended < 2; ended++) {
    armPhase(game, { turnPhase: "AwaitingDecision" });
    game.submitCommand({ type: "endDecision" });
  }
  const readCity = () => readSeatBoard(projectSeatSummary(game, 0).players, map).cities[tile.index];
  const initial = citySceneOf(readCity());
  armPhase(game, { activeIndex: 1, turnPhase: "AwaitingJinnang" });
  giveJinnang(game, 1, ["布防"]);
  const fortify = { type: "useJinnang", cardId: "布防", handIndex: 0 } as const;
  expect(game.submitCommand(fortify)).toBeUndefined();
  expect(game.submitCommand({ ...fortify, targets: [tile.index] })).toBeUndefined();
  const city = readCity();
  const shielded = citySceneOf(city);
  const fit = { x: -800, y: -750, w: 1600, h: 1550 };

  const container = document.createElement("div");
  document.body.append(container);
  for (const font of ["--font-deco", "--font-wenkai", "--font-brush", "--font-title"]) {
    document.documentElement.style.setProperty(font, "serif");
  }
  const root = createRoot(container);
  const svgRef = { current: null as SVGSVGElement | null };
  const oldFetch = globalThis.fetch;
  const oldDecode = Image.prototype.decode;
  const oldContext = HTMLCanvasElement.prototype.getContext;
  const oldRequestFrame = window.requestAnimationFrame;
  const oldCancelFrame = window.cancelAnimationFrame;
  const oldCreateURL = URL.createObjectURL;
  const oldRevokeURL = URL.revokeObjectURL;

  let frames = new Map<number, FrameRequestCallback>();
  let nextFrame = 0;
  let nextURL = 0;
  let terrainDecodes = 0;
  let buildingDecodes = 0;
  let visiblePaints = 0;
  let visibleWorldTransform: number[] = [];
  const firstPaintReports: (string | undefined)[] = [];
  const reportFirstPaint = (error?: string) => firstPaintReports.push(error);
  const blobs = new Map<string, Blob>();
  const cityDecodes: (() => void)[] = [];
  const queuedCities = Promise.withResolvers<void>();
  const firstPaint = Promise.withResolvers<void>();
  let nextCityDecode: ((index: number) => void) | undefined;
  let nextPaint: (() => void) | undefined;

  window.requestAnimationFrame = (callback) => {
    const id = ++nextFrame;
    frames.set(id, callback);
    return id;
  };
  window.cancelAnimationFrame = (id) => {
    frames.delete(id);
  };
  globalThis.fetch = Object.assign(
    async () => new Response("山水", { headers: { "Content-Type": "image/webp" } }),
    oldFetch,
  );
  URL.createObjectURL = (blob) => {
    if (!(blob instanceof Blob)) throw new Error("预期 SVG Blob");
    const url = "blob:board-test/" + ++nextURL;
    blobs.set(url, blob);
    return url;
  };
  URL.revokeObjectURL = (url) => {
    blobs.delete(url);
  };

  Image.prototype.decode = async function () {
    const markup = await blobs.get(this.src)!.text();
    if (markup.includes("data-city-building")) {
      buildingDecodes++;
      if (markup.includes(CITY_ART_URLS.buildings) || markup.includes(CITY_ART_URLS.roof))
        throw new Error("城楼贴图需要内嵌素材");
      return;
    }
    if (markup.includes("data-city-plinth-back")) return;
    if (!markup.includes("data-city-art")) {
      terrainDecodes++;
      return;
    }
    const decoding = Promise.withResolvers<void>();
    cityDecodes.push(decoding.resolve);
    if (cityDecodes.length === 2) queuedCities.resolve();
    nextCityDecode?.(cityDecodes.length - 1);
    await decoding.promise;
  };

  Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
    value(this: HTMLCanvasElement) {
      const visible = container.contains(this);
      return {
        setTransform(...transform: number[]) {
          if (visible) visibleWorldTransform = transform;
        },
        transform() {},
        clearRect() {
          if (visible) {
            visiblePaints++;
            firstPaint.resolve();
            nextPaint?.();
          }
        },
        drawImage() {},
        save() {},
        restore() {},
        fillText() {},
        strokeText() {},
      };
    },
  });

  function runFrames() {
    const queued = frames;
    frames = new Map();
    for (const callback of queued.values()) callback(0);
  }

  try {
    act(() => root.render(<TileThumb city={city} />));
    const thumb = container.querySelector(
      '[data-testid="' + TESTIDS.cityLedgerThumb(city.property.id) + '"]',
    )!;
    // 三枚火种尚存，但已过一个实际回合，地图和城池卡都应读 2。
    expect([...thumb.querySelectorAll("text")].some((text) => text.textContent === "2")).toBe(true);

    act(() =>
      root.render(
        <>
          <TileThumb city={city} />
          <CanvasBoard
            svgRef={svgRef}
            board={board}
            fit={fit}
            cities={[initial]}
            onFirstPaint={reportFirstPaint}
          />
        </>,
      ),
    );
    const deck = container.querySelector(".bv-deck")!;
    Object.defineProperties(deck, {
      clientWidth: { value: 400 },
      clientHeight: { value: 452 },
    });
    const svg = svgRef.current!;
    Object.defineProperty(svg, "clientHeight", { value: 400 });
    act(runFrames);
    act(() =>
      root.render(
        <>
          <TileThumb city={city} />
          <CanvasBoard
            svgRef={svgRef}
            board={board}
            fit={fit}
            cities={[shielded]}
            onFirstPaint={reportFirstPaint}
          />
        </>,
      ),
    );
    await act(async () => {
      runFrames();
      await queuedCities.promise;
    });

    expect(firstPaintReports).toStrictEqual([]);
    expect(deck.querySelector("canvas")?.hidden).toBe(true);

    await act(async () => {
      cityDecodes[1]();
      await firstPaint.promise;
    });
    expect(visiblePaints).toBe(1);
    // 400px 视口按 1/4 比例顶对齐，画布再计入 SVG 上方 52px 的亮牌空间。
    expect(visibleWorldTransform).toEqual([0.25, 0, 0, 0.25, 200, 239.5]);
    expect(svg.getAttribute("preserveAspectRatio")).toBe("xMidYMin meet");
    expect(deck.getAttribute("aria-busy")).toBe("false");
    const cityTarget = deck.querySelector(TESTIDS.city(tile.index))!;
    expect(cityTarget.getAttribute("aria-description")).toContain("防御 30／40，护盾 6");
    expect([...cityTarget.querySelectorAll("text")].some((text) => text.textContent === "2")).toBe(
      true,
    );

    await act(async () => {
      cityDecodes[0]();
      await Bun.sleep(0);
    });
    expect(visiblePaints).toBe(1);
    expect(terrainDecodes).toBe(1);
    expect(buildingDecodes).toBe(1);
    expect(firstPaintReports).toStrictEqual([undefined]);
    const highlighted = {
      ...shielded,
      state: {
        ...shielded.state,
        isSeatLocation: true,
        isSeatHolding: true,
        reactionTarget: "fire" as const,
      },
    };
    const renderBoard = (scene: typeof initial, thumbCity = city) =>
      root.render(
        <>
          <TileThumb city={thumbCity} />
          <CanvasBoard
            svgRef={svgRef}
            board={board}
            fit={fit}
            cities={[scene]}
            onFirstPaint={reportFirstPaint}
          />
        </>,
      );
    async function commitCity(scene: typeof initial, thumbCity = city) {
      const decoding = Promise.withResolvers<number>();
      const paint = Promise.withResolvers<void>();
      nextCityDecode = decoding.resolve;
      nextPaint = paint.resolve;
      act(() => renderBoard(scene, thumbCity));
      await act(async () => {
        runFrames();
        cityDecodes[await decoding.promise]();
        await paint.promise;
      });
    }
    await commitCity(highlighted);
    expect(cityTarget.hasAttribute("data-city-seat-location")).toBe(true);
    expect(cityTarget.hasAttribute("data-city-seat-holding")).toBe(true);
    expect(cityTarget.getAttribute("aria-description")).toContain("火烧连营待结算");
    expect(visiblePaints).toBe(2);

    const focused = { ...highlighted, state: { ...highlighted.state, reactionTarget: null } };
    await commitCity(focused);
    expect(cityTarget.getAttribute("aria-description")).not.toContain("火烧连营待结算");
    expect(visiblePaints).toBe(3);

    const paint = Promise.withResolvers<void>();
    nextPaint = paint.resolve;
    act(() => renderBoard({ ...focused, state: { ...focused.state, isTaken: true } }));
    await act(async () => {
      runFrames();
      await paint.promise;
    });
    expect(visiblePaints).toBe(4);
    expect(cityDecodes).toHaveLength(4);
    expect(terrainDecodes).toBe(1);
    expect(buildingDecodes).toBe(1);

    setDefense(game, 1, tile.propertyId, 1);
    armPhase(game, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
    giveJinnang(game, 0, ["冲车"]);
    const ram = { type: "useJinnang", cardId: "冲车", handIndex: 0 } as const;
    expect(game.submitCommand(ram)).toBeUndefined();
    expect(game.submitCommand({ ...ram, targets: [tile.index] })).toBeUndefined();
    const conquered = readCity();
    await commitCity(citySceneOf(conquered), conquered);
    expect(cityTarget.getAttribute("aria-description")).toContain("魏持有，1 级");
    expect(buildingDecodes).toBe(2);

    grantProperty(game, 0, tile.propertyId, 2);
    const upgraded = readCity();
    await commitCity(citySceneOf(upgraded), upgraded);
    expect(cityTarget.getAttribute("aria-description")).toContain("魏持有，2 级");
    expect(buildingDecodes).toBe(2);
  } finally {
    act(() => root.unmount());
    window.requestAnimationFrame = oldRequestFrame;
    window.cancelAnimationFrame = oldCancelFrame;
    globalThis.fetch = oldFetch;
    Image.prototype.decode = oldDecode;
    HTMLCanvasElement.prototype.getContext = oldContext;
    URL.createObjectURL = oldCreateURL;
    URL.revokeObjectURL = oldRevokeURL;
    container.remove();
    await releaseHappyDom();
  }
});
