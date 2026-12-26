import type { CSSProperties } from "react";
import { usePrefersReducedMotion } from "@app/hooks/use-media-query";
import { anchorPosition, type CityCenters } from "@app/components/board/board-viewport";
import type { CityStrike } from "./city-strike";
import { pathEffectBox } from "./effect-viewport";
import { FxViewport } from "./FxViewport";
import { BatteringRam } from "./BatteringRam";
import { CITY_STRIKE } from "./timings";

// 只画最后一段。起势和城门受力共用宣布时的方向，同城出手也保留真实棋子偏移。
function gateOf(strike: CityStrike, centers: CityCenters) {
  const from = anchorPosition(centers, strike.from);
  const to = centers[strike.tileIndex];
  const gate = { x: to.x, y: to.y - 60 };
  const dx = gate.x - from.x;
  const dy = gate.y - from.y;
  const distance = Math.hypot(dx, dy);
  return { gate, dx: dx / distance, dy: dy / distance, distance };
}

const SHOT_RADIUS = 39;
const STROKE = 7;

/** 只在已生效的实线拍入场。飞石沿短抛物线落下，冲车沿出手方向径直撞向城门。 */
export function CityStrikeApproach({
  strike,
  centers,
}: {
  strike: CityStrike;
  centers: CityCenters;
}) {
  const reduced = usePrefersReducedMotion();
  if (reduced || (strike.cardId !== "投石" && strike.cardId !== "冲车")) return null;
  const approach = gateOf(strike, centers);
  if (strike.cardId === "冲车")
    return <BatteringRam {...approach} nearby={strike.nearby} impact={false} />;
  const { gate, dx, dy, distance } = approach;
  const duration = `${CITY_STRIKE.line(strike.nearby)}ms`;
  const at = (back: number, side = 0) => ({
    x: gate.x - back * dx - side * dy,
    y: gate.y - back * dy + side * dx,
  });
  const run = Math.min(distance * 0.8, 224);
  const bend = dy * 56;
  const lift = 115;
  const arc = [0, 0.25, 0.5, 0.75, 1].map((t) => {
    const { x, y } = at(run * (1 - t));
    const height = 4 * t * (1 - t);
    return { x: x + bend * height, y: y - lift * height };
  });
  const middle = at(run / 2);
  const offset = (i: number) => `${arc[i].x - gate.x}px ${arc[i].y - gate.y}px`;
  const style = {
    animationDuration: duration,
    "--launch": offset(0),
    "--rise": offset(1),
    "--peak": offset(2),
    "--fall": offset(3),
  } as CSSProperties;
  return (
    <FxViewport box={pathEffectBox(arc, SHOT_RADIUS + STROKE / 2)}>
      <path
        d={`M${arc[0].x} ${arc[0].y}Q${middle.x + 2 * bend} ${middle.y - 2 * lift} ${gate.x} ${gate.y}`}
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
        stroke="var(--color-gold-bright)"
        strokeWidth={STROKE}
      />
      <g transform={`translate(${gate.x} ${gate.y})`}>
        <g className="fx-city-stone-shot" style={style}>
          <g className="fx-tumbling-stone" style={{ animationDuration: duration }}>
            <path
              d="M-36 6L-25 -27L5 -37L34 -16L32 15L9 36L-24 28Z"
              fill="var(--color-match-wood-rim)"
              stroke="var(--color-bg-deep)"
              strokeWidth={STROKE}
              strokeLinejoin="round"
            />
            <path d="M-31 2L-22 -24L5 -32L24 -18L-5 -10L-13 9Z" fill="var(--color-paper-dim)" />
            <path d="M-19 24L9 6L26 -14L28 12L8 30Z" fill="var(--color-panel)" />
          </g>
        </g>
      </g>
    </FxViewport>
  );
}

/** 退盾和扣防之间保持同一件，整次命中只落一次。 */
export function CityImpact({ strike, centers }: { strike: CityStrike; centers: CityCenters }) {
  if (strike.cardId !== "投石" && strike.cardId !== "冲车") return null;
  const approach = gateOf(strike, centers);
  const { gate, dx, dy } = approach;
  const duration = `${CITY_STRIKE.breachMs}ms`;
  if (strike.cardId === "冲车") {
    const shift = 25;
    const style = {
      "--recoil": `${dx * shift}px ${dy * shift}px`,
      animationDuration: duration,
    } as CSSProperties;
    const gateBox = [
      { x: gate.x - 44, y: gate.y - 57 },
      { x: gate.x + 44, y: gate.y + 28 },
    ];
    const displaced = gateBox.map(({ x, y }) => ({ x: x + dx * shift, y: y + dy * shift }));
    return (
      <>
        <FxViewport box={pathEffectBox([...gateBox, ...displaced], STROKE)}>
          <g transform={`translate(${gate.x} ${gate.y})`}>
            <g className="fx-city-gate" style={style}>
              <path
                d="M-44 28V-17Q-44 -57 0 -57T44 -17V28Z"
                strokeLinejoin="round"
                fill="var(--color-match-wood-surface)"
                stroke="var(--color-danger)"
                strokeWidth={STROKE * 2}
              />
              <path
                d="M0 -52V27M-35 -13H35M-35 10H35"
                stroke="var(--color-gold-bright)"
                strokeWidth={STROKE}
              />
            </g>
          </g>
        </FxViewport>
        <BatteringRam {...approach} nearby={strike.nearby} impact />
        <ImpactFlash {...gate} duration={duration} />
      </>
    );
  }
  const shards = [
    { x: -93, y: -58 },
    { x: 21, y: -109 },
    { x: 84, y: -14 },
  ];
  const ends = shards.map(({ x, y }) => ({ x: gate.x + x, y: gate.y + y }));
  return (
    <>
      <ImpactFlash {...gate} duration={duration} />
      <FxViewport box={pathEffectBox([gate, ...ends], 14 + STROKE / 2)}>
        <g transform={`translate(${gate.x} ${gate.y})`}>
          {shards.map(({ x, y }) => (
            <path
              key={x}
              className="fx-city-shard"
              d="M-14 7L-6 -13L14 -4L9 11Z"
              style={{ "--cast": `${x}px ${y}px`, animationDuration: duration } as CSSProperties}
              fill="var(--color-paper-dim)"
              stroke="var(--color-bg-deep)"
              strokeWidth={STROKE}
              strokeLinejoin="round"
            />
          ))}
        </g>
      </FxViewport>
    </>
  );
}

function ImpactFlash({ x, y, duration }: { x: number; y: number; duration: string }) {
  return (
    <FxViewport box={pathEffectBox([{ x, y }], 132)}>
      <g transform={`translate(${x} ${y})`}>
        <g className="fx-impact-flash" style={{ animationDuration: duration }}>
          <path
            d="M-106 -37L-33 -31L-59 -109L-5 -46L27 -91L23 -29L98 -62L48 -7L116 24L32 19L53 58L0 32L-47 64L-35 13L-108 20L-54 -7Z"
            fill="var(--color-gold-bright)"
            stroke="var(--color-danger)"
            strokeWidth={7}
            strokeLinejoin="round"
          />
          <path
            d="M-64 -20L-12 -14L-30 -59L12 -16L49 -31L26 0L67 13L9 11L-2 26L-13 7L-51 8L-25 -2Z"
            fill="var(--color-paper)"
          />
        </g>
      </g>
    </FxViewport>
  );
}
