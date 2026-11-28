// 使用真实棋盘接线，控制解码完成的先后次序。平台替身只记录最终提交到可见画布的次数。
import { expect, it } from "bun:test";
import { act } from "react";
import { GameEngine } from "@dafung/core/engine/authority";
import { loadMap } from "@dafung/core/engine/board-loader";
import { createDice } from "@dafung/core/engine/dice";
import { armHero, armPhase, grantProperty, placePlayer } from "@dafung/core/engine/planter";
import { readSeatBoard } from "@dafung/core/protocol/seat-queries";
import { projectSeatSummary } from "@dafung/core/room/seat-projection";
import { CanvasBoard } from "@app/components/board/CanvasBoard";
import { computeFitView } from "@app/components/board/board-viewport";
import { CITY_ART_URLS } from "@app/components/board/city-art";
import { citySceneOf } from "@app/components/board/city-scene";
import { TileThumb } from "@app/screens/game/TileThumb";
import { TESTIDS } from "@app/screens/game/testids";
import mapData from "../../packages/core/maps/zhongyuan.json";
import { ensureHappyDom, releaseHappyDom } from "./happy-dom-register";

it("棋盘只提交最新城池贴图，复用地形与城楼，并与城池卡显示同一城况", async () => {
  ensureHappyDom();
  const { createRoot } = await import("react-dom/client");
  const map = loadMap(mapData);
  const { board, catalog } = map;
  const tile = board.tiles.find((tile) => tile.event === undefined);
  if (tile === undefined || tile.propertyId === null) throw new Error("中原争霸缺少普通城");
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
  armHero(game, 0, "zhouyu", ["huogong"]);
  armPhase(game, { phase: "Playing", activeIndex: 0, turnPhase: "AwaitingJinnang" });
  game.submitCommand({ type: "useHeroSkill", heroId: "zhouyu", skillId: "huogong" });
  game.submitCommand({
    type: "useHeroSkill",
    heroId: "zhouyu",
    skillId: "huogong",
    targets: [tile.index],
  });
  for (let ended = 0; ended < 2; ended++) {
    armPhase(game, { turnPhase: "AwaitingDecision" });
    game.submitCommand({ type: "endDecision" });
  }
  const city = readSeatBoard(projectSeatSummary(game, 0).players, map).cities[tile.index];
  const fit = computeFitView(board.tiles);
  const initial = citySceneOf(city);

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
  const firstPaintReports: (string | undefined)[] = [];
  const reportFirstPaint = (error?: string) => firstPaintReports.push(error);
  const blobs = new Map<string, Blob>();
  const cityDecodes: (() => void)[] = [];
  const queuedCities = Promise.withResolvers<void>();
  const firstPaint = Promise.withResolvers<void>();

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
    if (!markup.includes("data-city-art")) {
      terrainDecodes++;
      return;
    }
    const decoding = Promise.withResolvers<void>();
    cityDecodes.push(decoding.resolve);
    if (cityDecodes.length === 2) queuedCities.resolve();
    await decoding.promise;
  };

  Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
    value(this: HTMLCanvasElement) {
      const visible = container.contains(this);
      return {
        setTransform() {},
        transform() {},
        clearRect() {
          if (visible) {
            visiblePaints++;
            firstPaint.resolve();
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
    expect(thumb.querySelector("[data-defense='30']")?.textContent).toBe("30");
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
      clientWidth: { value: 744 },
      clientHeight: { value: 390 },
    });
    act(runFrames);
    const active = { ...initial, state: { ...initial.state, isActive: true } };
    act(() =>
      root.render(
        <>
          <TileThumb city={city} />
          <CanvasBoard
            svgRef={svgRef}
            board={board}
            fit={fit}
            cities={[active]}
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
    expect(deck.getAttribute("aria-busy")).toBe("false");
    expect(deck.querySelector(TESTIDS.cityShield(tile.index))?.textContent).toBe("30");
    const cityTarget = deck.querySelector(TESTIDS.city(tile.index))!;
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
      ...active,
      state: { ...active.state, isSeatLocation: true, isSeatHolding: true },
    };
    const renderBoard = (scene: typeof initial) =>
      root.render(
        <>
          <TileThumb city={city} />
          <CanvasBoard
            svgRef={svgRef}
            board={board}
            fit={fit}
            cities={[scene]}
            onFirstPaint={reportFirstPaint}
          />
        </>,
      );
    act(() => renderBoard(highlighted));
    await act(async () => {
      runFrames();
      await Bun.sleep(0);
    });
    expect(cityTarget.hasAttribute("data-city-seat-location")).toBe(true);
    expect(cityTarget.hasAttribute("data-city-seat-holding")).toBe(true);
    expect(visiblePaints).toBe(1);

    act(() => renderBoard({ ...highlighted, state: { ...highlighted.state, isTaken: true } }));
    await act(async () => {
      runFrames();
      await Bun.sleep(0);
    });
    expect(visiblePaints).toBe(2);
    expect(cityDecodes).toHaveLength(2);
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
