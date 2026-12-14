// 使用真实棋盘接线，控制解码完成的先后次序。平台替身记录可见画布的提交和落位。
import { expect, it, spyOn } from "bun:test";
import { act } from "react";
import { GameEngine } from "@dafung/core/engine/authority";
import { loadMap } from "@dafung/core/engine/board-loader";
import { TOKEN_SLOT_OFFSETS } from "@dafung/core/engine/constants";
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
import { computeBoardLayout } from "@app/components/board/board-viewport";
import { CITY_ART_URLS } from "@app/components/board/city-art";
import {
  CITY_ART_BOX,
  TILE_SCALE,
  citySceneOf,
  cityTransform,
} from "@app/components/board/city-scene";
import { TileThumb } from "@app/screens/game/TileThumb";
import { TESTIDS } from "@app/screens/game/testids";
import { resetFxOrchestration } from "@app/fx/orchestrator";
import { publicCardsForSnapshot } from "@app/fx/public-cards";
import mapData from "../../packages/core/maps/zhongyuan.json";
import guanzhong from "../../packages/core/maps/guanzhong.json";
import { ensureHappyDom, releaseHappyDom } from "./happy-dom-register";

function setSvgSize(width: number, height: number) {
  Object.defineProperties(SVGSVGElement.prototype, {
    clientWidth: { get: () => width, configurable: true },
    clientHeight: { get: () => height, configurable: true },
  });
}

