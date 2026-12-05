// 城池图稿用于 Canvas 贴图源及单独的城池缩略图，交互触区由 BoardCityTargets 承接。
import { memo, useId } from "react";
import type { TileEvent } from "@dafung/core/engine/board";
import { fullDefenseOf } from "@dafung/core/engine/defense";
import { Theme, playerSealPaint, rgba } from "@dafung/core/engine/theme";
import { CityBurningBadge } from "./CityBurningBadge";
import { CITY_PLAQUE, cityPlaqueSize } from "./city-art";
import { CITY_EVENTS, type CityScene, type TileVisualState } from "./city-scene";
import { Building } from "./tile-building";

const colors = Theme.cityArt;

const PLINTH = "M-55 13Q-49 6 -36 6H36Q49 6 55 13L53 20Q38 25 0 25T-53 20Z";

type CityHighlight = TileVisualState["firePreview"] | "focus";

function StonePlinth({ state, highlight }: { state: TileVisualState; highlight: CityHighlight }) {
  const pattern = useId();
  const neutral = state.level === null;
  const own = highlight === "own";
  const fire = own || highlight === "affected";
  const range = highlight === "range";
  const focus = highlight === "focus";
  const fill = fire
    ? colors.firePlinth
    : focus
      ? colors.focusedPlinth
      : neutral
        ? colors.neutralPlinth
        : colors.plinth;
  const edge =
    fire || range
      ? colors.firePlinthEdge
      : focus
        ? colors.focusedPlinthEdge
        : neutral
          ? colors.neutralPlinthEdge
          : colors.plinthEdge;
  return (
    <g transform={neutral ? "scale(0.82 1)" : undefined}>
      <ellipse cy={14} rx={57} ry={12} fill={rgba(Theme.bgDeep, 0.2)} />
      {own && (
        <defs>
          <pattern
            id={pattern}
            width={13}
            height={13}
            patternUnits="userSpaceOnUse"
            patternTransform="rotate(35)"
          >
            <rect width={13} height={13} fill={rgba(colors.friendlyFireLight)} />
            <rect width={5} height={13} fill={rgba(colors.friendlyFireDark)} />
          </pattern>
        </defs>
      )}
      {fire && (
        <path
          d={PLINTH}
          fill="none"
          stroke={rgba(colors.firePlinthHalo)}
          strokeWidth={state.isCityPicked ? 11 : 8}
        />
      )}
      <path
        d={PLINTH}
        fill={own ? `url(#${pattern})` : rgba(fill)}
        stroke={rgba(edge)}
        strokeWidth={fire || focus || range ? 4 : 1.6}
        strokeDasharray={range ? "7 5" : undefined}
      />
    </g>
  );
}

function NamePlaque({
  name,
  state,
  capital,
  highlight,
}: {
  name: string;
  state: TileVisualState;
  capital: boolean;
  highlight: CityHighlight;
}) {
  const { ownerColorIndex, level, defense, shieldPoints } = state;
  const seat = ownerColorIndex === null ? null : playerSealPaint(ownerColorIndex);
  const fire = highlight === "own" || highlight === "affected";
  const focus = highlight === "focus";
  const fill = fire ? colors.firePlaque : focus ? colors.focusedPlaque : seat?.fill;
  const ink = fire ? colors.fireInk : focus ? colors.focusedInk : seat?.ink;
  const { width, fontSize } = cityPlaqueSize(name, seat !== null);
  const { y, radius, ownedNameHeight, barHeight } = CITY_PLAQUE;
  const frame = {
    x: -width / 2,
    y,
    width,
    height: seat === null ? 23 : ownedNameHeight + barHeight,
    rx: radius,
  };
  return (
    <g>
      <rect {...frame} y={y + 2} fill={rgba(Theme.bgDeep, 0.28)} />
      <rect {...frame} fill={rgba(fill ?? colors.neutralPlaque)} />
      {level !== null && defense !== null && (
        <CityDefenseBar width={width} defense={defense} level={level} shieldPoints={shieldPoints} />
      )}
      <rect
        {...frame}
        fill="none"
        stroke={rgba(capital ? colors.capitalOuterEdge : colors.plaqueEdge, capital ? 1 : 0.65)}
        strokeWidth={capital ? 4 : 1.5}
      />
      {capital ? (
        <rect
          x={frame.x + 1}
          y={y + 1}
          width={frame.width - 2}
          height={frame.height - 2}
          rx={radius - 1}
          fill="none"
          stroke={rgba(colors.capitalEdge)}
          strokeWidth={2}
        />
      ) : null}
      <text
        y={y + 18}
        textAnchor="middle"
        fontFamily="var(--font-deco)"
        fontSize={fontSize}
        fill={rgba(ink ?? colors.neutralInk)}
      >
        {name}
      </text>
      {seat === null ? null : fire || focus ? (
        <rect x={-11} y={y + 21} width={22} height={3.5} rx={1.75} fill={rgba(seat.fill)} />
      ) : (
        <path
          d={seat.mark}
          transform={`translate(-11 ${y + 20}) scale(1.8 1.2)`}
          fill={rgba(seat.markInk)}
        />
      )}
    </g>
  );
}

