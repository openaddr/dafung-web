import type { CSSProperties } from "react";
import type { SiegeApproach } from "./siege-approach";
import { FxViewport } from "./FxViewport";

const INK = "var(--color-bg-deep)";
const LIGHT = "var(--color-paper)";
const SLATE = "color-mix(in srgb, var(--color-defense-shield) 32%, var(--color-panel))";
const FACE = "color-mix(in srgb, var(--color-defense-shield) 24%, var(--color-paper-dim))";

// 只移动一枚小视口。锚点在石心，左边多留出笔锋的空间，随轨迹切线一起转向。
const STONE = { x: 199, y: 99 };
const FLIGHT_BOX = { x: 0, y: 0, width: STONE.x + STONE.y, height: STONE.y * 2 };

export function StoneFlight({
  path,
  duration,
}: {
  path: Extract<SiegeApproach, { weapon: "投石" }>;
  duration: number;
}) {
  const { point: gate, start, control, roll } = path;
  const style = {
    offsetPath: `path("M${start.x} ${start.y} Q${control.x} ${control.y} ${gate.x} ${gate.y}")`,
    // 路径以变换原点为锚。石心偏离画框中心，飞行和转向都要绕石心。
    transformOrigin: `${STONE.x}px ${STONE.y}px`,
    "--flight": `${duration}ms`,
    "--roll": `${roll}deg`,
  } as CSSProperties;
  return (
    <FxViewport box={FLIGHT_BOX} className="fx-city-stone-shot" style={style}>
      <g transform={`translate(${STONE.x} ${STONE.y}) scale(1.25)`}>
        <g className="fx-stone-wake">
          <path
            d="M-154 -3Q-117 -24 -23 -37L-32 23L-123 27L-78 12L-130 15L-80 1Z"
            fill={INK}
            opacity=".94"
          />
          <path d="M-146 -8L-25 -33L-39 -10L-89 -1L-76 -10ZM-132 29L-23 3L-34 21Z" fill={LIGHT} />
          <path
            d="M-155 32L-91 11L-106 23ZM-119 -30L-53 -39L-68 -30Z"
            fill="var(--color-card-gold)"
          />
        </g>
        <g className="fx-tumbling-stone" strokeLinejoin="round">
          <path
            d="M-60 -12L-22 -48L23 -46L52 -16L54 22L14 49L-39 33Z"
            fill={SLATE}
            stroke={INK}
            strokeWidth="10"
          />
          <path d="M-55 -12L-22 -44L21 -42L42 -22L6 -26L-20 -4Z" fill={LIGHT} />
          <path d="M-24 -42L17 -40L2 -34L-36 -28Z" fill="var(--color-card-gold)" />
          <path d="M-50 -6L-20 -1L-8 25L-35 28ZM-14 -5L9 -24L45 -15L20 11L0 18Z" fill={FACE} />
          <path d="M-34 27L3 28L16 17L27 21L49 -8L49 19L13 44Z" fill={INK} />
          <path d="M-18 -35L6 -37L-11 -26L-30 -23ZM29 -12L11 5L1 3Z" fill={SLATE} />
        </g>
      </g>
    </FxViewport>
  );
}

export function StoneChip() {
  return (
    <>
      <path
        d="M-20 0L-8 -14L17 -10L14 15L-6 13Z"
        fill={SLATE}
        stroke={INK}
        strokeLinejoin="round"
        strokeWidth="7"
      />
      <path d="M-14 0L-7 -11L14 -8L2 -2L-1 8Z" fill={LIGHT} />
    </>
  );
}
