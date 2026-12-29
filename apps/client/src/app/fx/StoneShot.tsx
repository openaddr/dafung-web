import type { CSSProperties } from "react";
import type { BoardPos } from "@dafung/core/engine/board";
import { FxViewport } from "./FxViewport";
import { CITY_STRIKE } from "./timings";

interface Aim {
  gate: BoardPos;
  dx: number;
  dy: number;
}

const INK = "var(--color-bg-deep)";
const LIGHT = "var(--color-paper)";
const SLATE = "color-mix(in srgb, var(--color-defense-shield) 32%, var(--color-panel))";
const FACE = "color-mix(in srgb, var(--color-defense-shield) 24%, var(--color-paper-dim))";

// 只移动一枚小视口。锚点在石心，左边多留出笔锋的空间，随轨迹切线一起转向。
const STONE = { x: 199, y: 99 };
const FLIGHT_BOX = { x: 0, y: 0, width: STONE.x + STONE.y, height: STONE.y * 2 };

export function StoneFlight({
  gate,
  dx,
  dy,
  distance,
  nearby,
}: Aim & { distance: number; nearby: boolean }) {
  // 缩在邻城以内。沙盘纵向格距更窄，向下投时再收一段，避免擦过上一排城匾。
  const run = Math.min(distance * 0.82, nearby ? 268 : 339 - Math.abs(dy) * 75);
  const start = { x: gate.x - dx * run, y: gate.y - dy * run - 23 };
  // 从下方仰攻时，石块进入视野前已抬升到城匾之上。纵投向侧面偏出，避免原路折返。
  const up = Math.max(0, -dy);
  start.y -= up * run * 0.83;
  const lift = (nearby ? 79 : 105) + up * 12;
  const cx = (start.x + gate.x) / 2 + dy * Math.abs(dy) * 153;
  const cy = (start.y + gate.y) / 2 - 2 * lift;
  const style = {
    offsetPath: `path("M${start.x} ${start.y} Q${cx} ${cy} ${gate.x} ${gate.y}")`,
    // 路径以变换原点为锚。石心偏离画框中心，飞行和转向都要绕石心。
    transformOrigin: `${STONE.x}px ${STONE.y}px`,
    "--flight": `${CITY_STRIKE.line(nearby, "投石")}ms`,
    "--roll": dx < 0 ? "-144deg" : "144deg",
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

// 两枚侧飞、两枚上扬、一枚回弹。命中方向偏移落点，碎石抛起再落回城匾上方。
const CHIPS = [
  { side: -105, forward: 59, rise: 47, size: 1.05 },
  { side: 93, forward: 68, rise: 58, size: 1 },
  { side: -51, forward: 36, rise: 102, size: 0.76 },
  { side: 28, forward: 52, rise: 88, size: 0.84 },
  { side: 12, forward: -103, rise: 32, size: 0.64 },
];

export function StoneImpact({ gate, dx, dy }: Aim) {
  const style = { "--burst": `${CITY_STRIKE.breachMs}ms` } as CSSProperties;
  return (
    <FxViewport
      className="fx-stone-hit"
      box={{ x: gate.x - 228, y: gate.y - 177, width: 456, height: 236 }}
      style={style}
    >
      <g transform={`translate(${gate.x} ${gate.y}) scale(1.12)`}>
        <g
          className="fx-stone-dust"
          fill="var(--color-paper-dim)"
          stroke="var(--color-match-wood-surface)"
          strokeWidth="4"
        >
          <path d="M-152 20Q-142 2 -115 1Q-121 -32 -87 -26Q-55 -53 -38 -7L37 4Q49 -54 81 -29Q104 -40 116 -6Q144 -6 153 19L100 27L30 15L-57 24L-84 14Z" />
          <path d="M-140 14Q-108 1 -69 7L-98 17ZM59 13L112 5L143 16Z" fill={LIGHT} stroke="none" />
        </g>
        <g className="fx-stone-crack">
          <path
            d="M-157 10L-51 -21L-113 -69L-27 -31L-41 -94L5 -48L67 -125L35 -35L133 -58L61 -11L145 17L23 12L-18 39L-38 11Z"
            fill={INK}
          />
          <path
            d="M-140 6L-36 -19L-91 -54L-18 -22L-33 -72L5 -32L54 -100L23 -21L110 -48L46 -10L116 9L16 7L-15 31L-29 4Z"
            fill="var(--color-card-gold)"
          />
          <path
            d="M-107 1L-32 -12L-51 -34L-9 -19L-2 -40L5 -18L63 -32L28 -8L75 3L7 2L-13 22L-23 0Z"
            fill={LIGHT}
          />
        </g>
        {CHIPS.map(({ side, forward, rise, size }) => {
          const x = side + dx * forward;
          const y = -rise + dy * 22;
          const flight = {
            "--crest": `${x * 0.62}px ${y}px`,
            "--land": `${x}px ${y * 0.4 + 18}px`,
            "--spin": x < 0 ? "-146deg" : "146deg",
          } as CSSProperties;
          return (
            <g className="fx-stone-chip" style={flight} key={side}>
              <g transform={`scale(${size})`}>
                <path
                  d="M-20 0L-8 -14L17 -10L14 15L-6 13Z"
                  fill={SLATE}
                  stroke={INK}
                  strokeLinejoin="round"
                  strokeWidth="7"
                />
                <path d="M-14 0L-7 -11L14 -8L2 -2L-1 8Z" fill={LIGHT} />
              </g>
            </g>
          );
        })}
      </g>
    </FxViewport>
  );
}
