// 城池图稿用于 Canvas 贴图源及单独的城池缩略图，交互触区由 BoardCityTargets 承接。
import { memo } from "react";
import { Theme, rgba } from "@dafung/core/engine/theme";
import { CapitalFlag } from "./CapitalFlag";
import { CityBurningBadge } from "./CityBurningBadge";
import { CityNamePlaque } from "./CityNamePlaque";
import { CityPlinth, CityPlinthBack } from "./CityPlinth";
import {
  CITY_PLAQUE,
  cityPlaqueSize,
  plaqueTransform,
  type PlaqueProjection,
} from "./city-plaque-geometry";
import type { CityHighlight, CityScene } from "./city-scene";
import { Building, BuildingSource } from "./tile-building";

const CANDIDATE_SEAL_CHARS = ["", "壹", "贰", "叁"] as const;

export function capitalSeal(order: number) {
  const seal = CANDIDATE_SEAL_CHARS[order];
  if (!seal) throw new Error(`无效的候选城序号 ${order}`);
  return seal;
}

/** 选都草选随本席操作立即变化，金环、城匾和序号一起画在城楼贴图之上。 */
export function CapitalCandidate({
  name,
  order,
  picked,
  projection = { scale: 1, width: CITY_PLAQUE.width },
}: {
  name: string;
  order: number;
  picked: boolean;
  projection?: PlaqueProjection;
}) {
  const { scale } = projection;
  const { width, textLength } = cityPlaqueSize(name, projection.width, false);
  const { y, height, nameY } = CITY_PLAQUE;
  const gold = rgba(Theme.goldBright);
  const ink = rgba(Theme.lacquer);
  const edge = rgba(Theme.cityArt.capitalFlag.clothEdge);
  const ring = { cy: 8, rx: picked ? 60 : 56, ry: 17 };
  const plaque = { x: -width / 2, y: y - 2, width, height: height + 4, rx: 4 };
  return (
    <g fontFamily="var(--font-deco)" textAnchor="middle">
      <ellipse
        {...ring}
        fill={rgba(Theme.goldBright, picked ? 0.38 : 0.2)}
        stroke={edge}
        strokeWidth={(picked ? 9 : 6) * scale}
      />
      <ellipse {...ring} fill="none" stroke={gold} strokeWidth={(picked ? 5.5 : 3) * scale} />
      <g transform={plaqueTransform(scale)}>
        {picked && <rect {...plaque} fill="none" stroke={edge} strokeWidth={6} />}
        <rect
          {...plaque}
          fill={picked ? ink : gold}
          stroke={picked ? gold : edge}
          strokeWidth={2}
        />
        <text
          y={nameY}
          dominantBaseline="central"
          fontSize={CITY_PLAQUE.nameFontSize}
          textLength={textLength}
          lengthAdjust="spacingAndGlyphs"
          fill={picked ? gold : ink}
        >
          {name}
        </text>
      </g>
      <g transform={`translate(-62 -72) scale(${scale})`}>
        <rect
          width={34}
          height={34}
          rx={4}
          fill={picked ? gold : ink}
          stroke={picked ? ink : gold}
          strokeWidth={2}
        />
        <text x={17} y={17} dominantBaseline="central" fontSize={25} fill={picked ? ink : gold}>
          {capitalSeal(order)}
        </text>
      </g>
    </g>
  );
}

export function cityHighlight(state: CityScene["state"]): CityHighlight {
  const focus = state.isSeatHolding || state.reactionTarget !== null;
  return (
    state.firePreview ?? (state.reactionTarget === "fire" ? "affected" : focus ? "focus" : null)
  );
}

export const Tile = memo(function Tile({
  tile,
  tier,
  state,
  rasterSource = false,
}: CityScene & { rasterSource?: boolean }) {
  const highlight = cityHighlight(state);
  const Facade = rasterSource ? BuildingSource : Building;
  const outlined =
    (highlight === null && state.isActive) ||
    ((highlight === null || highlight === "focus") &&
      state.isCityPicked &&
      state.capitalCandidateOrder === null);
  return (
    <g
      data-city-art={rasterSource ? tile.index : undefined}
      data-name={tile.name}
      data-level={state.level === null ? undefined : state.level}
    >
      <g data-city-plinth-back>
        <CityPlinthBack state={state} highlight={highlight} />
      </g>
      <Facade tier={tier} ownerColorIndex={state.ownerColorIndex} />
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
      {!rasterSource &&
        (state.capitalCandidateOrder === null ? (
          <CityNamePlaque name={tile.name} state={state} highlight={highlight} />
        ) : (
          <CapitalCandidate
            name={tile.name}
            order={state.capitalCandidateOrder}
            picked={state.isCityPicked}
          />
        ))}
      {!rasterSource && state.isCapital && (
        <CapitalFlag level={state.level} tier={tier} occupantCount={state.occupantCount} />
      )}
      {!rasterSource && state.fireMarks > 0 ? <CityBurningBadge width={CITY_PLAQUE.width} /> : null}
    </g>
  );
});
