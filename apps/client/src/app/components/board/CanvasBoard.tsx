import { memo, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Board } from "@dafung/core/engine/board";
import { Theme, rgba } from "@dafung/core/engine/theme";
import { BOARD_ASPECT_RATIO, fitBoardViewport, type ViewBox } from "./board-viewport";
import { TILE_SCALE, cityTransform, type CityScene } from "./city-scene";
import {
  canvasContext,
  paintBoard,
  rasterizeBuilding,
  rasterizeCity,
  rasterizeTerrain,
} from "./board-raster";
import { RoadsLayer } from "./StaticLayers";
import { CapitalFlag } from "./CapitalFlag";
import { Tile } from "./Tile";
import { buildingAppearanceKey } from "./tile-building";
import { BoardCityTargets } from "./BoardCityTargets";

const TerrainArt = memo(function TerrainArt({
  terrainRef,
  board,
}: {
  terrainRef: React.RefObject<SVGGElement | null>;
  board: Board;
}) {
  return (
    <g ref={terrainRef} display="none" aria-hidden="true">
      <RoadsLayer board={board} />
    </g>
  );
});

interface CitySprite {
  city: CityScene;
  bitmap: Promise<HTMLCanvasElement>;
}

function sameArt(a: CityScene, b: CityScene) {
  if (a.tile !== b.tile || a.tier !== b.tier) return false;
  if (a.state === b.state) return true;
  // 都城旗、席位所在城与燃烧读数在 SVG 上显示，压暗和灰化在合成时应用。
  const left = a.state;
  const right = b.state;
  return (
    left.ownerColorIndex === right.ownerColorIndex &&
    left.isActive === right.isActive &&
    left.capitalCandidateOrder === right.capitalCandidateOrder &&
    left.defense === right.defense &&
    left.shieldPoints === right.shieldPoints &&
    left.level === right.level &&
    left.isCityPicked === right.isCityPicked &&
    left.isSeatHolding === right.isSeatHolding &&
    left.firePreview === right.firePreview &&
    left.reactionTarget === right.reactionTarget
  );
}

function samePaintInput(a: CityScene, b: CityScene) {
  if (!sameArt(a, b)) return false;
  const left = a.state;
  const right = b.state;
  return (
    left.isCapital === right.isCapital &&
    left.isSeatLocation === right.isSeatLocation &&
    left.isCityTarget === right.isCityTarget &&
    left.isTaken === right.isTaken &&
    left.ownerGuohao === right.ownerGuohao &&
    left.fireMarks === right.fireMarks &&
    left.fireProgress === right.fireProgress
  );
}

const SEAT_LOCATION_OUTLINE = "M-50 -43H-64V-16M50 -43H64V-16";

function SeatLocationOutline() {
  return (
    <g fill="none" strokeLinecap="round" strokeLinejoin="round">
      <path
        d={SEAT_LOCATION_OUTLINE}
        stroke={rgba(Theme.cityArt.focusedPlinthEdge)}
        strokeWidth={7}
      />
      <path d={SEAT_LOCATION_OUTLINE} stroke={rgba(Theme.cityArt.focusedPlaque)} strokeWidth={3} />
    </g>
  );
}

interface RasterCache {
  board: Board;
  fit: ViewBox;
  width: number;
  height: number;
  topInset: number;
  sprites: Map<number, CitySprite>;
  terrain: Promise<HTMLCanvasElement>;
}

