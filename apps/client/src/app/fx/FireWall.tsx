import { Fragment, type CSSProperties } from "react";
import type { BoardPos } from "@dafung/core/engine/board";
import { rgba, Theme } from "@dafung/core/engine/theme";
import { CITY_PLAQUE } from "@app/components/board/city-plaque-geometry";
import { TILE_SCALE, type CityScene } from "@app/components/board/city-scene";
import { usePrefersReducedMotion } from "@app/hooks/use-media-query";
import type { CityCenters } from "@app/components/board/board-viewport";
import type { StrikeFrame } from "./city-strike";
import { pathEffectBox } from "./effect-viewport";
import { FxViewport } from "./FxViewport";
import { CITY_STRIKE } from "./timings";
import "./fire-wall.css";

const EDGE = 18;
const HALF = 142;
const TOP = -54;
const BOTTOM = 30;
const RISE = 64;
const READOUT = (CITY_PLAQUE.readoutY + 13) * TILE_SCALE + EDGE / 2;
const { firePlinth, firePlinthEdge, burning } = Theme.cityArt;
// 二次曲线的最外点在中段，恰好落在 ±HALF。下方开口让出城匾与燃烧倒数。
const ARCS = [-1, 1]
  .map((side) => {
    const edge = side * (HALF - 23);
    return `M${edge} ${TOP} Q${side * (HALF + 23)} ${(TOP + BOTTOM) / 2} ${edge} ${BOTTOM}`;
  })
  .join(" ");

/** 只画相邻两座城之间露出的驿道。纵向路段的下端留出城匾和确数。 */
function roadEnd(a: BoardPos, b: BoardPos) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const distance = Math.hypot(dx, dy);
  const inset = dy > 0 ? Math.min(READOUT / dy, HALF / Math.abs(dx)) : HALF / distance;
  return { x: a.x + dx * inset, y: a.y + dy * inset };
}

/** 原牌指向火源后，用同一落线拍的后半段沿路展开。续窗、重连和草选静显整条范围。 */
export function FireWall({
  cities,
  centers,
  tiles,
  pending,
  hits,
  spreadMs,
}: {
  cities: readonly CityScene[];
  centers: CityCenters;
  tiles: readonly number[];
  pending: boolean;
  hits: readonly StrikeFrame[];
  spreadMs: number;
}) {
  const step = spreadMs / (tiles.length - 1);
  return tiles.map((tile, i) => {
    const { state } = cities[tile];
    const position = centers[tile];
    const { x, y } = position;
    const prior = i === 0 ? null : centers[tiles[i - 1]];
    const road = prior && [roadEnd(prior, position), roadEnd(position, prior)];
    const hit = hits.find(({ strike }) => strike.tileIndex === tile);
    const impact = hit && !hit.aligned && hit.stage !== "paid";
    const rim = impact ? Theme.danger : i === 0 ? Theme.goldBright : firePlinth;
    return (
      <Fragment key={tile}>
        {road && (
          <FxViewport box={pathEffectBox(road, EDGE / 2)}>
            <g
              className={spreadMs > 0 ? "fx-fire-road" : undefined}
              style={{
                animationDelay: `${spreadMs + step * (i - 1)}ms`,
                animationDuration: `${step}ms`,
              }}
            >
              {[EDGE, EDGE / 2].map((width) => (
                <line
                  key={width}
                  x1={road[0].x}
                  y1={road[0].y}
                  x2={road[1].x}
                  y2={road[1].y}
                  strokeWidth={width}
                  stroke={rgba(width === EDGE ? firePlinthEdge : firePlinth)}
                  pathLength={1}
                  strokeLinecap="round"
                />
              ))}
            </g>
          </FxViewport>
        )}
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
            strokeDasharray={pending || state.firePreview === "range" ? "18 20" : undefined}
            className={spreadMs > 0 ? "fx-fire-rim" : undefined}
            style={{ animationDelay: `${spreadMs + step * i}ms` }}
          >
            <path d={ARCS} stroke={rgba(Theme.bgDeep)} strokeWidth={EDGE} />
            <path d={ARCS} stroke={rgba(rim)} strokeWidth={EDGE / 2} />
          </g>
        </FxViewport>
        {impact && (hit.stage === "shield" || hit.stage === "defense") && (
          <FireEmbers {...position} />
        )}
      </Fragment>
    );
  });
}

/** 只随真实城损入场一次。余烬表示命中，持续燃烧仍由城匾旁的权威标记表达。 */
function FireEmbers({ x, y }: BoardPos) {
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
              animationDuration: `${CITY_STRIKE.breachMs}ms`,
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