function CityDefenseBar({
  width,
  defense,
  level,
  shieldPoints,
}: {
  width: number;
  defense: number;
  level: number;
  shieldPoints: number;
}) {
  const clipId = useId();
  const { y, radius, ownedNameHeight, barHeight } = CITY_PLAQUE;
  const track = { x: -width / 2, y: y + ownedNameHeight, height: barHeight };
  const capacity = Math.max(fullDefenseOf(level), defense + shieldPoints);
  const defenseWidth = (width * defense) / capacity;
  const shieldWidth = (width * shieldPoints) / capacity;
  const hasShield = shieldPoints > 0;
  const labelStyle = {
    y: track.y + track.height - 4,
    fontFamily: "var(--font-wenkai)",
    fontSize: 23,
    stroke: rgba(Theme.bgDeep),
    strokeWidth: 2.2,
    paintOrder: "stroke",
  };
  const labelInset = 6;
  return (
    <g data-city-defense-bar data-defense={defense} pointerEvents="none">
      <defs>
        <clipPath id={clipId}>
          <rect
            x={track.x}
            y={track.y - radius}
            width={width}
            height={track.height + radius}
            rx={radius}
          />
        </clipPath>
      </defs>
      <g clipPath={`url(#${clipId})`}>
        <rect {...track} width={width} fill={rgba(colors.defenseEmpty)} />
        <rect {...track} width={defenseWidth} fill={rgba(colors.defenseFill)} />
        <rect
          {...track}
          x={track.x + defenseWidth}
          width={shieldWidth}
          fill={rgba(colors.shieldFill)}
        />
      </g>
      <path d={`M${track.x} ${track.y}h${width}`} stroke={rgba(colors.plaqueEdge, 0.65)} />
      <text
        {...labelStyle}
        x={hasShield ? track.x + labelInset : 0}
        textAnchor={hasShield ? "start" : "middle"}
        fill={rgba(colors.defenseInk)}
      >
        {defense}
      </text>
      {hasShield && (
        <text
          {...labelStyle}
          x={-track.x - labelInset}
          textAnchor="end"
          fill={rgba(colors.shieldInk)}
        >
          {shieldPoints}
        </text>
      )}
    </g>
  );
}

const CANDIDATE_SEAL_CHARS = ["", "壹", "贰", "叁"] as const;

function CandidateSeal({ order }: { order: number }) {
  return (
    <g>
      <rect
        x={-63}
        y={16}
        width={19}
        height={19}
        rx={3}
        fill={rgba(Theme.bgDeep)}
        stroke={rgba(Theme.goldBright)}
        strokeWidth={1.8}
      />
      <text
        x={-53.5}
        y={31}
        textAnchor="middle"
        fontFamily="var(--font-title)"
        fontSize={14}
        fill={rgba(Theme.goldBright)}
      >
        {CANDIDATE_SEAL_CHARS[order]}
      </text>
    </g>
  );
}

function EventSeal({ event }: { event: TileEvent }) {
  return (
    <g>
      <rect
        x={44}
        y={-9}
        width={20}
        height={20}
        rx={3}
        fill={rgba(Theme.lacquer)}
        stroke={rgba(colors.plinthEdge)}
      />
      <text
        x={54}
        y={7}
        textAnchor="middle"
        fontFamily="var(--font-title)"
        fontSize={17}
        fill={rgba(Theme.paper)}
      >
        {CITY_EVENTS[event].mark}
      </text>
    </g>
  );
}

export const Tile = memo(function Tile({
  tile,
  tier,
  state,
  rasterSource = false,
}: CityScene & { rasterSource?: boolean }) {
  const capital = state.capitalColorIndex !== null;
  const focus = state.isSeatHolding || state.isSeatLocation || state.reactionTarget !== null;
  const highlight: CityHighlight =
    state.firePreview ?? (state.reactionTarget === "fire" ? "affected" : focus ? "focus" : null);
  const outlined =
    highlight === null &&
    (state.isActive || state.isCityPicked || state.capitalCandidateOrder !== null);
  return (
    <g
      data-city-art={rasterSource ? tile.index : undefined}
      data-name={tile.name}
      data-level={state.level === null ? undefined : state.level}
    >
      <Building tier={tier} level={state.level} />
      {outlined ? (
        <ellipse
          cy={16}
          rx={61}
          ry={15}
          fill="none"
          stroke={rgba(Theme.goldBright)}
          strokeWidth={state.isCityPicked ? 5 : 2.5}
        />
      ) : null}
      <StonePlinth state={state} highlight={highlight} />
      <NamePlaque name={tile.name} state={state} capital={capital} highlight={highlight} />
      {!rasterSource && state.fireMarks > 0 ? (
        <CityBurningBadge name={tile.name} progress={state.fireProgress} />
      ) : null}
      {state.capitalCandidateOrder === null ? null : (
        <CandidateSeal order={state.capitalCandidateOrder} />
      )}
      {tile.event === undefined ? null : <EventSeal event={tile.event} />}
    </g>
  );
});
