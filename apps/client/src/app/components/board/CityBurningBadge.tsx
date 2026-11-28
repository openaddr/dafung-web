import { useId } from "react";
import { CITY_BURN_TURNS } from "@dafung/core/engine/constants";
import { CITY_BURN_DAMAGE } from "@dafung/core/engine/defense";
import { rgba, Theme } from "@dafung/core/engine/theme";
import { useFxStore } from "@app/fx/fxStore";
import { cityBurnTurnsRemaining } from "./city-scene";

const FLAME_PATH =
  "M 0 -14 C 5 -10 3 -4 6 -3 C 7 -4 8 -6 8 -8 C 13 -2 11 5 7 8 C 4 11 -3 12 -7 8 C -13 3 -10 -5 -6 -8 C -6 -4 -4 -3 -3 -2 C -2 -6 0 -10 0 -14 Z";

/** 火焰与防御盾并列，填充表现本次燃烧进度。 */
export function CityBurningBadge({ progress }: { progress: number }) {
  const fillId = useId();
  const turns = cityBurnTurnsRemaining(progress);
  const boundary = turns / CITY_BURN_TURNS;
  const { burnBase, burnFill, burnEdge } = Theme.cityArt;
  return (
    <g transform="translate(-28 54) scale(0.88)" pointerEvents="none" aria-hidden="true">
      <defs>
        <linearGradient id={fillId} x1="0" y1="0" x2="0" y2="1">
          <stop offset={boundary} stopColor={rgba(burnBase)} />
          <stop offset={boundary} stopColor={rgba(burnFill)} />
        </linearGradient>
      </defs>
      <path d={FLAME_PATH} fill={`url(#${fillId})`} stroke={rgba(burnEdge)} strokeWidth={1.2} />
      <text
        y={3}
        dominantBaseline="central"
        textAnchor="middle"
        fontFamily="var(--font-wenkai)"
        fontSize={17}
        fill={rgba(Theme.paper)}
        stroke={rgba(Theme.bgDeep, 0.85)}
        strokeWidth={1.2}
        paintOrder="stroke"
      >
        {turns}
      </text>
    </g>
  );
}

/** 到期演出单独报实际扣防，火焰仍读当前燃烧周期。 */
export function BoardCityBurning({
  tileIndex,
  marks,
  progress,
}: {
  tileIndex: number;
  marks: number;
  progress: number;
}) {
  const pulse = useFxStore((state) => state.burningPulses.get(tileIndex));
  return (
    <>
      {marks > 0 ? <CityBurningBadge progress={progress} /> : null}
      {pulse !== undefined ? (
        <text
          x={-28}
          y={35}
          dominantBaseline="central"
          textAnchor="middle"
          fontFamily="var(--font-wenkai)"
          fontSize={14}
          fill={rgba(Theme.paper)}
          stroke={rgba(Theme.bgDeep)}
          strokeWidth={2}
          paintOrder="stroke"
        >
          -{CITY_BURN_DAMAGE}
        </text>
      ) : null}
    </>
  );
}
