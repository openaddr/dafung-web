import { rgba, Theme } from "@dafung/core/engine/theme";
import { useFxStore } from "@app/fx/fxStore";
import { CITY_PLAQUE } from "./city-plaque-geometry";

/** 火纹收在等级上方。余量和倒计时由快查和城格读屏给出。 */
export function CityBurningBadge({ width }: { width: number }) {
  return (
    <g
      transform={`translate(${-width / 2 - 1} ${CITY_PLAQUE.y - 29})`}
      pointerEvents="none"
      aria-hidden="true"
    >
      <path
        d="M9 1C11 9 3 11 6 17Q3 15 3 11C-4 22 5 31 15 27C24 24 23 15 18 10Q18 14 16 15C17 9 14 5 9 1Z"
        fill={rgba(Theme.cityArt.burning.flame)}
        stroke={rgba(Theme.cityArt.burning.ink)}
        strokeWidth={1.6}
        strokeLinejoin="round"
      />
      <path
        d="M12 10C12 17 5 18 7 24C10 30 20 25 17 18L14 21Q16 15 12 10Z"
        fill={rgba(Theme.cityArt.firePlinth)}
      />
    </g>
  );
}

/** 只在到期实际扣防时短显损失，常态火纹静置。 */
export function BoardCityBurning({
  tileIndex,
  width,
  marks,
}: {
  tileIndex: number;
  width: number;
  marks: number;
}) {
  const pulse = useFxStore((state) => state.burningPulses.get(tileIndex));
  return (
    <>
      {marks > 0 && <CityBurningBadge width={width} />}
      {pulse !== undefined && (
        <text
          x={-width / 2 + 10}
          y={CITY_PLAQUE.y - 9}
          dominantBaseline="central"
          textAnchor="middle"
          fontFamily="var(--font-wenkai)"
          fontSize={17}
          fill={rgba(Theme.paper)}
          stroke={rgba(Theme.bgDeep)}
          strokeWidth={2}
          paintOrder="stroke"
        >
          −{pulse.actualDamage}
        </text>
      )}
    </>
  );
}
