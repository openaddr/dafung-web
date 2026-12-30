import { useId, useLayoutEffect, useState, type CSSProperties } from "react";
import { rgba, Theme } from "@dafung/core/engine/theme";
import type { BoardLayout } from "@app/components/board/board-viewport";
import type { CityScene } from "@app/components/board/city-scene";
import { usePrefersReducedMotion } from "@app/hooks/use-media-query";
import { FxViewport } from "./FxViewport";
import { pathEffectBox } from "./effect-viewport";
import {
  CROSS_RADIUS,
  RING_TOP,
  projectRangeRejection,
  type CityRangeRejection as RangeRejection,
} from "./city-range-rejection";

const { burning, fireEdge, fireHalo, friendlyFireDark } = Theme.cityArt;
const cinnabar = rgba(friendlyFireDark);
const paper = rgba(burning.ink);
const gold = rgba(Theme.cardGold);
const roadPaint = [
  [27, rgba(fireEdge)],
  [19, gold],
  [7, paper],
] as const;

/** 每次越界点按单独挂载，原先的草选和真实受击各自保留。 */
export function CityRangeRejection({
  event,
  layout,
  cities,
}: {
  event: RangeRejection;
  layout: BoardLayout;
  cities: readonly CityScene[];
}) {
  const glow = useId();
  const reduced = usePrefersReducedMotion();
  const [still, setStill] = useState(reduced);
  // 途中切为静态后，这一笔不再重放。清理时点与右栏共用同一次点按。
  useLayoutEffect(() => {
    if (reduced) setStill(true);
  }, [reduced]);
  const { roads, target, cross, hint, excess } = projectRangeRejection(layout, event, cities);
  return (
    <div className="fx-city-range" data-still={still || undefined} aria-hidden="true">
      {roads.map(({ from, to }, i) => (
        <FxViewport
          key={i}
          box={pathEffectBox([from, to], roadPaint[0][0] / 2)}
          style={{ "--road": i, "--roads": roads.length } as CSSProperties}
        >
          <g
            className="fx-range-road"
            data-limit={i === event.range || undefined}
            clipPath="url(#fx-line-clip)"
            strokeLinecap="round"
          >
            {roadPaint.map(([width, stroke]) => (
              <line
                key={width}
                x1={from.x}
                y1={from.y}
                x2={to.x}
                y2={to.y}
                stroke={stroke}
                strokeWidth={width}
                pathLength={1}
              />
            ))}
          </g>
        </FxViewport>
      ))}
      {/* 淡纸勾边和断笔沿屋脊，下面开口给城匾和防盾读数。只晃外圈。 */}
      <FxViewport box={{ x: target.x - 187, y: target.y - RING_TOP, width: 374, height: RING_TOP }}>
        <g clipPath="url(#fx-line-clip)">
          <g transform={`translate(${target.x} ${target.y})`}>
            <g className="fx-range-ring" fill="none" stroke={cinnabar} strokeLinecap="round">
              <path
                d="M-111 -24C-250 -87 -97 -167 65 -143C157 -128 202 -73 119 -24C176 -79 139 -108 58 -125C-63 -152 -235 -91 -111 -24Z"
                fill={cinnabar}
                stroke={paper}
                strokeWidth={4}
                strokeLinejoin="round"
              />
              <path
                d="M-141 -38C-239 -119 -63 -183 82 -145M114 -130Q206 -92 139 -39M-164 -76l-7 15"
                strokeWidth={3}
              />
              <path d="M-151 -75Q-104 -155 43 -137" stroke="var(--color-danger)" strokeWidth={6} />
            </g>
          </g>
        </g>
      </FxViewport>
      <FxViewport box={pathEffectBox([cross], CROSS_RADIUS * 2)}>
        <g transform={`translate(${cross.x} ${cross.y})`}>
          <defs>
            <radialGradient id={glow}>
              <stop stopColor={rgba(fireHalo, 0.87)} />
              <stop offset="1" stopColor={rgba(fireHalo, 0)} />
            </radialGradient>
          </defs>
          <circle r={CROSS_RADIUS * 2} fill={`url(#${glow})`} />
          <g fill={cinnabar} strokeLinejoin="round">
            <path
              d="M-45 -31L-39 -44L-27 -40L0 -14L36 -52L49 -46L47 -33L14 2L40 34L42 44L33 43L0 15L-40 50L-37 40L-45 46L-38 30L-14 1Z"
              stroke={paper}
              strokeWidth={11}
            />
            <path d="M-43 44L-34 25L38 -51L48 -41L-14 20L-38 46Z" />
            <path
              d="M-39 -52l14 5M47 4l10 8M-54 24l9 -9"
              fill="none"
              stroke={cinnabar}
              strokeWidth={3}
            />
          </g>
        </g>
      </FxViewport>
      <FxViewport box={hint}>
        <g
          transform={`translate(${hint.x} ${hint.y}) scale(${hint.width / 374} ${hint.height / 110})`}
        >
          <path
            d="M22 16L254 5L363 10L341 17L356 24L347 45L353 60L338 65L350 77L339 87L360 95L32 106L48 96L10 93L26 86L15 77L27 54L19 39L38 33L15 30Z"
            fill={cinnabar}
          />
          <path
            d="M1 29L65 24M114 3L259 5M316 9L371 15M7 83L65 90M38 106L194 99M250 104L349 98"
            stroke={cinnabar}
            strokeWidth={4}
          />
          <text
            x={187}
            y={76}
            textAnchor="middle"
            fill={paper}
            fontFamily="var(--font-brush)"
            fontSize={64}
          >
            超出
            <tspan fill={gold} fontFamily="var(--font-wenkai)" fontSize={72}>
              {" "}
              {excess}{" "}
            </tspan>
            格
          </text>
        </g>
      </FxViewport>
    </div>
  );
}
