import {
  memo,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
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

const RAM_ARROWS = "M-11 -8l8 8-8 8M0 -8l8 8-8 8";

/** 额外射程只标最后一段驿道。纵向笔尖落在上城匾下方，触区仍归原城格。 */
function RamRoad({ layout, from, to }: { layout: BoardLayout; from: number; to: number }) {
  const a = layout.centers[from];
  const b = layout.centers[to];
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const x = (a.x + b.x) / 2;
  const y = (a.y + b.y) / 2 + Math.abs(dy) * 0.12;
  const size = Math.min(TILE_SCALE * layout.projection!.plaque.scale, Math.hypot(dx, dy) / 100);
  const angle = (Math.atan2(dy, dx) * 180) / Math.PI;
  return (
    <g
      transform={`translate(${x} ${y}) rotate(${angle}) scale(${size})`}
      pointerEvents="none"
      aria-hidden="true"
      fill="none"
      strokeLinejoin="round"
    >
      <path d={RAM_ARROWS} stroke={rgba(Theme.bgDeep)} strokeWidth={9} />
      <path d={RAM_ARROWS} stroke={rgba(Theme.goldBright)} strokeWidth={4} />
    </g>
  );
}

function insideCity({ clientX: x, clientY: y }: PointerEvent, box: DOMRect) {
  return x >= box.left && x < box.right && y >= box.top && y < box.bottom;
}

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
  projection,
  lost,
  dim,
}: {
  city: CityScene;
  projection: PlaqueProjection;
  lost: boolean;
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
  return (
    <>
      {(state.isCityTarget || state.isSeatHolding) && (
        <CityOutline tier={city.tier} state={state} />
      )}
      <g transform={plaqueTransform(projection.scale)}>
        <CityNamePlaque
          name={tile.name}
          state={state}
          highlight={cityHighlight(state)}
          maxWidth={projection.width}
        />
        {state.ramApproach && (
          <g transform={`translate(6 ${CITY_PLAQUE.y - 14})`}>
            <path
              d="M-18 -10H11L19 0L11 10H-18Z"
              fill={rgba(Theme.bgDeep)}
              stroke={rgba(Theme.gold)}
              strokeWidth={1.5}
            />
            <path
              d={RAM_ARROWS}
              transform="translate(-7 0) scale(.7)"
              fill="none"
              stroke={rgba(Theme.goldBright)}
              strokeWidth={4}
            />
            <text
              x={6}
              textAnchor="middle"
              dominantBaseline="central"
              fill={rgba(Theme.goldBright)}
              fontSize={19}
              fontFamily="var(--font-wenkai)"
            >
              {state.ramApproach.distance}
            </text>
          </g>
        )}
        {/* 失城倒旗让位给选目标、定位和新受击读数。 */}
        {lost &&
          !state.isCityTarget &&
          !state.isSeatHolding &&
          !state.isSeatLocation &&
          !state.reactionTarget &&
          !state.firePreview &&
          !state.income &&
          !state.defenseReadout &&
          !state.cityChangePreview && (
            <path
              transform={`translate(0 ${CITY_PLAQUE.readoutY})`}
              fill={rgba(Theme.danger)}
              stroke={rgba(Theme.bgDeep)}
              opacity={dim ? 0.65 : 1}
              style={{ transition: "opacity var(--dur-fast) var(--ease-out)" }}
              strokeWidth={2.5}
              strokeLinejoin="round"
              d="M-13 6L12 -8L14 -5L9 -2L14 6L6 6L1 10L-2 4L-11 9Z"
            />
          )}
        <BoardCityBurning
          tileIndex={tile.index}
          width={projection.width}
          marks={state.fireMarks}
          progress={state.fireProgress}
          risk={state.fireRisk}
        />
      </g>
    </>
  );
});

export const BoardCityTargets = memo(function BoardCityTargets({
  layout,
  cities,
  onTileClick,
  ready,
}: {
  layout: BoardLayout;
  cities: readonly CityScene[];
  ready: boolean;
  onTileClick?: (index: number) => void;
}) {
  const { cities: recap, turn } = useContext(CityDamageRecap);
  // 同一回合的倒旗一起淡下，重读、补页或换位不重启高亮。
  const [dimmedTurn, setDimmedTurn] = useState<number>();
  const highlighted = turn !== dimmedTurn && [...recap.values()].some((city) => city.lost);
  useEffect(() => {
    if (!highlighted) return;
    const id = window.setTimeout(() => setDimmedTurn(turn), CITY_STRIKE.readoutMs);
    return () => window.clearTimeout(id);
  }, [highlighted, turn]);
  // WebView 可能把城间空白派给邻近按钮。按下必须在当前可见触区，抬指不能借用新阶段的动作。
  const selecting = cities.some(
    ({ state }) => state.isCityTarget && state.capitalCandidateOrder === null,
  );
  const press = useCityPress(onTileClick, selecting);
  return (
    <g id="bv-tiles">
      {ready &&
        layout.projection &&
        cities.map(
          ({ tile, state }) =>
            state.ramApproach && (
              <RamRoad
                key={tile.index}
                layout={layout}
                from={state.ramApproach.from}
                to={tile.index}
              />
            ),
        )}
      {cities.map((city) => {
        const lost = recap.get(city.tile.index)?.lost === true;
        return (
          <CityTarget
            key={city.tile.index}
            city={city}
            layout={layout}
            ready={ready}
            selecting={selecting}
            press={press}
            lost={lost}
            dim={lost && !highlighted}
          />
        );
      })}
    </g>
  );
});

