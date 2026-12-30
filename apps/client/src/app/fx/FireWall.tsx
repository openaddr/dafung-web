import { Fragment, type CSSProperties } from "react";
import type { BoardPos } from "@dafung/core/engine/board";
import { rgba, Theme } from "@dafung/core/engine/theme";
import { visiblePlaqueBottom } from "@app/components/board/city-plaque-geometry";
import { FireGlyph } from "@app/components/board/CityBurningBadge";
import { TILE_SCALE, type CityScene } from "@app/components/board/city-scene";
import { usePrefersReducedMotion } from "@app/hooks/use-media-query";
import type { BoardLayout } from "@app/components/board/board-viewport";
import type { CityStrike, StrikeFrame } from "./city-strike";
import { pathEffectBox } from "./effect-viewport";
import { FxViewport } from "./FxViewport";
import { CITY_STRIKE } from "./timings";

const EDGE = 18;
const ROAD_WIDTH = 24;
const HALF = 142;
const TOP = -54;
const BOTTOM = 30;
const RISE = 64;
const { fireLight, fireEdge, burning } = Theme.cityArt;
// 二次曲线的最外点在中段，恰好落在 ±HALF。下方开口让出城匾。
const ARCS = [-1, 1]
  .map((side) => {
    const edge = side * (HALF - 23);
    return `M${edge} ${TOP} Q${side * (HALF + 23)} ${(TOP + BOTTOM) / 2} ${edge} ${BOTTOM}`;
  })
  .join(" ");
// 逐城揭晓时把当前城的两道弧线收成朝内的折角，仍留在原轮廓内。
const CORNERS = [-1, 1]
  .map(
    (side) =>
      `M${side * HALF} ${TOP} L${side * (HALF - 30)} ${(TOP + BOTTOM) / 2} L${side * HALF} ${BOTTOM}`,
  )
  .join(" ");

/** 只画相邻两座城之间露出的驿道。纵向路段从上方城匾和确数下方开始。 */
function roadEnd(a: BoardPos, b: BoardPos, readout: number) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const distance = Math.hypot(dx, dy);
  const inset = dy > 0 ? Math.min(readout / dy, HALF / Math.abs(dx)) : HALF / distance;
  return { x: a.x + dx * inset, y: a.y + dy * inset, inset };
}

/** 原牌指向火源后，用同一落线拍的后半段沿路展开。续窗、重连和草选静显整条范围。 */
export function FireWall({
  cities,
  layout,
  tiles,
  pending,
  focus,
  hits,
  spreadMs,
}: {
  cities: readonly CityScene[];
  layout: BoardLayout;
  tiles: readonly number[];
  pending: boolean;
  focus: CityStrike | null;
  hits: readonly StrikeFrame[];
  spreadMs: number;
}) {
  const { centers, projection } = layout;
  if (!projection) return null;
  const roadInset = (tile: number) =>
    visiblePlaqueBottom(projection.plaque.scale, cities[tile].state) * TILE_SCALE + ROAD_WIDTH;
  const step = spreadMs / (tiles.length - 1);
  return tiles.map((tile, i) => {
    const { state } = cities[tile];
    const position = centers[tile];
    const { x, y } = position;
    const prior = i === 0 ? null : centers[tiles[i - 1]];
    const road = prior && [
      roadEnd(prior, position, roadInset(tiles[i - 1])),
      roadEnd(position, prior, roadInset(tile)),
    ];
    const hit = hits.find(({ strike }) => strike.tileIndex === tile);
    const impact =
      hit &&
      !hit.aligned &&
      hit.stage !== "paid" &&
      (hit.stage !== "shield" || hit.loss!.shieldLoss > 0);
    const focused = impact && hit.strike === focus;
    const outline = focused ? CORNERS : ARCS;
    const affected = state.firePreview === "affected" || state.firePreview === "own";
    const rim = focused
      ? Theme.goldBright
      : impact
        ? Theme.danger
        : pending || i === 0
          ? Theme.goldBright
          : fireLight;
    return (
      <Fragment key={tile}>
        {road && road[0].inset + road[1].inset < 1 && (
          <FxViewport box={pathEffectBox(road, ROAD_WIDTH / 2)}>
            <g
              className={spreadMs > 0 ? "fx-fire-road" : undefined}
              style={{
                animationDelay: `${spreadMs + step * (i - 1)}ms`,
                animationDuration: `${step}ms`,
              }}
            >
              {[ROAD_WIDTH, ROAD_WIDTH * 0.6].map((width) => (
                <line
                  key={width}
                  x1={road[0].x}
                  y1={road[0].y}
                  x2={road[1].x}
                  y2={road[1].y}
                  strokeWidth={width}
                  stroke={rgba(width === ROAD_WIDTH ? fireEdge : fireLight)}
                  pathLength={1}
                  strokeLinecap="round"
                />
              ))}
            </g>
          </FxViewport>
        )}
        {affected && (
          <FxViewport
            box={pathEffectBox(
              [
                { x: x - HALF, y: y + TOP },
                { x: x + HALF, y: y + BOTTOM },
              ],
              EDGE / 2,
            )}
          >
            <g
              transform={`translate(${x} ${y})`}
              fill="none"
              strokeLinecap="round"
              strokeLinejoin="round"
              opacity={hit?.aligned ? 0.55 : 1}
              strokeDasharray={pending ? "18 20" : undefined}
              className={spreadMs > 0 ? "fx-fire-rim" : undefined}
              style={{ animationDelay: `${spreadMs + step * i}ms` }}
            >
              <path d={outline} stroke={rgba(Theme.bgDeep)} strokeWidth={EDGE} />
              <path d={outline} stroke={rgba(rim)} strokeWidth={EDGE / 2} />
            </g>
          </FxViewport>
        )}
      </Fragment>
    );
  });
}

/** 火攻只在受击城门升起一簇明火，区别于沿路蔓延的连营和从原火纹卷入的旧火。 */
export function FireEmbers({ x, y }: BoardPos) {
  const reduced = usePrefersReducedMotion();
  if (reduced) return null;
  return (
    <FxViewport
      box={pathEffectBox(
        [
          { x: x - 113, y: y - 108 - RISE },
          { x: x + 113, y: y + 6 },
        ],
        EDGE / 2,
      )}
    >
      <g transform={`translate(${x} ${y})`}>
        <g
          className="fx-fire-embers"
          style={
            {
              "--ember-rise": `-${RISE}px`,
              animationDuration: `${CITY_STRIKE.embersMs}ms`,
            } as CSSProperties
          }
          strokeLinecap="round"
          strokeWidth={EDGE}
        >
          <g transform="translate(-44 -108) scale(4)">
            <FireGlyph hot />
          </g>
          <path d="M-97 6l-16 -26 M97 6l16 -26" stroke={rgba(burning.flame)} />
          <path d="M-68 -7l-6 -13 M68 -7l6 -13" stroke={rgba(Theme.goldBright)} />
        </g>
      </g>
    </FxViewport>
  );
}
