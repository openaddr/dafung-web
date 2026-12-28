import type { CSSProperties } from "react";
import type { BoardPos } from "@dafung/core/engine/board";
import { pathEffectBox } from "./effect-viewport";
import { FxViewport } from "./FxViewport";
import { CITY_STRIKE } from "./timings";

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

// 城门与木屑留在落点。车身反弹时，火星只向受力一侧迸出。
function GateStrike() {
  return (
    <>
      <g className="fx-city-gate" strokeLinejoin="round">
        <path
          d="M-26 51V-14Q-26 -75 25 -75Q73 -75 73 -14V51Z"
          stroke={INK}
          fill={WOOD}
          strokeWidth={10}
        />
        <path d="M-14 48V-14Q-14 -63 25 -63T61 -14V48" stroke={RED} strokeWidth={9} fill="none" />
        <path d="M23 -63V49 M-9 -29H58 M-9 28H58" stroke={BRASS} strokeWidth={7} />
      </g>
      <g
        className="fx-ram-splinters"
        fill={TIMBER}
        stroke={INK}
        strokeWidth={6}
        strokeLinejoin="round"
      >
        <path d="M48 -61L99 -121L85 -79Z M88 4L138 -17L130 1Z M47 25L100 34L92 49Z" />
        <path d="M-25 -67L-41 -114L-18 -99Z M91 -46L151 -74L125 -47Z" fill={BRASS} />
      </g>
    </>
  );
}

function Contact() {
  return (
    <g className="fx-ram-contact" strokeLinejoin="round">
      <path
        d="M-54 -89L4 -40L46 -133L37 -46L128 -89L58 -18L147 23L39 14L27 50L-9 19L-83 45L-37 -6L-94 -52L-29 -37Z"
        fill={BRASS}
        stroke={INK}
        strokeWidth={10}
      />
      <path
        d="M-28 -54L6 -22L32 -76L27 -16L83 -44L30 -4L84 7L21 9L13 28L-6 8L-48 20L-22 -5L-58 -33L-13 -20Z"
        fill={LIGHT}
      />
    </g>
  );
}

/** 撞木前端是原点。纵道从盘内侧斜切到城门，车轮朝下，车尾让开城匾和余防。 */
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
  const vertical = Math.abs(dx) < 0.45;
  const side = (vertical ? gate.x : dx) < 0 ? -1 : 1;
  const tilt = Math.max(-0.065, Math.min(0.2, dy));
  // 先从纵路入弯，再沿门前短直道推进。回弹从直道开始，不再过弯。
  const turn = vertical && !impact ? Math.sign(dy) : 0;
  const travel = impact ? KICK : Math.min(distance * 0.54, nearby ? 91 : 185);
  // 放大撞木和车轮后抬高轮轴线，让尾轮始终留在城匾上方。
  const origin = { x: gate.x, y: gate.y - 42 };
  const at = (x: number, y: number) => ({
    x: origin.x + SCALE * side * (x * Math.cos(tilt) - y * Math.sin(tilt)),
    y: origin.y + SCALE * (x * Math.sin(tilt) + y * Math.cos(tilt)),
  });
  // 车头转向时，留出尾迹绕车头扫过的范围。
  const top = turn > 0 ? -395 : impact ? -163 : -100;
  const bottom = turn < 0 ? 395 : 85;
  const box = pathEffectBox(
    [-travel - 300, impact ? 188 : 0].flatMap((x) => [at(x, top), at(x, bottom)]),
    8,
  );
  const style = {
    "--ram-distance": `${-travel}px`,
    "--ram-turn": `${turn * 51}deg`,
    "--ram-entry": `${-turn * 100}px`,
    "--ram-spin": `${-travel / RADIUS}rad`,
    "--ram-beat": `${impact ? CITY_STRIKE.breachMs : CITY_STRIKE.line(nearby, "冲车")}ms`,
  } as CSSProperties;
  return (
    <FxViewport box={box} style={style}>
      <g
        transform={`translate(${origin.x} ${origin.y}) scale(${side * SCALE} ${SCALE}) rotate(${(tilt * 180) / Math.PI})`}
      >
        {impact && <GateStrike />}
        <g className="fx-city-ram" data-impact={impact || undefined}>
          {!impact && (
            <path
              d="M-284 -36L-209 -46L-218 -29Z M-264 4L-216 -5V7Z M-271 59L-206 42L-215 61Z"
              fill={BRASS}
              stroke={WOOD}
              strokeWidth={4}
            />
          )}
          <Carriage />
        </g>
        {impact && <Contact />}
      </g>
    </FxViewport>
  );
}
