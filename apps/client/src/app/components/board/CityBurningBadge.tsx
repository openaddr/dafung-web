import { CITY_BURN_TURNS } from "@dafung/core/engine/constants";
import { rgba, Theme } from "@dafung/core/engine/theme";
import { useFxStore } from "@app/fx/fxStore";
import type { BurningRisk } from "./burning-risk";
import { CITY_PLAQUE } from "./city-plaque-geometry";

const { burning, fireLight, fireHalo } = Theme.cityArt;

function firePosition(width: number) {
  return `translate(${-width / 2 - 1} ${CITY_PLAQUE.y - 29})`;
}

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

// 常规扣防只留原焰。小盾、断墙和闭门贴在火纹右下，不盖焰尖与城匾。
const riskMarks = {
  shield: {
    d: "M9 0L17 3V9Q17 14 9 19Q1 14 1 9V3Z",
    fill: Theme.cityArt.nameplate.shield,
  },
  breach: {
    d: "M0 2H4V6H7L4 12H7L4 18H0Z M18 2H14V6H12L9 10H13L9 18H18Z",
    fill: Theme.cityArt.friendlyFireLight,
  },
  protection: {
    d: "M0 18V9A9 9 0 0 1 18 9V18H14V9A5 5 0 0 0 4 9V18Z M5 11H13V15H5Z",
    fill: Theme.goldBright,
  },
};

export function CityBurningBadge({
  width,
  progress,
  hot,
  risk,
}: {
  width: number;
  progress: number;
  hot?: boolean;
  risk?: BurningRisk;
}) {
  const mark = risk && risk !== "defense" ? riskMarks[risk] : null;
  return (
    <g transform={firePosition(width)} pointerEvents="none" aria-hidden="true">
      <FireGlyph progress={progress} hot={hot} />
      {mark && (
        <path
          transform="translate(16 9)"
          d={mark.d}
          fill={rgba(mark.fill)}
          stroke={rgba(Theme.cityArt.nameplate.empty)}
          strokeWidth={3}
          strokeLinejoin="round"
          paintOrder="stroke"
        />
      )}
    </g>
  );
}

/** 同批先亮起将要扣防的旧火。实扣只在各城自己的受击拍显示一次。 */
export function BoardCityBurning({
  tileIndex,
  width,
  marks,
  progress,
  risk,
}: {
  tileIndex: number;
  width: number;
  marks: number;
  progress: number;
  risk?: BurningRisk;
}) {
  const pulse = useFxStore((state) => state.burningPulses.has(tileIndex));
  return marks > 0 ? (
    <CityBurningBadge
      width={width}
      progress={progress}
      risk={risk}
      hot={pulse && progress === CITY_BURN_TURNS - 1}
    />
  ) : null;
}

/** 从城匾左角的原火纹向城内卷入，标记已耗尽时也保留这一拍。 */
export function BurningImpact({ width }: { width: number }) {
  const gate = width / 2 + 1;
  const trail = `M10 21Q${gate * 0.55} 1 ${gate} 23`;
  return (
    <g transform={firePosition(width)}>
      <g className="fx-fire-tick">
        <FireGlyph hot />
      </g>
      <g fill="none" strokeLinecap="round">
        <path
          className="fx-fire-wick"
          d={trail}
          pathLength={1}
          stroke={rgba(fireHalo)}
          strokeWidth={8}
        />
        <path
          className="fx-fire-wick"
          d={trail}
          pathLength={1}
          stroke={rgba(burning.ink)}
          strokeWidth={3}
        />
      </g>
    </g>
  );
}
