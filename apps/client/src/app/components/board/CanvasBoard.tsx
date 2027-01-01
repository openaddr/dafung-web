import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { recordFrameWork, timeFrameWait } from "@app/frameDiag";
import { Theme, rgba } from "@dafung/core/engine/theme";
import { BOARD_ASPECT_RATIO, type BoardLayout } from "./board-viewport";
import { TILE_SCALE, cityHighlight, cityTransform, type CityScene } from "./city-scene";
import { decodeTerrain, loadBoardFonts, buildingBitmap, rasterizeCity } from "./board-raster";
import { BoardBackdrop } from "./StaticLayers";
import { Tile } from "./Tile";
import { buildingAppearanceKey, BuildingSource } from "./tile-building";
import { CITY_ART_CELL, cityBuildingBox } from "./city-art";
import { CityGround } from "./CityGround";
import { BoardCityTargets } from "./BoardCityTargets";
import { BoardFireTips } from "./CityBurningBadge";

interface CitySprite {
  scale: number;
  bitmap: Promise<HTMLImageElement>;
}

// 草选和定位描边随输入层即时增撤，不能烧进异步底图。选都候选、已公布的城况仍照常绘制。
function cityBackground(city: CityScene): CityScene {
  const { state } = city;
  const draft = state.isCityTarget && state.capitalCandidateOrder === null;
  if (!draft && !state.isSeatHolding) return city;
  return {
    ...city,
    state: {
      ...state,
      isSeatHolding: false,
      ...(draft && { isCityTarget: false, isCityPicked: false, firePreview: null }),
    },
  };
}

// 等级和都城旗由城匾与棋子层绘制，同一座城升降级时复用底图。
function cityArtKey({ tier, state }: CityScene) {
  return [
    buildingAppearanceKey({ tier, ownerColorIndex: state.ownerColorIndex }),
    state.isActive,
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
    // 城楼轮廓相同时，是否在火烧范围内仍影响整城的透明度。
    (left.firePreview === null) === (right.firePreview === null) &&
    cityArtKey(a) === cityArtKey(b)
  );
}

// 定位用两侧折角，让开旗面和城匾四角框。快查与选人保留原来的青色角标。
const SEAT_LOCATION_OUTLINE = "M-61 -25L-69 -13L-61 -1M61 -25L69 -13L61 -1";
const CITY_MARK = "M-50 -43H-64V-16M50 -43H64V-16";

export function SeatLocationOutline({ locating }: { locating: boolean }) {
  const d = locating ? SEAT_LOCATION_OUTLINE : CITY_MARK;
  return (
    <g fill="none" strokeLinecap="round" strokeLinejoin="round">
      <path
        d={d}
        stroke={rgba(locating ? Theme.bgDeep : Theme.cityArt.focusEdge)}
        strokeWidth={7}
      />
      <path
        d={d}
        stroke={rgba(locating ? Theme.paper : Theme.cityArt.focusedPlaque)}
        strokeWidth={locating ? 4 : 3}
      />
    </g>
  );
}

interface RasterCache {
  sprites: Map<string, CitySprite>;
  vacant: Map<string, { scale: number; bitmap: HTMLImageElement }>;
  terrain: Promise<HTMLImageElement>;
  fonts: Promise<void>;
}

// 无主底图不含城名、序号、席位或命中区域。同页换局保留每档的一张高清成片。
const vacantByPage = new WeakMap<Document, RasterCache["vacant"]>();
function vacantSprites() {
  let vacant = vacantByPage.get(document);
  if (!vacant) {
    vacant = new Map();
    vacantByPage.set(document, vacant);
  }
  return vacant;
}

interface BoardImage {
  cities: readonly CityScene[];
  scale: number;
  sprites: (HTMLImageElement | null)[];
}

// 归属已交接时，贴图解码期间在原城心直接显示同一份图稿。城匾仍由触区层绘制。
function PendingCity({ tier, state }: CityScene) {
  return (
    <>
      <CityGround tier={tier} state={state} />
      <svg
        {...cityBuildingBox({ tier, ownerColorIndex: state.ownerColorIndex })}
        viewBox={`0 0 ${CITY_ART_CELL.width} ${CITY_ART_CELL.height}`}
      >
        <BuildingSource tier={tier} ownerColorIndex={state.ownerColorIndex} />
      </svg>
    </>
  );
}

