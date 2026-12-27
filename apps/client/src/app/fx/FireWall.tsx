import { Fragment, type CSSProperties } from "react";
import type { BoardPos } from "@dafung/core/engine/board";
import { rgba, Theme } from "@dafung/core/engine/theme";
import { visiblePlaqueBottom } from "@app/components/board/city-plaque-geometry";
import { TILE_SCALE, type CityScene } from "@app/components/board/city-scene";
import { usePrefersReducedMotion } from "@app/hooks/use-media-query";
import type { BoardLayout } from "@app/components/board/board-viewport";
import type { StrikeFrame } from "./city-strike";
import { pathEffectBox } from "./effect-viewport";
import { FxViewport } from "./FxViewport";
import { FireFront, RoofFlames } from "./FireSweep";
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
  hits,
  spreadMs,
}: {
  cities: readonly CityScene[];
  layout: BoardLayout;
  tiles: readonly number[];
  pending: boolean;
  hits: readonly StrikeFrame[];
  spreadMs: number;
}) {
  const { centers, projection } = layout;
  const reduced = usePrefersReducedMotion();
  if (!projection) return null;
  const roadInset = (tile: number) =>
    visiblePlaqueBottom(projection.plaque.scale, cities[tile].state) * TILE_SCALE + ROAD_WIDTH;
  const step = spreadMs / (tiles.length - 1);
  // 同批各城同时扣值。火头按驿道顺序经过，退盾、扣防、交割时保持同一簇火。
  const sweep = hits.length > 0 && !reduced;
  const travel = CITY_STRIKE.fireSweepMs * 0.45;
  const leg = travel / (tiles.length - 1);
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
    const impact = hit && !hit.aligned && hit.stage !== "paid";
    const affected = state.firePreview === "affected" || state.firePreview === "own";
    const rim = impact ? Theme.danger : pending || i === 0 ? Theme.goldBright : fireLight;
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
              strokeDasharray={pending ? "18 20" : undefined}
              className={spreadMs > 0 ? "fx-fire-rim" : undefined}
              style={{ animationDelay: `${spreadMs + step * i}ms` }}
            >
              <path d={ARCS} stroke={rgba(Theme.bgDeep)} strokeWidth={EDGE} />
              <path d={ARCS} stroke={rgba(rim)} strokeWidth={EDGE / 2} />
            </g>
          </FxViewport>
        )}
        {sweep && road && road[0].inset + road[1].inset < 1 && (
          <FireFront from={road[0]} to={road[1]} delay={(i - 1) * leg} duration={leg} />
        )}
        {sweep && hit?.loss && (hit.loss.shieldLoss > 0 || hit.loss.defenseLoss > 0) && (
          <RoofFlames at={position} delay={leg * i} duration={CITY_STRIKE.fireSweepMs - travel} />
        )}
      </Fragment>
    );
  });
}

/** 只随真实城损入场一次。余烬表示命中，持续燃烧仍由城匾旁的权威标记表达。 */
export function FireEmbers({ x, y }: BoardPos) {
  const reduced = usePrefersReducedMotion();
  if (reduced) return null;
  return (
    <FxViewport
      box={pathEffectBox(
        [
          { x: x - 113, y: y - 20 - RISE },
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
          <path d="M-97 6l-16 -26 M97 6l16 -26" stroke={rgba(burning.flame)} />
          <path d="M-68 -7l-6 -13 M68 -7l6 -13" stroke={rgba(Theme.goldBright)} />
        </g>
      </g>
    </FxViewport>
  );
}
