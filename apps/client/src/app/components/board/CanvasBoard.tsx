import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { Theme, rgba } from "@dafung/core/engine/theme";
import { BOARD_ASPECT_RATIO, fitBoardViewport, type BoardLayout } from "./board-viewport";
import { TILE_SCALE, cityTransform, type CityScene } from "./city-scene";
import {
  canvasContext,
  decodeTerrain,
  paintBoard,
  rasterizeBuilding,
  rasterizeCity,
} from "./board-raster";
import { Tile } from "./Tile";
import { buildingAppearanceKey } from "./tile-building";
import { BoardCityTargets } from "./BoardCityTargets";

interface CitySprite {
  city: CityScene;
  scale: number;
  bitmap: Promise<HTMLCanvasElement>;
}

function sameArt(a: CityScene, b: CityScene) {
  if (a.tile !== b.tile || a.tier !== b.tier) return false;
  if (a.state === b.state) return true;
  // 都城旗、席位所在城与燃烧读数单独显示，压暗和灰化在合成时应用。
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
  sprites: Map<number, CitySprite>;
  terrain: Promise<HTMLImageElement>;
}

interface BoardImage {
  cities: readonly CityScene[];
  scale: number;
  terrain: HTMLImageElement;
  sprites: HTMLCanvasElement[];
}

interface PaintedBoard {
  layout: BoardLayout;
  width: number;
  height: number;
  topInset: number;
  dpr: number;
  image: BoardImage;
}

export function CanvasBoard({
  svgRef,
  layout,
  cities,
  onTileClick,
  onFirstPaint,
}: {
  svgRef: React.RefObject<SVGSVGElement | null>;
  layout: BoardLayout;
  cities: readonly CityScene[];
  onTileClick?: (index: number) => void;
  onFirstPaint?: (error?: string) => void;
}) {
  const { fit, centers } = layout;
  const deckRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const artRef = useRef<SVGGElement>(null);
  const cache = useRef<RasterCache | null>(null);
  const buildings = useRef(new Map<string, Promise<HTMLCanvasElement>>());
  const lastPaint = useRef<PaintedBoard | null>(null);
  const [painted, setPainted] = useState<readonly CityScene[] | null>(null);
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
  const sameMap =
    painted === paintCities ||
    (painted !== null &&
      painted.length === paintCities.length &&
      painted.every((city, index) => city.tile === paintCities[index].tile));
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

    async function draw(ticket: number) {
      const { clientWidth: cssWidth, clientHeight: cssHeight } = deck;
      const cityHeight = svg.clientHeight;
      if (cssWidth <= 0 || cssHeight <= 0 || cityHeight <= 0) return;
      // SVG 与 HTML 坐标宿主从亮牌区下方起算。画布从整幅地形的上沿起算。
      const topInset = cssHeight - cityHeight;
      const dpr = window.devicePixelRatio;
      if (canvasContext(canvas).isContextLost?.()) return;
      const viewport = fitBoardViewport(fit, cssWidth, cssHeight, topInset);
      const width = Math.round(cssWidth * dpr);
      const height = Math.round(cssHeight * dpr);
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
        lastPaint.current = { layout, width: cssWidth, height: cssHeight, topInset, dpr, image };
        setPainted(image.cities);
        setFailure(undefined);
      }
      // 同图重排先同步投影最近一份完整图稿。新城况或更高清的贴图仍整批提交。
      const last = lastPaint.current;
      if (sameMap && last) {
        if (
          last.layout !== layout ||
          last.width !== cssWidth ||
          last.height !== cssHeight ||
          last.topInset !== topInset ||
          last.dpr !== dpr
        )
          present(last.image);
        if (last.image.cities === paintCities && last.image.scale >= scale) return;
      }
      if (cache.current === null) cache.current = { sprites: new Map(), terrain: decodeTerrain() };
      const prepared = cache.current;
      const art = artRef.current!;
      const images = paintCities.map((city, index) => {
        const previous = prepared.sprites.get(city.tile.index);
        if (previous && previous.scale >= scale && sameArt(previous.city, city))
          return previous.bitmap;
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
        const bitmap = rasterizeCity(source, building, ownerColorIndex, scale);
        prepared.sprites.set(city.tile.index, { city, scale, bitmap });
        return bitmap;
      });
      const [terrain, sprites] = await Promise.all([prepared.terrain, Promise.all(images)]);
      // 仅把最新一批完整画面提交到屏幕。
      if (disposed || ticket !== revision || canvasContext(canvas).isContextLost?.()) return;
      // 解码期间布局可能已变，ResizeObserver 还没来得及通知。旧投影不能盖到新触区。
      if (
        deck.clientWidth !== cssWidth ||
        deck.clientHeight !== cssHeight ||
        svg.clientHeight !== cityHeight ||
        window.devicePixelRatio !== dpr
      ) {
        refresh();
        return;
      }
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
      buildings.current.clear();
      refresh();
    }

    if (sameMap && lastPaint.current?.layout !== layout) redraw();
    else refresh();
    const resize = new ResizeObserver(refresh);
    // 只跟随沙盘实测尺寸，窗口 resize 可能早于城心重排。DPR 改变时 CSS 宽高可能不变。
    resize.observe(deck, { box: "device-pixel-content-box" });
    resize.observe(svg);
    canvas.addEventListener("contextlost", loseContext);
    canvas.addEventListener("contextrestored", restore);
    return () => {
      disposed = true;
      if (pending !== null) cancelAnimationFrame(pending);
      resize.disconnect();
      canvas.removeEventListener("contextlost", loseContext);
      canvas.removeEventListener("contextrestored", restore);
    };
  }, [layout, centers, paintCities, fit, svgRef, sameMap]);

  const ready = failure === undefined && sameMap;
  const paintedCities = ready ? painted : [];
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
        <g ref={artRef} display="none" aria-hidden="true">
          {vectorCities}
        </g>
        <g aria-hidden="true" pointerEvents="none">
          {paintedCities.map(({ tile, state }) =>
            state.isSeatLocation ? (
              <g key={tile.index} transform={cityTransform(centers[tile.index])}>
                <SeatLocationOutline />
              </g>
            ) : null,
          )}
        </g>
        <BoardCityTargets
          centers={centers}
          cities={cities}
          paintedCities={paintedCities}
          onTileClick={onTileClick}
        />
      </svg>
      {failure !== undefined ? (
        <p className="bv-raster-error" role="alert">
          棋盘绘制失败。{failure}
        </p>
      ) : null}
    </div>
  );
}