it("公开范围显示火烧连营实际受击城与拦检暂驻城，收窗后撤下", async () => {
  ensureHappyDom();
  resetFxOrchestration();
  const { BoardView } = await import("@app/components/board/BoardView");
  setSvgSize(844, 390);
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
          mapId="zhongyuan"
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

function observeResize(selector: string) {
  const NativeObserver = globalThis.ResizeObserver;
  const callbacks = new Map<ResizeObserver, ResizeObserverCallback>();
  globalThis.ResizeObserver = class extends NativeObserver {
    constructor(private readonly resized: ResizeObserverCallback) {
      super(resized);
    }
    override observe(target: Element) {
      if (target.matches(selector)) callbacks.set(this, this.resized);
    }
    override disconnect() {
      callbacks.delete(this);
    }
  };
  return {
    notify: () =>
      act(() => {
        for (const [observer, callback] of callbacks) callback([], observer);
      }),
    [Symbol.dispose]() {
      globalThis.ResizeObserver = NativeObserver;
    },
  };
}

it("保持席位定位并切换到较长国号，已亮出的牌避开变宽的定位回执", async () => {
  ensureHappyDom();
  resetFxOrchestration();
  const { BoardView } = await import("@app/components/board/BoardView");
  const { NoticeBanner } = await import("@app/screens/game/NoticeBanner");
  const { createRoot } = await import("react-dom/client");
  const map = loadMap(guanzhong);
  const game = new GameEngine(map.board, map.catalog, createDice(7), {
    seats: ["魏", "东吴"].map((guohao) => ({ name: guohao, guohao, isBot: false })),
    targetNetWorth: map.targetNetWorth,
    startingCash: map.startingCash,
    startingTreasures: 0,
  });
  const fire = { type: "useJinnang", cardId: "火烧连营", handIndex: 0 } as const;
  grantProperty(game, 1, map.board.at(1).propertyId, 1);
  giveJinnang(game, 0, ["火烧连营"]);
  giveJinnang(game, 1, ["识破诡计"]);
  armPhase(game, { phase: "Playing", activeIndex: 0, turnPhase: "AwaitingJinnang" });
  expect(game.submitCommand(fire)).toBeUndefined();
  expect(game.submitCommand({ ...fire, targets: [0] })).toBeUndefined();
  const snapshot = { ...projectSeatSummary(game, 0), events: [] };
  const table = publicCardsForSnapshot(snapshot);
  expect(table).not.toBeNull();
  const seatBoard = readSeatBoard(snapshot.players, map);
  const host = document.body.appendChild(document.createElement("div"));
  host.className = "board-area";
  const root = createRoot(host);
  const locate = (locatedSeat: number) =>
    act(() =>
      root.render(
        <>
          <BoardView
            board={map.board}
            mapId="guanzhong"
            seatBoard={seatBoard}
            locatedSeat={locatedSeat}
          />
          <NoticeBanner snapshot={snapshot} table={table} frame={null} />
        </>,
      ),
    );
  try {
    using resize = observeResize(".bv-seat-location");
    const getRect = HTMLElement.prototype.getBoundingClientRect;
    using _measure = spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function (this: HTMLElement) {
        if (this === host) return new DOMRect(0, 0, 421, 323);
        if (this.matches(".bv-pawn")) {
          const seat = this.closest(".bv-token")!.getAttribute("data-token-player");
          return seat === seatBoard.seats[0].id
            ? new DOMRect(340, 44, 40, 40)
            : new DOMRect(207, 203, 40, 40);
        }
        if (this.matches(".bv-seat-location"))
          return new DOMRect(8, 6, this.textContent.startsWith("魏") ? 74 : 88, 24);
        if (this.matches(".public-card-slot"))
          return new DOMRect(parseFloat(this.style.left), parseFloat(this.style.top), 240, 72);
        return getRect.call(this);
      },
    );
    locate(0);
    const slot = host.querySelector(".public-card-slot")!;
    expect(slot.getAttribute("data-edge")).toBe("top");
    const location = host.querySelector(".bv-seat-location")!;
    expect(slot.getBoundingClientRect().left).toBeGreaterThan(
      location.getBoundingClientRect().right,
    );
    locate(1);
    resize.notify();
    expect(host.querySelector(".public-card-slot")).toBe(slot);
    const card = slot.getBoundingClientRect();
    const label = location.getBoundingClientRect();
    expect(card.left >= label.right || card.top >= label.bottom).toBe(true);
  } finally {
    act(() => root.unmount());
    host.remove();
    await releaseHappyDom();
  }
});

it("关中图可用宽高变化后，城格触区、同城选人入口和草选棋子跟随都城旗", async () => {
  ensureHappyDom();
  resetFxOrchestration();
  setSvgSize(0, 0);
  const { BoardView } = await import("@app/components/board/BoardView");
  const { createRoot } = await import("react-dom/client");
  const map = loadMap(guanzhong);
  const { board, catalog } = map;
  const seed = 142_878;
  const game = new GameEngine(board, catalog, createDice(seed), {
    seats: ["魏", "蜀", "吴", "燕", "陇", "晋", "汉", "秦"].map((guohao) => ({
      name: guohao,
      guohao,
      isBot: false,
    })),
    targetNetWorth: map.targetNetWorth,
    startingCash: map.startingCash,
    startingTreasures: map.startingTreasures,
    seed,
  });
  game.beginCapitalSelection();
  while (game.phase === "Setup") {
    expect(game.pickCapital(game.currentSetupPlayerIndex, game.offeredCapitals[0]).ok).toBe(true);
  }
  const capital = game.players[0].capitalIndex;
  for (const seat of [0, 1, 2]) placePlayer(game, seat, capital);
  const seatBoard = readSeatBoard(projectSeatSummary(game, 0).players, map);
  const { seats } = seatBoard;
  const targets = {
    scope: "test",
    available: new Set(seats.map((p) => p.id)),
    selected: new Set([seats[1].id]),
    locked: false,
    onPick() {},
  };
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    using resize = observeResize("#board");
    act(() =>
      root.render(
        <BoardView mapId="guanzhong" board={board} seatBoard={seatBoard} pawnTargets={targets} />,
      ),
    );
    const svg = host.querySelector("#board")!;
    for (const [width, height] of [
      [421, 273],
      [525, 265],
      [648, 319],
    ]) {
      Object.defineProperties(svg, {
        clientWidth: { value: width, configurable: true },
        clientHeight: { value: height, configurable: true },
      });
      resize.notify();
      const { centers } = computeBoardLayout(board, { mapId: "guanzhong", width, height });
      const center = centers[capital];
      expect(svg.querySelector(TESTIDS.city(capital))!.getAttribute("transform")).toBe(
        cityTransform(center),
      );
      const group = host.querySelector<HTMLElement>(".bv-pawn-group-trigger")!;
      const picked = host.querySelector<HTMLElement>("[data-pawn-picked]")!;
      expect(parseFloat(group.style.left)).toBeCloseTo(center.x);
      expect(parseFloat(group.style.top)).toBeCloseTo(center.y + TOKEN_SLOT_OFFSETS[0].y);
      expect(picked.style.transform).toBe(
        `translate(${center.x}px, ${center.y + TOKEN_SLOT_OFFSETS[0].y}px)`,
      );
      const flags = host.querySelectorAll("#bv-tokens > svg > g");
      expect([...flags].map((flag) => flag.getAttribute("transform"))).toContain(
        cityTransform(center),
      );
    }
  } finally {
    act(() => root.unmount());
    host.remove();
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
  // 让洛阳的显示城心偏离地图坐标，才能发现绕过显示位置的绘制和触区。
  const center = { x: 40, y: -400 };
  const centers = [...computeBoardLayout(board).centers];
  centers[tile.index] = center;
  const layout = { fit, centers };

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
  let paintedCenter: { x: number; y: number } | undefined;
  let paintedRoad: { x: number; y: number }[] = [];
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
    if (this.src.endsWith(CITY_ART_URLS.terrain)) {
      terrainDecodes++;
      return;
    }
    const markup = await blobs.get(this.src)!.text();
    if (markup.includes("data-city-building")) {
      buildingDecodes++;
      if (markup.includes(CITY_ART_URLS.buildings) || markup.includes(CITY_ART_URLS.roof))
        throw new Error("城楼贴图需要内嵌素材");
      return;
    }
    if (markup.includes("data-city-plinth-back")) return;
    const decoding = Promise.withResolvers<void>();
    cityDecodes.push(decoding.resolve);
    if (cityDecodes.length === 2) queuedCities.resolve();
    nextCityDecode?.(cityDecodes.length - 1);
    await decoding.promise;
  };

  Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
    value(this: HTMLCanvasElement) {
      const visible = container.contains(this);
      let path: typeof paintedRoad = [];
      return {
        beginPath() {
          path = [];
        },
        moveTo(x: number, y: number) {
          path.push({ x, y });
        },
        lineTo(x: number, y: number) {
          path.push({ x, y });
        },
        closePath() {
          if (visible) paintedRoad = path;
        },
        stroke() {},
        translate() {},
        rotate() {},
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
        drawImage(_source: CanvasImageSource, x: number, y: number) {
          if (visible)
            paintedCenter = {
              x: x - CITY_ART_BOX.x * TILE_SCALE,
              y: y - CITY_ART_BOX.y * TILE_SCALE,
            };
        },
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
            layout={layout}
            cities={[initial]}
            onFirstPaint={reportFirstPaint}
          />
        </>,
      ),
    );
    const deck = container.querySelector(".bv-deck")!;
    let deckWidth = 400;
    Object.defineProperties(deck, {
      clientWidth: { get: () => deckWidth },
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
            layout={layout}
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
    expect(paintedCenter).toEqual(center);
    expect(cityTarget.getAttribute("transform")).toBe(cityTransform(center));
    expect(paintedRoad).toEqual(centers);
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
    const renderBoard = (scene: typeof initial, thumbCity = city, projection = layout) =>
      root.render(
        <>
          <TileThumb city={thumbCity} />
          <CanvasBoard
            svgRef={svgRef}
            layout={projection}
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

    // 视口 resize 早于沙盘尺寸通知，不能先按旧城心多画一遍。
    const beforeResize = visiblePaints;
    const decodes = cityDecodes.length;
    for (const width of [360, 320]) {
      deckWidth = width;
      act(() => {
        window.dispatchEvent(new Event("resize"));
        runFrames();
      });
      const shifted = [...centers];
      shifted[tile.index] = { x: width - 400, y: center.y };
      act(() => renderBoard(citySceneOf(upgraded), upgraded, { fit, centers: shifted }));
      expect(deck.querySelector("canvas")!.hidden).toBe(false);
      expect(deck.getAttribute("aria-busy")).toBe("false");
      expect(paintedCenter).toEqual(shifted[tile.index]);
      expect(paintedRoad).toEqual(shifted);
      expect(cityTarget.getAttribute("transform")).toBe(cityTransform(shifted[tile.index]));
    }
    await act(async () => {
      runFrames();
      await Bun.sleep(0);
    });
    expect(visiblePaints).toBe(beforeResize + 2);
    expect(cityDecodes).toHaveLength(decodes);
    expect(terrainDecodes).toBe(1);
    expect(visibleWorldTransform).toEqual([0.2, 0, 0, 0.2, 160, 202]);

    // 放大后等高清贴图时仍可点城。解码期间再次收窄，不能用放大时的投影盖掉触区。
    const enlarging = Promise.withResolvers<number>();
    nextCityDecode = enlarging.resolve;
    const enlarged = { fit: { x: -400, y: -500, w: 800, h: 800 }, centers };
    deckWidth = 400;
    act(() => renderBoard(citySceneOf(upgraded), upgraded, enlarged));
    expect(deck.getAttribute("aria-busy")).toBe("false");
    expect(visibleWorldTransform).toEqual([0.5, 0, 0, 0.5, 200, 302]);
    const beforeDecode = visiblePaints;
    await act(async () => {
      const index = await enlarging.promise;
      deckWidth = 280;
      cityDecodes[index]();
      await Bun.sleep(0);
    });
    expect(visiblePaints).toBe(beforeDecode);
    await act(async () => {
      runFrames();
      await Bun.sleep(0);
    });
    expect(visibleWorldTransform).toEqual([0.35, 0, 0, 0.35, 140, 227]);
    expect(visiblePaints).toBe(beforeDecode + 1);
    // 更换地图时不能把同序号的旧城贴到新地图。
    const nextMap = loadMap(guanzhong);
    const firstTile = nextMap.board.at(0);
    const nextCity = citySceneOf({
      tile: firstTile,
      property: nextMap.catalog.get(firstTile.propertyId)!,
      owner: null,
      capital: null,
    });
    act(() =>
      renderBoard(nextCity, upgraded, {
        fit,
        centers: [...computeBoardLayout(nextMap.board).centers],
      }),
    );
    expect(deck.querySelector("canvas")!.hidden).toBe(true);
    expect(deck.getAttribute("aria-busy")).toBe("true");
    expect(firstPaintReports).toStrictEqual([undefined]);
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
