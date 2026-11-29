// 城池图稿用于 Canvas 贴图源及单独的城池缩略图，交互触区由 BoardCityTargets 承接。
import { memo, useId } from "react";
import type { TileEvent } from "@dafung/core/engine/board";
import { fullDefenseOf } from "@dafung/core/engine/defense";
import { Theme, playerSealPaint, rgba } from "@dafung/core/engine/theme";
import { CityBurningBadge } from "./CityBurningBadge";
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
  owner,
  capital,
  highlight,
}: {
  name: string;
  owner: number | null;
  capital: boolean;
  highlight: CityHighlight;
}) {
  const seat = owner === null ? null : playerSealPaint(owner);
  const fire = highlight === "own" || highlight === "affected";
  const focus = highlight === "focus";
  const fill = fire ? colors.firePlaque : focus ? colors.focusedPlaque : seat?.fill;
  const ink = fire ? colors.fireInk : focus ? colors.focusedInk : seat?.ink;
  const fontSize = 21;
  const width = Math.max(62, [...name].length * fontSize + 12);
  const height = seat === null ? 23 : 29;
  return (
    <g>
      <rect
        x={-width / 2}
        y={16}
        width={width}
        height={height}
        rx={4}
        fill={rgba(Theme.bgDeep, 0.28)}
      />
      <rect
        x={-width / 2}
        y={13}
        width={width}
        height={height}
        rx={4}
        fill={rgba(fill ?? colors.neutralPlaque)}
        stroke={rgba(capital ? colors.capitalOuterEdge : colors.plaqueEdge, capital ? 1 : 0.65)}
        strokeWidth={capital ? 4 : 1.5}
      />
      {capital ? (
        <rect
          x={-width / 2 + 1}
          y={14}
          width={width - 2}
          height={height - 2}
          rx={3}
          fill="none"
          stroke={rgba(colors.capitalEdge)}
          strokeWidth={2}
        />
      ) : null}
      <text
        y={32}
        textAnchor="middle"
        fontFamily="var(--font-deco)"
        fontSize={fontSize}
        fill={rgba(ink ?? colors.neutralInk)}
      >
        {name}
      </text>
      {seat === null ? null : fire || focus ? (
        <rect x={-11} y={36} width={22} height={3.5} rx={1.75} fill={rgba(seat.fill)} />
      ) : (
        <path d={seat.mark} transform="translate(-11 34) scale(1.8)" fill={rgba(seat.markInk)} />
      )}
    </g>
  );
}

const SHIELD_PATH = "M-11 -9H11V2Q9 8 0 12Q-9 8 -11 2Z";

function CityDefenseShield({ defense, level }: { defense: number; level: number }) {
  const fillId = useId();
  const fillBoundary = 1 - defense / fullDefenseOf(level);
  const empty = rgba(colors.defenseEmpty);
  const blue = rgba(colors.defenseBlue);
  return (
    <g data-shield data-defense={defense} pointerEvents="none">
      <defs>
        <linearGradient id={fillId} x1="0%" y1="0%" x2="0%" y2="100%">
          <stop offset={fillBoundary} stopColor={empty} />
          <stop offset={fillBoundary} stopColor={blue} />
        </linearGradient>
      </defs>
      <path d={SHIELD_PATH} transform="translate(0 53)" fill={`url(#${fillId})`} stroke={blue} />
      <text
        y={59}
        textAnchor="middle"
        fontFamily="var(--font-wenkai)"
        fontSize={18}
        fill={rgba(defense === 0 ? colors.defenseBlue : Theme.paper)}
        stroke={defense === 0 ? undefined : blue}
        strokeWidth={1.4}
        paintOrder="stroke"
      >
        {defense}
      </text>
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
  const focus = state.isSeatHolding || state.isSeatLocation || state.reactionTarget === "march";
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
      <NamePlaque
        name={tile.name}
        owner={state.ownerColorIndex}
        capital={capital}
        highlight={highlight}
      />
      {state.level !== null && state.defense !== null ? (
        <CityDefenseShield defense={state.defense} level={state.level} />
      ) : null}
      {!rasterSource && state.fireMarks > 0 ? (
        <CityBurningBadge progress={state.fireProgress} />
      ) : null}
      {state.capitalCandidateOrder === null ? null : (
        <CandidateSeal order={state.capitalCandidateOrder} />
      )}
      {tile.event === undefined ? null : <EventSeal event={tile.event} />}
    </g>
  );
});
