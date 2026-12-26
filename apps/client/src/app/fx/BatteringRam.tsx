import type { CSSProperties } from "react";
import type { BoardPos } from "@dafung/core/engine/board";
import { pathEffectBox } from "./effect-viewport";
import { FxViewport } from "./FxViewport";
import { CITY_STRIKE } from "./timings";

const RADIUS = 26;
const KICK = 54;
const INK = "var(--color-bg-deep)";
const BRASS = "var(--color-gold-bright)";
const TIMBER = "var(--color-match-wood-rim)";

function Wheel({ x }: { x: number }) {
  return (
    <g transform={`translate(${x} 48)`}>
      <g className="fx-ram-wheel">
        <circle r={RADIUS} stroke={INK} strokeWidth={8} fill="var(--color-match-wood-surface)" />
        <circle r={RADIUS - 5} stroke={TIMBER} strokeWidth={6} fill="none" />
        <path
          d="M-20 0H20 M0 -20V20 M-14 -14L14 14 M-14 14L14 -14"
          strokeWidth={5}
          stroke={BRASS}
        />
        <circle r={7} fill={BRASS} stroke={INK} strokeWidth={4} />
      </g>
    </g>
  );
}

/** 车头原点就是城门。沿实线推进，反向时翻正车轮。转角由行程和轮径确定。 */
export function BatteringRam({
  gate,
  dx,
  dy,
  distance,
  nearby,
  impact,
}: {
  gate: BoardPos;
  dx: number;
  dy: number;
  distance: number;
  nearby: boolean;
  impact: boolean;
}) {
  const run = Math.min(distance * 0.63, 302);
  const travel = impact ? KICK : run;
  const angle = (Math.atan2(dy, dx) * 180) / Math.PI;
  const side = dx < 0 ? -1 : 1;
  const at = (back: number, across: number) => ({
    x: gate.x - back * dx - across * dy,
    y: gate.y - back * dy + across * dx,
  });
  const box = pathEffectBox(
    [0, travel + 250].flatMap((back) => [at(back, -85), at(back, 85)]),
    6,
  );
  const style = {
    "--ram-distance": `${-travel}px`,
    "--ram-spin": `${-travel / RADIUS}rad`,
    "--ram-beat": `${impact ? CITY_STRIKE.breachMs : CITY_STRIKE.line(nearby)}ms`,
  } as CSSProperties;
  return (
    <FxViewport box={box} style={style}>
      <g transform={`translate(${gate.x} ${gate.y}) rotate(${angle}) scale(1 ${side})`}>
        <g className="fx-city-ram" data-impact={impact || undefined} strokeLinejoin="round">
          {!impact && <path d="M-250 -18h77l-12 10z M-238 11h57v7z M-216 58h30v7z" fill={BRASS} />}
          <path
            d="M-195 37L-144 -58H-94L-52 37Z"
            fill="var(--color-match-wood-surface)"
            stroke={INK}
            strokeWidth={8}
          />
          <path d="M-143 -49L-178 32 M-98 -49L-68 32" stroke={TIMBER} strokeWidth={10} />
          <path
            d="M-173 -67Q-116 -57 -65 -67L-77 -43H-161Z"
            stroke={INK}
            strokeWidth={7}
            fill="var(--color-danger)"
          />
          <path d="M-159 -52H-80" stroke={BRASS} strokeWidth={6} />
          <path d="M-200 27H-42V47H-200Z" fill={TIMBER} stroke={INK} strokeWidth={7} />
          <Wheel x={-166} />
          <Wheel x={-78} />
          <g className="fx-ram-beam" stroke={INK} strokeWidth={7}>
            <path d="M-204 -18H-25V18H-204Z" fill={TIMBER} />
            <path d="M-197 -8H-28" stroke={BRASS} strokeWidth={6} />
            <path d="M-155 -22V22M-89 -22V22" strokeWidth={14} />
            <path d="M-49 -22H-21L0 -6V9L-21 25H-49Z" fill={BRASS} />
            <path d="M-39 7H-8L-24 18H-39Z" stroke="none" fill="var(--color-gold-deep)" />
          </g>
        </g>
      </g>
    </FxViewport>
  );
}
