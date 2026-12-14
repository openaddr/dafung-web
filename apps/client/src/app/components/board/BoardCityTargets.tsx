import { memo } from "react";
import { rgba, Theme } from "@dafung/core/engine/theme";
import { useFxStore } from "@app/fx/fxStore";
import { useTapOrLongPress } from "@app/hooks/use-tap-or-long-press";
import type { CityCenters } from "./board-viewport";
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
  centers,
  cities,
  onTileClick,
  paintedCities,
}: {
  centers: CityCenters;
  cities: readonly CityScene[];
  paintedCities: readonly CityScene[];
  onTileClick?: (index: number) => void;
}) {
  const focused = paintedCities.some(({ state }) => state.isCityTarget);
  const press = useTapOrLongPress<SVGGElement>({
    onTap: (city) => onTileClick?.(Number(city.dataset.tile)),
  });
  return (
    <g id="bv-tiles">
      {cities.map((city, index) => {
        const { tile, state } = city;
        const painted = paintedCities[index];
        return (
          <g
            className={
              state.isCityTarget ? "bv-tile bv-city-target bv-selectable" : "bv-tile bv-city-target"
            }
            key={tile.index}
            data-tile={tile.index}
            data-name={tile.name}
            data-city-target={state.isCityTarget || undefined}
            data-city-target-selected={(state.isCityTarget && state.isCityPicked) || undefined}
            data-city-seat-location={state.isSeatLocation || undefined}
            data-city-seat-holding={state.isSeatHolding || undefined}
            data-city-fire={state.firePreview ?? undefined}
            data-city-fire-source={(state.firePreview !== null && state.isCityPicked) || undefined}
            data-city-reaction-target={state.reactionTarget ?? undefined}
            role={onTileClick ? "button" : "img"}
            aria-label={tile.name}
            aria-description={cityAccessibleDescription(painted ?? city, state)}
            aria-pressed={state.isCityTarget ? state.isCityPicked : undefined}
            tabIndex={onTileClick ? 0 : undefined}
            {...(onTileClick && press)}
            transform={cityTransform(centers[tile.index])}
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
            {state.isCityTarget && state.firePreview === null && !state.isCityPicked && (
              <ellipse
                className="bv-city-choice-edge"
                cy={16}
                rx={61}
                ry={15}
                aria-hidden="true"
                pointerEvents="none"
              />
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
                  name={tile.name}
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
