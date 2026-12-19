import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { Theme, rgba } from "@dafung/core/engine/theme";
import { BOARD_ASPECT_RATIO, type BoardLayout } from "./board-viewport";
import { TILE_SCALE, cityTransform, type CityScene } from "./city-scene";
import {
  canvasContext,
  decodeTerrain,
  paintBoard,
  loadBoardFonts,
  buildingBitmap,
  clearBuildingBitmaps,
  rasterizeCity,
} from "./board-raster";
import { cityHighlight, Tile } from "./Tile";
import { buildingAppearanceKey } from "./tile-building";
import { BoardCityTargets } from "./BoardCityTargets";

interface CitySprite {
  scale: number;
  bitmap: Promise<HTMLCanvasElement>;
}

// 选城草选随输入层即时增撤，不能烧进异步底图。选都候选、已公布的城况仍照常绘制。
function cityBackground(city: CityScene): CityScene {
  const { state } = city;
  if (!state.isCityTarget || state.capitalCandidateOrder !== null) return city;
  return {
    ...city,
    state: { ...state, isCityTarget: false, isCityPicked: false, firePreview: null },
  };
}

function cityArtKey({ tier, state }: CityScene) {
  return [
    buildingAppearanceKey({ tier, ownerColorIndex: state.ownerColorIndex }),
    state.isActive,
    state.isCapital,
    state.level,
    state.capitalCandidateOrder === null && state.isCityPicked,
    cityHighlight(state),
  ].join("/");
}

function samePaintInput(a: CityScene, b: CityScene) {
  if (a.tile !== b.tile || a.tier !== b.tier) return false;
  if (a.state === b.state) return true;
  const left = a.state;
  const right = b.state;
  return (
    left.isCityTarget === right.isCityTarget &&
    left.isTaken === right.isTaken &&
    (left.capitalCandidateOrder === null) === (right.capitalCandidateOrder === null) &&
    // 台基高亮相同时，是否在火烧范围内仍影响整城的透明度。
    (left.firePreview === null) === (right.firePreview === null) &&
    cityArtKey(a) === cityArtKey(b)
  );
}

const SEAT_LOCATION_OUTLINE = "M-50 -43H-64V-16M50 -43H64V-16";

export function SeatLocationOutline() {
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
  sprites: Map<string, CitySprite>;
  scale: number;
  plinths: Map<string, Promise<HTMLCanvasElement>>;
  terrain: Promise<HTMLImageElement>;
  fonts: Promise<void>;
}

interface BoardImage {
  cities: readonly CityScene[];
  scale: number;
  terrain: HTMLImageElement;
  sprites: HTMLCanvasElement[];
}

interface PaintedBoard {
  layout: BoardLayout;
  image: BoardImage;
}