export function CanvasBoard({
  svgRef,
  board,
  fit,
  cities,
  onTileClick,
  onFirstPaint,
}: {
  svgRef: React.RefObject<SVGSVGElement | null>;
  board: Board;
  fit: ViewBox;
  cities: readonly CityScene[];
  onTileClick?: (index: number) => void;
  onFirstPaint?: (error?: string) => void;
}) {
  const deckRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const terrainRef = useRef<SVGGElement>(null);
  const artRef = useRef<SVGGElement>(null);
  const cache = useRef<RasterCache | null>(null);
  const buildings = useRef(new Map<string, Promise<HTMLCanvasElement>>());
  const [painted, setPainted] = useState<{ board: Board; cities: readonly CityScene[] } | null>(
    null,
  );
  const [failure, setFailure] = useState<string>();
  const previousPaintCities = useRef(cities);
  const paintCities = useMemo(() => {
    // 等绘制提交后一起更新城池标记与读数。
    const previous = previousPaintCities.current;
    return previous.length === cities.length &&
      previous.every((city, index) => samePaintInput(city, cities[index]))
      ? previous
      : cities;
  }, [cities]);
  useLayoutEffect(() => {
    previousPaintCities.current = paintCities;
  }, [paintCities]);
  const vectorCities = useMemo(
    () => paintCities.map((city) => <Tile key={city.tile.index} {...city} rasterSource />),
    [paintCities],
  );

  useLayoutEffect(() => {
    const deck = deckRef.current!;
    const canvas = canvasRef.current!;
    const svg = svgRef.current!;
    let revision = 0;
    let disposed = false;
    let pending: number | null = null;
    let last: { width: number; height: number; topInset: number; dpr: number } | null = null;

    async function draw(ticket: number) {
      const { clientWidth: cssWidth, clientHeight: cssHeight } = deck;
      const cityHeight = svg.clientHeight;
      if (cssWidth <= 0 || cssHeight <= 0 || cityHeight <= 0) return;
      // SVG 与 HTML 坐标宿主从亮牌区下方起算。画布从整幅地形的上沿起算。
      const topInset = cssHeight - cityHeight;
      const dpr = window.devicePixelRatio;
      if (
        last?.width === cssWidth &&
        last.height === cssHeight &&
        last.topInset === topInset &&
        last.dpr === dpr
      )
        return;
      const viewport = fitBoardViewport(fit, cssWidth, cssHeight, topInset);
      const width = Math.round(cssWidth * dpr);
      const height = Math.round(cssHeight * dpr);
      let prepared = cache.current;
      if (
        prepared?.board !== board ||
        prepared.fit !== fit ||
        prepared.width !== width ||
        prepared.height !== height ||
        prepared.topInset !== topInset
      ) {
        prepared = {
          board,
          fit,
          width,
          height,
          topInset,
          sprites: new Map(),
          terrain: rasterizeTerrain(terrainRef.current!, viewport, width, height),
        };
        cache.current = prepared;
      }
      const art = artRef.current!;
      const images = paintCities.map((city, index) => {
        const previous = prepared.sprites.get(city.tile.index);
        if (previous && sameArt(previous.city, city)) return previous.bitmap;
        const source = art.children[index] as SVGGElement;
        if (source.getAttribute("data-city-art") !== String(city.tile.index))
          throw new Error("城池贴图与盘面状态顺序不一致");
        const { ownerColorIndex } = city.state;
        const key = buildingAppearanceKey({ tier: city.tier, ownerColorIndex });
        let building = buildings.current.get(key);
        if (building === undefined) {
          const facade = source.querySelector<SVGSVGElement>("[data-city-building]");
          if (facade === null) throw new Error("城池贴图缺少城楼图稿 " + city.tile.index);
          building = rasterizeBuilding(facade).catch((error) => {
            buildings.current.delete(key);
            throw error;
          });
          buildings.current.set(key, building);
        }
        const bitmap = rasterizeCity(
          source,
          building,
          ownerColorIndex,
          viewport.scale * dpr * TILE_SCALE,
        );
        prepared.sprites.set(city.tile.index, { city, bitmap });
        return bitmap;
      });
      const [terrain, sprites] = await Promise.all([prepared.terrain, Promise.all(images)]);
      // 仅把最新一批完整画面提交到屏幕。
      if (disposed || ticket !== revision || canvasContext(canvas).isContextLost?.()) return;
      paintBoard(canvas, viewport, terrain, width, height, paintCities, sprites);
      last = { width: cssWidth, height: cssHeight, topInset, dpr };
      setPainted({ board, cities: paintCities });
      setFailure(undefined);
    }

    function refresh() {
      revision++;
      if (pending !== null) return;
      pending = requestAnimationFrame(() => {
        pending = null;
        const ticket = revision;
        void draw(ticket).catch((error: unknown) => {
          if (disposed || ticket !== revision) return;
          cache.current = null;
          setFailure(error instanceof Error ? error.message : String(error));
        });
      });
    }

    function loseContext() {
      revision++;
      setPainted(null);
    }

    function restore() {
      last = null;
      cache.current = null;
      refresh();
    }

    refresh();
    const resize = new ResizeObserver(refresh);
    resize.observe(deck);
    resize.observe(svg);
    window.addEventListener("resize", refresh);
    canvas.addEventListener("contextlost", loseContext);
    canvas.addEventListener("contextrestored", restore);
    return () => {
      disposed = true;
      if (pending !== null) cancelAnimationFrame(pending);
      resize.disconnect();
      window.removeEventListener("resize", refresh);
      canvas.removeEventListener("contextlost", loseContext);
      canvas.removeEventListener("contextrestored", restore);
    };
  }, [board, paintCities, fit, svgRef]);

  const ready = failure === undefined && painted?.board === board;
  const paintedCities = ready ? painted.cities : [];
  const reportedFirstPaint = useRef(false);
  useLayoutEffect(() => {
    if (reportedFirstPaint.current) return;
    if (ready) {
      reportedFirstPaint.current = true;
      onFirstPaint?.();
    } else if (failure !== undefined) {
      onFirstPaint?.(failure);
    }
  }, [ready, failure, onFirstPaint]);
  return (
    <div className="bv-deck" aria-busy={!ready} ref={deckRef}>
      <canvas className="bv-city-canvas" ref={canvasRef} aria-hidden="true" hidden={!ready} />
      <svg
        id="board"
        ref={svgRef}
        viewBox={[fit.x, fit.y, fit.w, fit.h].join(" ")}
        preserveAspectRatio={BOARD_ASPECT_RATIO}
        className="bv-city-input"
      >
        <TerrainArt terrainRef={terrainRef} board={board} />
        <g ref={artRef} display="none" aria-hidden="true">
          {vectorCities}
        </g>
        <g aria-hidden="true" pointerEvents="none">
          {paintedCities.map(({ tile, state }) =>
            state.isCapital || state.isSeatLocation ? (
              <g key={tile.index} transform={cityTransform(tile.position)}>
                {state.isSeatLocation && <SeatLocationOutline />}
                {state.isCapital && <CapitalFlag level={state.level} />}
              </g>
            ) : null,
          )}
        </g>
        <BoardCityTargets cities={cities} paintedCities={paintedCities} onTileClick={onTileClick} />
      </svg>
      {failure !== undefined ? (
        <p className="bv-raster-error" role="alert">
          棋盘绘制失败。{failure}
        </p>
      ) : null}
    </div>
  );
}
