import type { CSSProperties } from "react";
import type { SiegeApproach } from "./siege-approach";
import { pathEffectBox } from "./effect-viewport";
import { FxViewport } from "./FxViewport";

const RADIUS = 29;
const KICK = 84;
const SCALE = 1.2;
const INK = "var(--color-bg-deep)";
const BRASS = "var(--color-card-gold)";
const LIGHT = "var(--color-paper)";
const TIMBER = "var(--color-match-wood-rim)";
const WOOD = "var(--color-match-wood-surface)";
const RED = "var(--color-danger)";

function Wheel({ x }: { x: number }) {
  return (
    <g transform={`translate(${x} 43)`}>
      <g className="fx-ram-wheel">
        <circle r={RADIUS} stroke={INK} strokeWidth={8} fill={WOOD} />
        <path
          d="M-22 0H22 M0 -22V22 M-16 -16L16 16 M-16 16L16 -16"
          strokeWidth={6}
          stroke={TIMBER}
        />
        <circle r={23} stroke="var(--color-gold-bright)" strokeWidth={5} fill="none" />
        <circle r={10} fill={BRASS} stroke={INK} strokeWidth={5} />
      </g>
    </g>
  );
}

function Carriage() {
  return (
    <g strokeLinejoin="round" stroke={INK} strokeWidth={8}>
      <path d="M-211 35L-169 -63H-96L-59 35Z" fill={WOOD} />
      <path d="M-169 -51L-196 26M-106 -51L-75 26" stroke={TIMBER} strokeWidth={13} />
      <path d="M-212 -89Q-137 -69 -59 -89L-81 -50H-188Z" fill={RED} />
      <path d="M-209 -84Q-140 -69 -64 -84L-77 -69Q-131 -58 -196 -69Z" fill={BRASS} stroke="none" />
      <path d="M-226 18H-51V40H-226Z" fill={TIMBER} />
      <Wheel x={-184} />
      <Wheel x={-91} />
      <g className="fx-ram-beam">
        <path d="M-220 -18H-30V17H-220Z" fill={TIMBER} />
        <path d="M-213 -8H-49" stroke="var(--color-gold-bright)" strokeWidth={11} />
        <path d="M-172 -21V21M-111 -21V21" strokeWidth={16} />
        <path d="M-70 -29H-31L0 -12V12L-31 29H-70Z" fill={BRASS} />
        <path d="M-60 -23H-33L-7 -9H-60Z" fill={LIGHT} stroke="none" />
        <path d="M-60 6H-6L-32 22H-60Z" fill="var(--color-gold-deep)" stroke="none" />
        <path d="M-51 -26V26" />
      </g>
    </g>
  );
}

/** 撞木前端停在接触点，回弹从直道开始，不再过弯。 */
export function BatteringRam({
  path,
  recoil,
  duration,
}: {
  path: Extract<SiegeApproach, { weapon: "冲车" }>;
  recoil: boolean;
  duration: number;
}) {
  const { point: origin, side, tilt } = path;
  const turn = recoil ? 0 : path.turn;
  const travel = recoil ? KICK : path.travel;
  const at = (x: number, y: number) => ({
    x: origin.x + SCALE * side * (x * Math.cos(tilt) - y * Math.sin(tilt)),
    y: origin.y + SCALE * (x * Math.sin(tilt) + y * Math.cos(tilt)),
  });
  // 车头转向时，留出尾迹绕车头扫过的范围。
  const top = turn > 0 ? -395 : -106;
  const bottom = turn < 0 ? 395 : 85;
  const box = pathEffectBox(
    [-travel - 300, 0].flatMap((x) => [at(x, top), at(x, bottom)]),
    8,
  );
  const style = {
    "--ram-distance": `${-travel}px`,
    "--ram-turn": `${turn * 51}deg`,
    "--ram-entry": `${-turn * 100}px`,
    "--ram-spin": `${-travel / RADIUS}rad`,
    "--ram-beat": `${duration}ms`,
  } as CSSProperties;
  return (
    <FxViewport box={box} style={style}>
      <g
        transform={`translate(${origin.x} ${origin.y}) scale(${side * SCALE} ${SCALE}) rotate(${(tilt * 180) / Math.PI})`}
      >
        <g className="fx-city-ram" data-impact={recoil || undefined}>
          {!recoil && (
            <path
              d="M-284 -36L-209 -46L-218 -29Z M-264 4L-216 -5V7Z M-271 59L-206 42L-215 61Z"
              fill={BRASS}
              stroke={WOOD}
              strokeWidth={4}
            />
          )}
          <Carriage />
        </g>
      </g>
    </FxViewport>
  );
}