function useCityPress(onTileClick: ((index: number) => void) | undefined, selecting: boolean) {
  const down = useRef<{ city: SVGGElement; action: typeof onTileClick; box: DOMRect } | null>(null);
  const press = useTapOrLongPress<SVGGElement>({
    // 暂停操作或切换快查与出牌选城时撤销按压。
    scope: onTileClick === undefined ? "inactive" : selecting ? "select-city" : "quick-look",
    onTap(city) {
      down.current = null;
      onTileClick?.(Number(city.dataset.tile));
    },
  });
  // 触区共用同一套手势。交给城格的函数保持不变，按下与抬手各读当时已提交的动作。
  const current = useRef({ press, onTileClick, selecting });
  useLayoutEffect(() => {
    current.current = { press, onTileClick, selecting };
  });
  const [events] = useState(() => ({
    ...press,
    onPointerDown(event: PointerEvent<SVGGElement>) {
      if (!event.isPrimary) return;
      const { press, onTileClick } = current.current;
      const city = event.currentTarget;
      const box = city.querySelector(".bv-city-press")!.getBoundingClientRect();
      down.current = null;
      if (!insideCity(event, box)) return;
      down.current = { city, action: onTileClick, box };
      press.onPointerDown(event);
    },
    // 触屏隐式捕获后不会派发离开事件，滑出原城格即取消，末次移动也可能只收到抬手。
    onPointerMove(event: PointerEvent<SVGGElement>) {
      const { press, selecting } = current.current;
      press.onPointerMove(
        event,
        !selecting || (down.current !== null && insideCity(event, down.current.box)),
      );
    },
    onPointerUp(event: PointerEvent<SVGGElement>) {
      const { press, selecting } = current.current;
      if (selecting && down.current && !insideCity(event, down.current.box))
        press.onPointerMove(event, false);
      else press.onPointerUp(event);
    },
    onClick(event: MouseEvent<SVGGElement>) {
      const { press, onTileClick } = current.current;
      const start = down.current;
      // 读屏直接激活，没有前置手势。
      if (
        event.detail === 0 ||
        (start?.city === event.currentTarget && start.action === onTileClick)
      )
        press.onClick(event);
    },
    onKeyDown(event: KeyboardEvent<SVGGElement>) {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      if (!event.repeat) current.current.onTileClick?.(Number(event.currentTarget.dataset.tile));
    },
  }));
  return onTileClick && events;
}

const CityTarget = memo(function CityTarget({
  city,
  layout,
  ready,
  selecting,
  press,
  lost,
  dim,
}: {
  city: CityScene;
  layout: BoardLayout;
  ready: boolean;
  selecting: boolean;
  press: ReturnType<typeof useCityPress>;
  lost: boolean;
  dim: boolean;
}) {
  const { tile, state } = city;
  const { centers, projection } = layout;
  const hit = projection?.targets[tile.index];
  const grouped = projection?.groups.some((group) => group.tiles.includes(tile.index));
  const click = grouped ? undefined : press;
  const description = cityAccessibleDescription(city);
  return (
    <g
      className={
        state.isCityTarget ? "bv-tile bv-city-target bv-selectable" : "bv-tile bv-city-target"
      }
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
      aria-label={tile.name}
      aria-description={lost ? `${description}，本回合前失城` : description}
      aria-pressed={click && state.isCityTarget ? state.isCityPicked : undefined}
      tabIndex={click ? 0 : undefined}
      {...click}
      transform={cityTransform(centers[tile.index])}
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
      {selecting && click && (
        <g
          className="bv-city-touch"
          aria-hidden="true"
          pointerEvents="none"
          transform="translate(0 -28)"
        >
          <circle r={37} fill="none" stroke={rgba(Theme.gold)} strokeWidth={6} />
          <circle
            r={37}
            fill={rgba(Theme.cardGold, 0.25)}
            stroke={rgba(Theme.cityArt.burning.ink)}
            strokeWidth={2}
          />
          <circle
            r={9}
            fill={rgba(Theme.goldBright, 0.7)}
            stroke={rgba(Theme.cityArt.burning.ink)}
            strokeWidth={1.5}
          />
        </g>
      )}
      {ready && projection ? (
        <g
          aria-hidden="true"
          pointerEvents="none"
          data-level={state.level === null ? undefined : state.level}
        >
          <CityLevelFlash tileIndex={tile.index} />
          <CityReadout city={city} projection={projection.plaque} lost={lost} dim={dim} />
        </g>
      ) : null}
    </g>
  );
});