export function CanvasBoard({
  gameId,
  svgRef,
  pixelRatio,
  layout,
  cities,
  seatLocation,
  quickLookTile,
  onTileClick,
  onFirstPaint,
  children,
}: {
  gameId?: string;
  svgRef: React.RefObject<SVGSVGElement | null>;
  pixelRatio: number | undefined;
  layout: BoardLayout;
  cities: readonly CityScene[];
  seatLocation?: { tileIndex: number; moving: boolean };
  quickLookTile?: number;
  onTileClick?: (index: number) => void;
  onFirstPaint?: (error?: string) => void;
  children?: React.ReactNode;
}) {
  const { fit, centers } = layout;
  const viewBox = [fit.x, fit.y, fit.w, fit.h].join(" ");
  const artRef = useRef<SVGGElement>(null);
  const cache = useRef<RasterCache | null>(null);
  const lastPaint = useRef<BoardImage | null>(null);
  const firstCommit = useRef<number | null>(null);
  const [image, setImage] = useState<BoardImage | null>(null);
  const painted = image === null ? null : image.cities;
  const [failure, setFailure] = useState<string>();
  const previousPaintCities = useRef(cities);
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
  }, [paintCities]);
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
    if (!layout.projection || pixelRatio === undefined) return;
    // 取景、命中和贴图分辨率共用中栏这次测量。异步绘制时窗口可能已经换了密度。
    const scale = Math.ceil(layout.projection.viewport.scale * pixelRatio * TILE_SCALE);
    const last = lastPaint.current;
    let disposed = false;
    let pending: number | null = null;
    const changed =
      sameMap && last !== null
        ? last.cities.flatMap(({ state }, index) => {
            const next = paintCities[index].state;
            // 交接时立即同步屋面、等级和防御条，无人接城才撤下等级与空槽。
            return state.ownerColorIndex !== next.ownerColorIndex ||
              (state.level === null) !== (next.level === null)
              ? [index]
              : [];
          })
        : [];

    async function draw() {
      function present(image: BoardImage) {
        if (lastPaint.current === null) firstCommit.current = performance.now();
        lastPaint.current = image;
        setImage(image);
        setFailure(undefined);
      }
      // 同图重排先同步投影最近一份完整图稿。新城况或更高清的贴图仍整批提交。
      if (sameMap && last) {
        if (changed.length) {
          // 仅缓存底图，城匾和读屏由此刻已揭晓的座位资料直接绘制。
          const cities = [...last.cities];
          const sprites = [...last.sprites];
          let complete = last.scale >= scale && !sprites.includes(null);
          for (const index of changed) {
            const city = paintCities[index];
            cities[index] = city;
            const ready = cache.current!.vacant.get(art.keys[index]);
            if (ready === undefined || ready.scale < scale) complete = false;
            sprites[index] = ready === undefined ? null : ready.bitmap;
          }
          const current = cities.every((city, index) => samePaintInput(city, paintCities[index]));
          present({ ...last, cities: current ? paintCities : cities, sprites });
          if (current && complete) return;
        }
        if (last.cities === paintCities && last.scale >= scale && !last.sprites.includes(null))
          return;
      }
      const start = performance.now();
      if (cache.current === null)
        cache.current = {
          sprites: new Map(),
          vacant: vacantSprites(),
          terrain: timeFrameWait(gameId, "terrainWait", decodeTerrain()),
          fonts: timeFrameWait(gameId, "fontWait", loadBoardFonts(paintCities)),
        };
      const prepared = cache.current;
      const spritesByArt = new Map<string, CitySprite>();
      art.entries.forEach(([key, city], index) => {
        const previous = prepared.sprites.get(key);
        if (previous && previous.scale >= scale) {
          spritesByArt.set(key, previous);
          return;
        }
        const ready = prepared.vacant.get(key);
        if (ready && ready.scale >= scale) {
          spritesByArt.set(key, { scale: ready.scale, bitmap: Promise.resolve(ready.bitmap) });
          return;
        }
        const source = artRef.current!.children[index] as SVGGElement;
        if (source.getAttribute("data-city-art") !== String(city.tile.index))
          throw new Error("城池贴图与盘面状态顺序不一致");
        const appearance = { tier: city.tier, ownerColorIndex: city.state.ownerColorIndex };
        const building = buildingBitmap(buildingAppearanceKey(appearance), source, gameId);
        const bitmap = rasterizeCity(source, building, appearance, scale, gameId);
        spritesByArt.set(key, { scale, bitmap });
      });
      // 只留本批在用的贴图，换主和高亮不会积累旧版本。
      prepared.sprites = spritesByArt;
      const images = art.keys.map((key) => spritesByArt.get(key)!.bitmap);
      recordFrameWork(gameId, "boardPrepare", start);
      const [, sprites] = await Promise.all([
        prepared.terrain,
        Promise.all(images),
        prepared.fonts,
      ]);
      // 仅把最新一批完整画面提交到屏幕。
      if (disposed) return;
      // 每档仅保留一份已完成的普通无主贴图，不为清算额外解码或延迟首画。
      paintCities.forEach(({ state }, index) => {
        if (
          state.ownerColorIndex === null &&
          !state.isActive &&
          !state.isCityPicked &&
          cityHighlight(state) === null
        ) {
          const key = art.keys[index];
          const current = prepared.vacant.get(key);
          if (!current || current.scale < scale)
            prepared.vacant.set(key, { scale, bitmap: sprites[index] });
        }
      });
      present({ sprites, scale, cities: paintCities });
    }

    function redraw() {
      pending = null;
      void draw().catch((error: unknown) => {
        if (disposed) return;
        cache.current = null;
        setFailure(error instanceof Error ? error.message : String(error));
      });
    }

    // 同图放大超过当前分辨率时立刻准备高清贴图。
    if (changed.length || (sameMap && last !== null && last.scale < scale)) redraw();
    else pending = requestAnimationFrame(redraw);
    return () => {
      disposed = true;
      if (pending !== null) cancelAnimationFrame(pending);
    };
  }, [gameId, layout, pixelRatio, paintCities, sameMap, art]);

  const ready = failure === undefined && sameMap;
  const paintedCities = ready ? cities : [];
  const reportedFirstPaint = useRef(false);
  useLayoutEffect(() => {
    if (reportedFirstPaint.current) return;
    if (ready) {
      reportedFirstPaint.current = true;
      recordFrameWork(gameId, "boardCommitWait", firstCommit.current!);
      onFirstPaint?.();
    } else if (failure !== undefined) {
      onFirstPaint?.(failure);
    }
  }, [gameId, ready, failure, onFirstPaint]);
  return (
    <div className="bv-deck" aria-busy={!ready}>
      {ready && (
        <BoardBackdrop
          viewBox={viewBox}
          centers={centers}
          cities={image!.cities}
          sprites={image!.sprites}
        />
      )}
      <svg
        id="board"
        ref={svgRef}
        viewBox={viewBox}
        preserveAspectRatio={BOARD_ASPECT_RATIO}
        className="bv-city-input"
      >
        <g ref={artRef} display="none" aria-hidden="true">
          {art.vectors}
        </g>
        <g aria-hidden="true" pointerEvents="none">
          {paintedCities.map((city, index) => {
            const { tile } = city;
            const locating = tile.index === seatLocation?.tileIndex;
            const marked = city.state.isSeatLocation && !(locating && seatLocation.moving);
            const reading = tile.index === quickLookTile;
            const loading = image!.sprites[index] === null;
            return marked || reading || loading ? (
              <g key={tile.index} transform={cityTransform(centers[tile.index])}>
                {loading && <PendingCity {...city} />}
                {(marked || reading) && <SeatLocationOutline locating={marked && locating} />}
                {reading && (
                  <ellipse
                    cy={10}
                    rx={63}
                    ry={19}
                    fill={rgba(Theme.cityArt.focusLight, 0.4)}
                    stroke={rgba(Theme.cityArt.focusEdge)}
                    strokeWidth={5}
                  />
                )}
              </g>
            ) : null;
          })}
        </g>
        <BoardCityTargets layout={layout} cities={cities} ready={ready} onTileClick={onTileClick} />
      </svg>
      {ready && <BoardFireTips cities={cities} layout={layout} />}
      {ready && children}
      {failure !== undefined ? (
        <p className="bv-raster-error" role="alert">
          棋盘绘制失败。{failure}
        </p>
      ) : null}
    </div>
  );
}
