import type { CSSProperties } from "react";
import { Theme, rgba } from "@dafung/core/engine/theme";
import { usePrefersReducedMotion } from "@app/hooks/use-media-query";
import { anchorPosition, type CityCenters } from "@app/components/board/board-viewport";
import type { CityStrike } from "./city-strike";
import { pathEffectBox } from "./effect-viewport";
import { FxViewport } from "./FxViewport";
import { CITY_STRIKE } from "./timings";

// 只画最后一段。起势和城门受力共用宣布时的方向，同城出手也保留真实棋子偏移。
function gateOf(strike: CityStrike, centers: CityCenters) {
  const from = anchorPosition(centers, strike.from);
  const to = centers[strike.tileIndex];
  const gate = { x: to.x, y: to.y - 22 };
  const dx = gate.x - from.x;
  const dy = gate.y - from.y;
  const distance = Math.hypot(dx, dy);
  return { gate, dx: dx / distance, dy: dy / distance, distance };
}

const SHOT_RADIUS = 24;
const STROKE = 7;
const RAM_LENGTH = 116;
const RAM_HALF = 23;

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
  const { gate, dx, dy, distance } = gateOf(strike, centers);
  const duration = `${CITY_STRIKE.line(strike.nearby)}ms`;
  const at = (back: number, side = 0) => ({
    x: gate.x - back * dx - side * dy,
    y: gate.y - back * dy + side * dx,
  });
  if (strike.cardId === "冲车") {
    const run = Math.min(distance * 0.6, 138);
    const corners = [0, run + RAM_LENGTH].flatMap((back) => [
      at(back, -RAM_HALF),
      at(back, RAM_HALF),
    ]);
    return (
      <FxViewport box={pathEffectBox(corners, STROKE / 2)}>
        <g
          transform={`translate(${gate.x} ${gate.y}) rotate(${(Math.atan2(dy, dx) * 180) / Math.PI})`}
        >
          <g
            className="fx-city-ram"
            style={{ "--run": `${-run}px`, animationDuration: duration } as CSSProperties}
          >
            <rect
              x={-RAM_LENGTH}
              y={-16}
              width={RAM_LENGTH - 14}
              height={32}
              rx={7}
              fill="var(--color-match-wood-rim)"
              stroke="var(--color-bg-deep)"
              strokeWidth={STROKE}
            />
            <path d="M-106 -6H-28" stroke="var(--color-gold-bright)" strokeWidth={6} />
            <path d="M-91 -17V17M-53 -17V17" stroke="var(--color-bg-deep)" strokeWidth={11} />
            <path
              d={`M0 0L-14 -${RAM_HALF}H-34V${RAM_HALF}H-14Z`}
              strokeLinejoin="round"
              fill="var(--color-gold-bright)"
              stroke="var(--color-bg-deep)"
              strokeWidth={STROKE}
            />
          </g>
        </g>
      </FxViewport>
    );
  }
  const run = Math.min(distance * 0.8, 224);
  const bend = dy * 56;
  const lift = 96;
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
          <circle
            r={SHOT_RADIUS}
            fill="var(--color-paper-dim)"
            stroke="var(--color-bg-deep)"
            strokeWidth={STROKE}
          />
          <path d="M-17 3L-8 -15L7 -17L-2 -7Z" fill="var(--color-paper)" />
          <path d="M-7 16L12 5L17 -5L15 10L6 17Z" fill="var(--color-panel)" />
        </g>
      </g>
    </FxViewport>
  );
}

/** 退盾和扣防之间保持同一件，整次命中只落一次。 */
export function CityImpact({ strike, centers }: { strike: CityStrike; centers: CityCenters }) {
  const { x, y } = centers[strike.tileIndex];
  if (strike.cardId === "布防") {
    const half = 63;
    const top = y - 108;
    const bottom = y + 34;
    const shield = rgba(Theme.cityArt.nameplate.shield);
    return (
      <FxViewport
        box={pathEffectBox(
          [
            { x: x - half, y: top },
            { x: x + half, y: bottom },
          ],
          STROKE,
        )}
      >
        <g
          className="fx-city-ward"
          style={{ animationDuration: `${CITY_STRIKE.improve(strike.cardId)}ms` }}
        >
          <path
            d={`M${x} ${top}l${half} 20Q${x + half} ${y + 6} ${x} ${bottom}Q${x - half} ${y + 6} ${x - half} ${top + 20}Z`}
            fill="var(--color-panel)"
            fillOpacity={0.72}
            stroke={shield}
            strokeLinejoin="round"
            strokeWidth={STROKE * 2}
          />
          <path
            d={`M${x - 31} ${top + 52}l31 -13 31 13M${x} ${top + 39}v62`}
            fill="none"
            stroke={shield}
            strokeWidth={STROKE}
          />
        </g>
      </FxViewport>
    );
  }
  if (strike.cardId !== "投石" && strike.cardId !== "冲车") return null;
  const { gate, dx, dy } = gateOf(strike, centers);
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
    );
  }
  const shards = [
    { x: -93, y: -58 },
    { x: 21, y: -109 },
    { x: 84, y: -14 },
  ];
  const ends = shards.map(({ x, y }) => ({ x: gate.x + x, y: gate.y + y }));
  return (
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
  );
}
