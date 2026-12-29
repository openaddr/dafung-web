import {
  memo,
  useContext,
  useEffect,
  useRef,
  useState,
  type MouseEvent,
  type PointerEvent,
} from "react";
import { CityDamageRecap } from "@app/fx/city-damage-recap";
import { CITY_STRIKE } from "@app/fx/timings";
import { rgba, Theme } from "@dafung/core/engine/theme";
import { useFxStore } from "@app/fx/fxStore";
import { useTapOrLongPress } from "@app/hooks/use-tap-or-long-press";
import type { BoardLayout } from "./board-viewport";
import {
  TILE_SCALE,
  cityAccessibleDescription,
  cityHighlight,
  cityTransform,
  type CityScene,
} from "./city-scene";
import { BoardCityBurning } from "./CityBurningBadge";
import { CapitalCandidate } from "./Tile";
import { CityNamePlaque } from "./CityNamePlaque";
import { CityOutline } from "./CityGround";
import { CITY_PLAQUE, plaqueTransform, type PlaqueProjection } from "./city-plaque-geometry";

const CityLevelFlash = memo(function CityLevelFlash({ tileIndex }: { tileIndex: number }) {
  const change = useFxStore((state) => state.levelChanges.get(tileIndex));
  if (change === undefined) return null;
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
  lost,
  dim,
}: {
  city: CityScene;
  painted: CityScene;
  projection: PlaqueProjection;
  lost?: boolean;
  dim: boolean;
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
  // 草选和定位描边立即反映在匾上，归属与防御仍与当前可见的城楼一起更换。
  const plaque =
    city === painted
      ? state
      : {
          ...painted.state,
          capitalCandidateOrder: null,
          isCityPicked: state.isCityPicked,
          isCityTarget: state.isCityTarget,
          isSeatHolding: state.isSeatHolding,
          firePreview: state.firePreview,
          reactionTarget: state.reactionTarget,
          defenseReadout: state.defenseReadout,
          cityChangePreview: state.cityChangePreview,
        };
  return (
    <>
      {(state.isCityTarget || state.isSeatHolding) && (
        <CityOutline tier={painted.tier} state={plaque} />
      )}
      <g transform={plaqueTransform(projection.scale)}>
        <CityNamePlaque
          name={tile.name}
          state={plaque}
          highlight={cityHighlight(plaque)}
          maxWidth={projection.width}
        />
        {/* 裂盾、倒旗共用匾下读数位。目标、定位与新受击优先。 */}
        {lost !== undefined &&
          !state.isCityTarget &&
          !state.isSeatHolding &&
          !state.isSeatLocation &&
          !state.reactionTarget &&
          !state.firePreview &&
          !state.defenseReadout &&
          !state.cityChangePreview && (
            <g
              transform={`translate(0 ${CITY_PLAQUE.readoutY})`}
              stroke={rgba(Theme.bgDeep)}
              opacity={dim ? 0.65 : 1}
              style={{ transition: "opacity var(--dur-fast) var(--ease-out)" }}
              strokeWidth={2.5}
              strokeLinejoin="round"
            >
              {lost ? (
                <path
                  fill={rgba(Theme.danger)}
                  d="M-13 6L12 -8L14 -5L9 -2L14 6L6 6L1 10L-2 4L-11 9Z"
                />
              ) : (
                <path
                  fill={rgba(Theme.goldBright)}
                  d="M-11 -8L0 -11L-4 0H0L-3 10Q-11 6 -11 -8ZM4 -10L11 -8Q11 7 0 11L5 -3H1Z"
                />
              )}
            </g>
          )}
        <BoardCityBurning
          tileIndex={tile.index}
          width={projection.width}
          marks={plaque.fireMarks}
          progress={plaque.fireProgress}
        />
      </g>
    </>
  );
});

export const BoardCityTargets = memo(function BoardCityTargets({
  layout,
  cities,
  onTileClick,
  targetsOnly,
  paintedCities,
}: {
  layout: BoardLayout;
  cities: readonly CityScene[];
  paintedCities: readonly CityScene[];
  onTileClick?: (index: number) => void;
  targetsOnly?: boolean;
}) {
  const { centers, projection } = layout;
  const { cities: recap, turn } = useContext(CityDamageRecap);
  // 同一回合的多城一起淡下，重读、补页或换位不重启高亮。
  const [dimmedTurn, setDimmedTurn] = useState<number>();
  const highlighted = recap.size > 0 && turn !== dimmedTurn;
  useEffect(() => {
    if (!highlighted) return;
    const id = window.setTimeout(() => setDimmedTurn(turn), CITY_STRIKE.readoutMs);
    return () => window.clearTimeout(id);
  }, [highlighted, turn]);
  // WebView 可能把城间空白派给邻近按钮。按下必须在当前可见触区，抬指不能借用新阶段的动作。
  const down = useRef<{ city: SVGGElement; action: typeof onTileClick } | null>(null);
  const press = useTapOrLongPress<SVGGElement>({
    scope: targetsOnly,
    onTap(city) {
      down.current = null;
      onTileClick?.(Number(city.dataset.tile));
    },
  });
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
        const artwork = paintedCities[index];
        // 命中层已经揭晓实扣。等待火路或高亮贴图时，城匾和读屏继续用同一次揭晓的读数。
        const painted = artwork && state.defenseReadout === "result" ? city : artwork;
        const hit = projection?.targets[tile.index];
        const grouped = projection?.groups.some((group) => group.tiles.includes(tile.index));
        const hidden = targetsOnly && !state.isCityTarget;
        const click = grouped || hidden ? undefined : onTileClick;
        const lost = recap.get(tile.index)?.lost;
        const description = cityAccessibleDescription(painted ?? city, state);
        return (
          <g
            className={
              state.isCityTarget ? "bv-tile bv-city-target bv-selectable" : "bv-tile bv-city-target"
            }
            key={tile.index}
            data-tile={tile.index}
            data-city-target={state.isCityTarget || undefined}
            data-city-readout={state.defenseReadout}
            data-city-target-selected={(state.isCityTarget && state.isCityPicked) || undefined}
            data-city-seat-location={state.isSeatLocation || undefined}
            data-city-seat-holding={state.isSeatHolding || undefined}
            data-city-fire={state.firePreview ?? undefined}
            data-city-fire-source={(state.firePreview !== null && state.isCityPicked) || undefined}
            data-city-reaction-target={state.reactionTarget ?? undefined}
            role={click ? "button" : "img"}
            aria-hidden={hidden || undefined}
            aria-label={tile.name}
            aria-description={
              lost === undefined ? description : `${description}，本回合前${lost ? "失城" : "受损"}`
            }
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
            {painted && projection ? (
              <g
                aria-hidden="true"
                pointerEvents="none"
                data-level={painted.state.level === null ? undefined : painted.state.level}
              >
                <CityLevelFlash tileIndex={tile.index} />
                <CityReadout
                  city={city}
                  painted={painted}
                  projection={projection.plaque}
                  lost={lost}
                  dim={lost !== undefined && !highlighted}
                />
              </g>
            ) : null}
          </g>
        );
      })}
    </g>
  );
});
