// 城池图稿用于 Canvas 贴图源及单独的城池缩略图，交互触区由 BoardCityTargets 承接。
import { memo } from "react";
import { Theme, rgba } from "@dafung/core/engine/theme";
import { CapitalFlag } from "./CapitalFlag";
import { CityBurningBadge } from "./CityBurningBadge";
import { CityNamePlaque } from "./CityNamePlaque";
import { CityPlinth, CityPlinthBack } from "./CityPlinth";
import type { CityHighlight, CityScene } from "./city-scene";
import { Building } from "./tile-building";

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

export const Tile = memo(function Tile({
  tile,
  tier,
  state,
  rasterSource = false,
}: CityScene & { rasterSource?: boolean }) {
  const focus = state.isSeatHolding || state.reactionTarget !== null;
  const highlight: CityHighlight =
    state.firePreview ?? (state.reactionTarget === "fire" ? "affected" : focus ? "focus" : null);
  const outlined =
    (highlight === null && state.isActive) ||
    ((highlight === null || highlight === "focus") &&
      (state.isCityPicked || state.capitalCandidateOrder !== null));
  return (
    <g
      data-city-art={rasterSource ? tile.index : undefined}
      data-name={tile.name}
      data-level={state.level === null ? undefined : state.level}
    >
      <g data-city-plinth-back>
        <CityPlinthBack state={state} highlight={highlight} />
      </g>
      <Building tier={tier} ownerColorIndex={state.ownerColorIndex} />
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
      <CityPlinth state={state} highlight={highlight} />
      <CityNamePlaque name={tile.name} state={state} highlight={highlight} />
      {!rasterSource && state.isCapital && <CapitalFlag level={state.level} />}
      {!rasterSource && state.fireMarks > 0 ? (
        <CityBurningBadge name={tile.name} progress={state.fireProgress} />
      ) : null}
      {state.capitalCandidateOrder === null ? null : (
        <CandidateSeal order={state.capitalCandidateOrder} />
      )}
    </g>
  );
});
