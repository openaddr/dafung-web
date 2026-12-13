import { useId, type CSSProperties } from "react";
import { fullDefenseOf } from "@dafung/core/engine/defense";
import { Theme, rgba } from "@dafung/core/engine/theme";
import { CITY_PLAQUE, CITY_READOUT_FONT, cityPlaqueSize } from "./city-plaque-geometry";
import type { CityHighlight, TileVisualState } from "./city-scene";

const colors = Theme.cityArt.nameplate;
const highlightEdges = {
  focus: Theme.cityArt.focusedPlinth,
  affected: Theme.cityArt.firePlinthHalo,
  own: Theme.cityArt.firePlinthHalo,
  range: null,
};
const defenseNumberPaint = {
  ...CITY_READOUT_FONT,
  y: CITY_PLAQUE.readoutY,
  dominantBaseline: "central",
  textAnchor: "middle",
  fontSize: 18,
  fill: rgba(colors.ink),
  stroke: rgba(colors.readoutStroke),
  strokeWidth: 2.1,
  strokeLinejoin: "round",
  paintOrder: "stroke",
} as const;

/** 沙盘局部演出提供上一拍的实值，静态贴图和详情只画当前值。 */
export type PlaqueTransition = {
  shield: number;
  duration: number;
} & ({ kind: "fortify" } | { kind: "damage" | "restore" | "mend" | "reinforce"; defense: number });

export function CityNamePlaque({
  name,
  state,
  highlight,
  transition,
}: {
  name: string;
  state: TileVisualState;
  highlight: CityHighlight;
  transition?: PlaqueTransition;
}) {
  const { level, defense, shieldPoints, isCityPicked, capitalCandidateOrder } = state;
  const owned = level !== null && defense !== null;
  const { width, fontSize } = cityPlaqueSize(name);
  const { y, height, nameY } = CITY_PLAQUE;
  const frame = { x: -width / 2, y, width, height, rx: owned ? 3.5 : 3.4 };
  const highlightEdge = highlight === null ? null : highlightEdges[highlight];
  const accent = isCityPicked || capitalCandidateOrder !== null ? Theme.goldBright : highlightEdge;
  return (
    <g>
      {accent !== null && <rect {...frame} fill="none" stroke={rgba(accent)} strokeWidth={5} />}
      <rect {...frame} fill={rgba(owned ? colors.frame : colors.neutralFrame)} />
      {owned ? (
        <CityDefensePaint
          width={width}
          transition={transition}
          defense={defense}
          level={level}
          shieldPoints={shieldPoints}
        />
      ) : (
        <rect
          x={frame.x + 1.5}
          y={y + 1.5}
          width={width - 3}
          height={height - 3}
          rx={2.3}
          fill={rgba(colors.neutralFill)}
        />
      )}
      <text
        y={nameY}
        dominantBaseline="central"
        textAnchor="middle"
        fontFamily="var(--font-deco)"
        fontSize={fontSize}
        fontWeight={400}
        fill={rgba(colors.ink)}
      >
        {name}
      </text>
    </g>
  );
}

function CityDefensePaint({
  width,
  defense,
  level,
  shieldPoints,
  transition,
}: {
  width: number;
  defense: number;
  level: number;
  shieldPoints: number;
  transition?: PlaqueTransition;
}) {
  const clipId = useId();
  const fill = {
    x: -width / 2 + 1.6,
    y: CITY_PLAQUE.y + 1.5,
    width: width - 3.2,
    height: CITY_PLAQUE.height - 3,
  };
  const widths = (value: number, shield: number) => {
    const capacity = Math.max(fullDefenseOf(level), value + shield);
    return { blue: (fill.width * value) / capacity, white: (fill.width * shield) / capacity };
  };
  const { blue, white } = widths(defense, shieldPoints);
  const before =
    transition &&
    widths(transition.kind === "fortify" ? defense : transition.defense, transition.shield);
  const repaired =
    before && (transition?.kind === "mend" || transition?.kind === "reinforce")
      ? { x: fill.x + before.blue, width: blue - before.blue }
      : null;
  const slide = (segment: "blue" | "white") =>
    before &&
    transition &&
    ({
      "--bar-width": `${before[segment]}px`,
      "--bar-x": `${fill.x + (segment === "white" ? before.blue : 0)}px`,
      animationDuration: `${transition.duration}ms`,
    } as CSSProperties);
  return (
    <g data-city-defense-bar data-defense={defense} pointerEvents="none">
      <defs>
        <clipPath id={clipId}>
          <rect {...fill} rx={2.1} />
        </clipPath>
      </defs>
      <g clipPath={`url(#${clipId})`}>
        <rect {...fill} fill={rgba(colors.empty)} />
        <rect {...fill} style={slide("blue")} width={blue} fill={rgba(colors.defense)} />
        {repaired && (
          <g className="fx-city-repair">
            <rect
              {...fill}
              {...repaired}
              style={
                {
                  "--bar-width": "0px",
                  "--bar-x": `${repaired.x}px`,
                  animationDuration: "var(--city-improve)",
                } as CSSProperties
              }
              fill="var(--color-pawn-picked-ring)"
            />
          </g>
        )}
        <rect
          {...fill}
          style={slide("white")}
          x={fill.x + blue}
          width={white}
          fill={rgba(colors.shield)}
        />
      </g>
      {repaired && transition?.kind === "mend" && (
        <g
          className="fx-city-sparks"
          transform={`translate(${repaired.x + repaired.width / 2} ${CITY_PLAQUE.y - 5})`}
        >
          <path d="M0 -4L1 -1L4 0L1 1L0 4L-1 1L-4 0L-1 -1Z" />
          <circle cx="-7" cy="2" r="1.9" />
          <circle cx="6" cy="-2" r="1.8" />
        </g>
      )}
      <CityDefenseReadout defense={defense} shieldPoints={shieldPoints} />
    </g>
  );
}

function CityDefenseReadout({ defense, shieldPoints }: { defense: number; shieldPoints: number }) {
  const hasShield = shieldPoints > 0;
  const defenseWidth = 4 + String(defense).length * 11;
  const shieldWidth = hasShield ? 4 + String(shieldPoints).length * 11 : 0;
  const dividerGap = hasShield ? 10 : 0;
  const left = -(defenseWidth + dividerGap + shieldWidth) / 2;
  const dividerX = left + defenseWidth + dividerGap / 2;
  const { readoutY } = CITY_PLAQUE;
  return (
    <>
      <text {...defenseNumberPaint} x={left + defenseWidth / 2}>
        {defense}
      </text>
      {hasShield && (
        <>
          <rect
            x={dividerX - 1.8}
            y={readoutY - 6.2}
            width={3.6}
            height={12.4}
            rx={1.5}
            fill={rgba(colors.readoutStroke)}
          />
          <rect
            x={dividerX - 0.9}
            y={readoutY - 5.2}
            width={1.8}
            height={10.4}
            rx={0.8}
            fill={rgba(colors.divider)}
          />
          <text {...defenseNumberPaint} x={left + defenseWidth + dividerGap + shieldWidth / 2}>
            {shieldPoints}
          </text>
        </>
      )}
    </>
  );
}
