import { CITY_BURN_TURNS } from "@dafung/core/engine/constants";
import { rgba, Theme } from "@dafung/core/engine/theme";
import { useFxStore } from "@app/fx/fxStore";
import { CITY_PLAQUE } from "./city-plaque-geometry";

const { burning, fireLight, fireHalo } = Theme.cityArt;

/** 焰心从底部逐回合升起，临到期时露出分叉的亮焰。 */
export function FireGlyph({ progress, hot }: { progress?: number; hot?: boolean }) {
  const height = progress === undefined ? 1 : (progress + 1) / CITY_BURN_TURNS;
  return (
    <>
      <path
        d="M9 1C11 9 3 11 6 17Q3 15 3 11C-4 22 5 31 15 27C24 24 23 15 18 10Q18 14 16 15C17 9 14 5 9 1Z"
        fill={rgba(burning.flame)}
        stroke={rgba(burning.ink)}
        strokeWidth={1.6}
        strokeLinejoin="round"
      />
      <path
        d="M11 7C12 15 3 18 6 24C10 30 21 25 17 17L14 21Q16 14 11 7Z"
        transform={`translate(0 ${27 * (1 - height)}) scale(1 ${height})`}
        fill={rgba(hot ? burning.ink : fireLight)}
      />
      {height === 1 && (
        <path d="M4 7L2 2L6 5L7 10Z M16 6L20 2L18 8L16 10Z" fill={rgba(burning.ink)} />
      )}
    </>
  );
}

export function CityBurningBadge({
  width,
  progress,
  hot,
}: {
  width: number;
  progress: number;
  hot?: boolean;
}) {
  return (
    <g
      transform={`translate(${-width / 2 - 1} ${CITY_PLAQUE.y - 29})`}
      pointerEvents="none"
      aria-hidden="true"
    >
      <FireGlyph progress={progress} hot={hot} />
    </g>
  );
}

/** 同批先亮起将要扣防的旧火。实扣只在各城自己的受击拍显示一次。 */
export function BoardCityBurning({
  tileIndex,
  width,
  marks,
  progress,
}: {
  tileIndex: number;
  width: number;
  marks: number;
  progress: number;
}) {
  const pulse = useFxStore((state) => state.burningPulses.has(tileIndex));
  return marks > 0 ? (
    <CityBurningBadge
      width={width}
      progress={progress}
      hot={pulse && progress === CITY_BURN_TURNS - 1}
    />
  ) : null;
}

/** 从城匾左角的原火纹向城内卷入，标记已耗尽时也保留这一拍。 */
export function BurningImpact({ width }: { width: number }) {
  return (
    <g transform={`translate(${-width / 2 - 1} ${CITY_PLAQUE.y - 29})`}>
      <g className="fx-fire-tick">
        <FireGlyph hot />
      </g>
      <path
        className="fx-fire-wick"
        d={`M10 23Q18 11 ${width / 2} 24`}
        pathLength={1}
        fill="none"
        stroke={rgba(fireHalo)}
        strokeWidth={5}
        strokeLinecap="round"
      />
    </g>
  );
}
