import { memo, useRef, type MouseEvent, type PointerEvent } from "react";
import { rgba, Theme } from "@dafung/core/engine/theme";
import { useFxStore } from "@app/fx/fxStore";
import { useTapOrLongPress } from "@app/hooks/use-tap-or-long-press";
import type { BoardLayout } from "./board-viewport";
import { TILE_SCALE, cityAccessibleDescription, cityTransform, type CityScene } from "./city-scene";
import { BoardCityBurning } from "./CityBurningBadge";
import { CapitalCandidate, cityHighlight } from "./Tile";
import { CityNamePlaque } from "./CityNamePlaque";
import { CityPlinth } from "./CityPlinth";
import { plaqueTransform, type PlaqueProjection } from "./city-plaque-geometry";
import "./board-city-targets.css";

const CityLevelFlash = memo(function CityLevelFlash({ tileIndex }: { tileIndex: number }) {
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
});

const CityReadout = memo(function CityReadout({
  city,
  painted,
  projection,
}: {
  city: CityScene;
  painted: CityScene;
  projection: PlaqueProjection;
}) {
  const { tile, state } = city;
  if (state.capitalCandidateOrder !== null) {
    return (
      <CapitalCandidate
        name={tile.name}
        order={state.capitalCandidateOrder}
        picked={state.isCityPicked}
        projection={projection}
      />
    );
  }
  // 本席草选和撤选立即反映在匾上，归属与防御仍与当前可见的城楼一起更换。
  const plaque =
    city === painted
      ? state
      : {
          ...painted.state,
          capitalCandidateOrder: null,
          isCityPicked: state.isCityPicked,
          isCityTarget: state.isCityTarget,
          firePreview: state.firePreview,
          showDefenseReadout: state.showDefenseReadout,
        };
  return (
    <>
      {state.isCityTarget && state.firePreview !== null && (
        <CityPlinth state={plaque} highlight={state.firePreview} />
      )}
      <g transform={plaqueTransform(projection.scale)}>
        <CityNamePlaque
          name={tile.name}
          state={plaque}
          highlight={cityHighlight(plaque)}
          maxWidth={projection.width}
        />
        <BoardCityBurning
          tileIndex={tile.index}
          width={projection.width}
          marks={plaque.fireMarks}
        />
      </g>
    </>
  );
});

export const BoardCityTargets = memo(function BoardCityTargets({
  layout,
  cities,
  onTileClick,
  paintedCities,
}: {
  layout: BoardLayout;
  cities: readonly CityScene[];
  paintedCities: readonly CityScene[];
  onTileClick?: (index: number) => void;
}) {
  const { centers, projection } = layout;
  const press = useTapOrLongPress<SVGGElement>({
    onTap: (city) => onTileClick?.(Number(city.dataset.tile)),
  });
  // WebView 可能把城间空白派给邻近按钮。按下必须在当前可见触区，抬指不能借用新阶段的动作。
  const down = useRef<{ city: SVGGElement; action: typeof onTileClick } | null>(null);
  const cityPress = {
    ...press,
    onPointerDown(event: PointerEvent<SVGGElement>) {
      if (!event.isPrimary) return;
      const { currentTarget: city, clientX: x, clientY: y } = event;
      const box = city.querySelector(".bv-city-press")!.getBoundingClientRect();
      down.current = null;
      if (x < box.left || x >= box.right || y < box.top || y >= box.bottom) return;
      down.current = { city, action: onTileClick };
      press.onPointerDown(event);
    },
    onClick(event: MouseEvent<SVGGElement>) {
      const start = down.current;
      down.current = null;
      // 读屏直接激活，没有前置手势。
      if (
        event.detail === 0 ||
        (start?.city === event.currentTarget && start.action === onTileClick)
      )
        press.onClick(event);
    },
  };
  return (
    <g id="bv-tiles">
      {cities.map((city, index) => {
        const { tile, state } = city;
        const painted = paintedCities[index];
        const hit = projection?.targets[tile.index];
        const grouped = projection?.groups.some((group) => group.tiles.includes(tile.index));
        const click = grouped ? undefined : onTileClick;
        return (
          <g
            className={
              state.isCityTarget ? "bv-tile bv-city-target bv-selectable" : "bv-tile bv-city-target"
            }
            key={tile.index}
            data-tile={tile.index}
            data-name={tile.name}
            data-city-target={state.isCityTarget || undefined}
            data-city-readout={state.showDefenseReadout || undefined}
            data-city-target-selected={(state.isCityTarget && state.isCityPicked) || undefined}
            data-city-seat-location={state.isSeatLocation || undefined}
            data-city-seat-holding={state.isSeatHolding || undefined}
            data-city-fire={state.firePreview ?? undefined}
            data-city-fire-source={(state.firePreview !== null && state.isCityPicked) || undefined}
            data-city-reaction-target={state.reactionTarget ?? undefined}
            role={click ? "button" : "img"}
            aria-label={tile.name}
            aria-description={cityAccessibleDescription(painted ?? city, state)}
            aria-pressed={click && state.isCityTarget ? state.isCityPicked : undefined}
            tabIndex={click ? 0 : undefined}
            {...(click && cityPress)}
            transform={cityTransform(centers[tile.index])}
            onKeyDown={(event) => {
              if (event.key !== "Enter" && event.key !== " ") return;
              event.preventDefault();
              if (!event.repeat) click?.(tile.index);
            }}
          >
            {hit && (
              <rect
                x={(hit.x - centers[tile.index].x) / TILE_SCALE}
                y={(hit.y - centers[tile.index].y) / TILE_SCALE}
                width={hit.width / TILE_SCALE}
                height={hit.height / TILE_SCALE}
                className="bv-city-press"
                pointerEvents={grouped ? "none" : "fill"}
                fill={rgba(Theme.gold)}
                stroke={rgba(Theme.goldBright)}
              />
            )}
            {state.isCityTarget &&
              state.capitalCandidateOrder === null &&
              state.firePreview === null && (
                <ellipse
                  className="bv-city-choice-edge"
                  cy={16}
                  rx={61}
                  ry={15}
                  aria-hidden="true"
                  pointerEvents="none"
                />
              )}
            {painted && projection ? (
              <g
                aria-hidden="true"
                pointerEvents="none"
                data-level={painted.state.level === null ? undefined : painted.state.level}
              >
                <CityLevelFlash tileIndex={tile.index} />
                <CityReadout city={city} painted={painted} projection={projection.plaque} />
              </g>
            ) : null}
          </g>
        );
      })}
    </g>
  );
});