export function CanvasBoard({
  svgRef,
  layout,
  cities,
  movingLocation,
  onTileClick,
  onFirstPaint,
  children,
}: {
  svgRef: React.RefObject<SVGSVGElement | null>;
  layout: BoardLayout;
  cities: readonly CityScene[];
  movingLocation?: number;
  onTileClick?: (index: number) => void;
  onFirstPaint?: (error?: string) => void;
  children?: React.ReactNode;
}) {
  const { fit, centers } = layout;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const artRef = useRef<SVGGElement>(null);
  const cache = useRef<RasterCache | null>(null);
  const lastPaint = useRef<PaintedBoard | null>(null);
  const [painted, setPainted] = useState<readonly CityScene[] | null>(null);
  const [failure, setFailure] = useState<string>();
  const previousPaintCities = useRef(cities);
  const displayed = useRef({ artwork: painted, cities });
  const paintCities = useMemo(() => {
    // 仅底图变化才等待异步栅格化，纯读数和逐格定位可直接更新。
    const previous = previousPaintCities.current;
    const background = cities.map(cityBackground);
    return previous.length === background.length &&
      previous.every((city, index) => samePaintInput(city, background[index]))
      ? previous
      : background;
  }, [cities]);
  useLayoutEffect(() => {
    previousPaintCities.current = paintCities;
    // 城匾和读屏可能比贴图更新。换图期间保留该画面最后展示的读数。
    if (painted === paintCities) displayed.current = { artwork: painted, cities };
  }, [paintCities, painted, cities]);
  const sameMap =
    painted === paintCities ||
    (painted !== null &&
      painted.length === paintCities.length &&
      painted.every((city, index) => city.tile === paintCities[index].tile));
  const art = useMemo(() => {
    // 按首次出现顺序各挂一份图稿，显示位置、透明度和触区仍逐城投影。
    const sources = new Map<string, CityScene>();
    const keys = paintCities.map((city) => {
      const key = cityArtKey(city);
      if (!sources.has(key)) sources.set(key, city);
      return key;
    });
    const entries = Array.from(sources);
    const vectors = entries.map(([, city]) => (
      <Tile key={city.tile.index} {...city} rasterSource />
    ));
    return { keys, entries, vectors };
  }, [paintCities]);

  useLayoutEffect(() => {
    if (!layout.projection) return;
    const { viewport } = layout.projection;
    const canvas = canvasRef.current!;
    let revision = 0;
    let disposed = false;
    let pending: number | null = null;

    async function draw(ticket: number) {
      const dpr = window.devicePixelRatio;
      if (canvasContext(canvas).isContextLost?.()) return;
      const width = Math.round(viewport.width * dpr);
      const height = Math.round(viewport.height * dpr);
      // 按整倍像素密度缓存，放大超过当前分辨率时才重制贴图。
      const scale = Math.ceil(viewport.scale * dpr * TILE_SCALE);
      function present(image: BoardImage) {
        paintBoard(
          canvas,
          viewport,
          image.terrain,
          width,
          height,
          centers,
          image.cities,
          image.sprites,
        );
        lastPaint.current = { layout, image };
        setPainted(image.cities);
        setFailure(undefined);
      }
      // 同图重排先同步投影最近一份完整图稿。新城况或更高清的贴图仍整批提交。
      const last = lastPaint.current;
      if (sameMap && last) {
        if (last.layout !== layout) present(last.image);
        if (last.image.cities === paintCities && last.image.scale >= scale) return;
      }
      if (cache.current === null)
        cache.current = {
          sprites: new Map(),
          scale,
          plinths: new Map(),
          terrain: decodeTerrain(),
          fonts: loadBoardFonts(paintCities),
        };
      const prepared = cache.current;
      if (prepared.scale !== scale) {
        prepared.scale = scale;
        prepared.plinths.clear();
      }
      const spritesByArt = new Map<string, CitySprite>();
      art.entries.forEach(([key, city], index) => {
        const previous = prepared.sprites.get(key);
        if (previous && previous.scale >= scale) {
          spritesByArt.set(key, previous);
          return;
        }
        const source = artRef.current!.children[index] as SVGGElement;
        if (source.getAttribute("data-city-art") !== String(city.tile.index))
          throw new Error("城池贴图与盘面状态顺序不一致");
        const { ownerColorIndex } = city.state;
        const buildingKey = buildingAppearanceKey({ tier: city.tier, ownerColorIndex });
        const building = buildingBitmap(buildingKey, source);
        const bitmap = rasterizeCity(source, building, ownerColorIndex, scale, prepared.plinths);
        spritesByArt.set(key, { scale, bitmap });
      });
      // 只留本批在用的贴图，换主、升级和高亮不会积累旧版本。
      prepared.sprites = spritesByArt;
      const images = art.keys.map((key) => spritesByArt.get(key)!.bitmap);
      const [terrain, sprites] = await Promise.all([
        prepared.terrain,
        Promise.all(images),
        prepared.fonts,
      ]);
      // 仅把最新一批完整画面提交到屏幕。
      if (disposed || ticket !== revision || canvasContext(canvas).isContextLost?.()) return;
      present({ terrain, sprites, scale, cities: paintCities });
    }

    function redraw() {
      pending = null;
      const ticket = revision;
      void draw(ticket).catch((error: unknown) => {
        if (disposed || ticket !== revision) return;
        cache.current = null;
        setFailure(error instanceof Error ? error.message : String(error));
      });
    }

    function refresh() {
      revision++;
      if (pending === null) pending = requestAnimationFrame(redraw);
    }

    function loseContext() {
      revision++;
      lastPaint.current = null;
      setPainted(null);
    }

    function restore() {
      cache.current = null;
      clearBuildingBitmaps();
      refresh();
    }

    if (sameMap && lastPaint.current?.layout !== layout) redraw();
    else refresh();
    canvas.addEventListener("contextlost", loseContext);
    canvas.addEventListener("contextrestored", restore);
    return () => {
      disposed = true;
      if (pending !== null) cancelAnimationFrame(pending);
      canvas.removeEventListener("contextlost", loseContext);
      canvas.removeEventListener("contextrestored", restore);
    };
  }, [layout, centers, paintCities, sameMap, art]);

  const ready = failure === undefined && sameMap;
  const paintedCities = !ready
    ? []
    : painted === paintCities
      ? cities
      : displayed.current.artwork === painted
        ? displayed.current.cities
        : painted;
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
    <div className="bv-deck" aria-busy={!ready}>
      <canvas className="bv-city-canvas" ref={canvasRef} aria-hidden="true" hidden={!ready} />
      <svg
        id="board"
        ref={svgRef}
        viewBox={[fit.x, fit.y, fit.w, fit.h].join(" ")}
        preserveAspectRatio={BOARD_ASPECT_RATIO}
        className="bv-city-input"
      >
        <g ref={artRef} display="none" aria-hidden="true">
          {art.vectors}
        </g>
        <g aria-hidden="true" pointerEvents="none">
          {paintedCities.map(({ tile, state }) =>
            state.isSeatLocation && tile.index !== movingLocation ? (
              <g key={tile.index} transform={cityTransform(centers[tile.index])}>
                <SeatLocationOutline />
              </g>
            ) : null,
          )}
        </g>
        <BoardCityTargets
          layout={layout}
          cities={cities}
          paintedCities={paintedCities}
          onTileClick={onTileClick}
        />
      </svg>
      {ready && children}
      {failure !== undefined ? (
        <p className="bv-raster-error" role="alert">
          棋盘绘制失败。{failure}
        </p>
      ) : null}
    </div>
  );
}
