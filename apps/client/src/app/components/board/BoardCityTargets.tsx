import { memo, useId } from "react";
import { rgba, Theme } from "@dafung/core/engine/theme";
import { useFxStore } from "@app/fx/fxStore";
import {
  CITY_FRAME,
  CITY_HIT_RADIUS,
  cityAccessibleDescription,
  cityOpacity,
  cityTransform,
  type CityScene,
} from "./city-scene";
import { BoardCityBurning } from "./CityBurningBadge";

function CityLevelFlash({ tileIndex }: { tileIndex: number }) {
  const change = useFxStore((state) => state.announces.get(tileIndex)?.level);
  if (change === undefined || change === 0) return null;
  return (
    <ellipse
      key={change}
      className="bv-city-level-flash"
      cy={16}
      rx={61}
      ry={15}
      fill="none"
      stroke={rgba(Theme.goldBright)}
      strokeWidth={4}
    />
  );
}

export const BoardCityTargets = memo(function BoardCityTargets({
  cities,
  onTileClick,
  paintedCities,
}: {
  cities: readonly CityScene[];
  paintedCities: readonly CityScene[];
  onTileClick?: (index: number) => void;
}) {
  const focused = paintedCities.some(({ state }) => state.isSelectable);
  const ownFirePattern = useId();
  const hasOwnFirePreview = cities.some(({ state }) => state.firePreview === "own");
  return (
    <g
      id="bv-tiles"
      onClick={(event) => {
        const target = (event.target as Element).closest("[data-tile]");
        if (target) onTileClick?.(Number(target.getAttribute("data-tile")));
      }}
    >
      {hasOwnFirePreview && (
        <defs>
          <pattern
            id={ownFirePattern}
            width={10}
            height={10}
            patternUnits="userSpaceOnUse"
            patternTransform="rotate(35)"
          >
            <path className="bv-city-fire-stripe" d="M 0 0 V 10" />
          </pattern>
        </defs>
      )}
      {cities.map((city, index) => {
        const { tile, state } = city;
        const fireEdge = state.firePreview !== null || state.reactionTarget === "fire";
        const locationEdge = state.isSeatLocation || state.reactionTarget === "march";
        const painted = paintedCities[index];
        return (
          <g
            className={
              state.isSelectable ? "bv-tile bv-city-target bv-selectable" : "bv-tile bv-city-target"
            }
            key={tile.index}
            data-tile={tile.index}
            data-name={tile.name}
            data-city-target={state.isCityTarget || undefined}
            data-city-target-selected={state.isCityPicked || undefined}
            data-city-seat-location={state.isSeatLocation || undefined}
            data-city-seat-holding={state.isSeatHolding || undefined}
            data-city-fire={state.firePreview ?? undefined}
            data-city-fire-source={(state.firePreview !== null && state.isCityPicked) || undefined}
            data-city-reaction-target={state.reactionTarget ?? undefined}
            role={onTileClick ? "button" : state.reactionTarget === null ? undefined : "img"}
            aria-label={tile.name}
            aria-description={cityAccessibleDescription(painted ?? city, state)}
            aria-pressed={state.isCityTarget ? state.isCityPicked : undefined}
            tabIndex={onTileClick ? 0 : undefined}
            transform={cityTransform(tile.position)}
            onKeyDown={(event) => {
              if (event.key !== "Enter" && event.key !== " ") return;
              event.preventDefault();
              if (!event.repeat) onTileClick?.(tile.index);
            }}
          >
            <circle r={CITY_HIT_RADIUS} fill={rgba(Theme.gold)} className="bv-city-press-halo" />
            <rect
              {...CITY_FRAME}
              className="bv-city-press"
              fill="transparent"
              stroke={rgba(Theme.goldBright)}
            />
            {(state.isCityTarget || state.isSeatHolding || locationEdge || fireEdge) && (
              <g aria-hidden="true" pointerEvents="none">
                {(state.isCityTarget || state.isSeatHolding) && (
                  <ellipse className="bv-city-choice-edge" cy={16} rx={61} ry={15} />
                )}
                {locationEdge && (
                  <ellipse className="bv-city-location-edge" cy={16} rx={65} ry={19} />
                )}
                {fireEdge && (
                  <ellipse
                    className="bv-city-fire-edge"
                    cy={16}
                    rx={62}
                    ry={16}
                    fill={state.firePreview === "own" ? `url(#${ownFirePattern})` : "none"}
                  />
                )}
                {state.isCityPicked && state.firePreview !== null && (
                  <ellipse className="bv-city-fire-source" cy={16} rx={68} ry={22} />
                )}
              </g>
            )}
            {painted ? (
              <g
                aria-hidden="true"
                pointerEvents="none"
                data-level={painted.state.level === null ? undefined : painted.state.level}
                opacity={cityOpacity(painted, focused)}
              >
                <CityLevelFlash tileIndex={tile.index} />
                <BoardCityBurning
                  tileIndex={tile.index}
                  marks={painted.state.fireMarks}
                  progress={painted.state.fireProgress}
                />
              </g>
            ) : null}
          </g>
        );
      })}
    </g>
  );
});
