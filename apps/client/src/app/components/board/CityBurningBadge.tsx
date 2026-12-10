import { useId } from "react";
import { CITY_BURN_TURNS } from "@dafung/core/engine/constants";
import { rgba, Theme } from "@dafung/core/engine/theme";
import { useFxStore } from "@app/fx/fxStore";
import { CITY_PLAQUE, CITY_READOUT_FONT, cityBurningBadgePosition } from "./city-plaque-geometry";
import { cityBurnTurnsRemaining } from "./city-scene";

const FLAME_PATH = "M 0 -13 C -3 -7 -10 0 -2 6 C 6 10 11 -1 5 -5 C 6 0 -1 -3 0 -13 Z";

/** 火焰位于城匾左侧，填充表现本次燃烧进度。 */
export function CityBurningBadge({ name, progress }: { name: string; progress: number }) {
  const fillId = useId();
  const turns = cityBurnTurnsRemaining(progress);
  const boundary = turns / CITY_BURN_TURNS;
  const { flame, ink } = Theme.cityArt.burning;
  const fill = progress === 0 ? rgba(flame) : `url(#${fillId})`;
  const { x, y } = cityBurningBadgePosition(name);
  return (
    <g transform={`translate(${x} ${y})`} pointerEvents="none" aria-hidden="true">
      <defs>
        <linearGradient id={fillId} x1="0" y1="0" x2="0" y2="1">
          <stop offset={boundary} stopColor={rgba(flame)} />
          <stop offset={boundary} stopColor={rgba(Theme.cityArt.burnFill)} />
        </linearGradient>
      </defs>
      <path d={FLAME_PATH} fill={fill} />
      <text
        {...CITY_READOUT_FONT}
        x={0.5}
        y={1.5}
        dominantBaseline="central"
        textAnchor="middle"
        fontSize={14}
        fill={rgba(ink)}
      >
        {turns}
      </text>
    </g>
  );
}

/** 到期演出单独报实际扣防，火焰仍读当前燃烧周期。 */
export function BoardCityBurning({
  tileIndex,
  name,
  marks,
  progress,
}: {
  tileIndex: number;
  name: string;
  marks: number;
  progress: number;
}) {
  const pulse = useFxStore((state) => state.burningPulses.get(tileIndex));
  return (
    <>
      {marks > 0 ? <CityBurningBadge name={name} progress={progress} /> : null}
      {pulse !== undefined ? (
        <text
          x={cityBurningBadgePosition(name).x}
          y={CITY_PLAQUE.burningPulseY}
          dominantBaseline="central"
          textAnchor="middle"
          fontFamily="var(--font-wenkai)"
          fontSize={14}
          fill={rgba(Theme.paper)}
          stroke={rgba(Theme.bgDeep)}
          strokeWidth={2}
          paintOrder="stroke"
        >
          −{pulse.actualDamage}
        </text>
      ) : null}
    </>
  );
}
