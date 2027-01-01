import { rgba, Theme } from "@dafung/core/engine/theme";
import { useFxStore } from "@app/fx/fxStore";
import type { BoardLayout } from "./board-viewport";
import type { BurningRisk } from "./burning-risk";
import { CITY_PLAQUE } from "./city-plaque-geometry";
import { cityBurnTurnsRemaining, TILE_SCALE, type CityScene } from "./city-scene";

const { burning, fireLight, fireHalo } = Theme.cityArt;
const FIRE_TIPS = "M4 7L2 2L6 5L7 10Z M16 6L20 2L18 8L16 10Z";

/** 火纹随城匾绕匾额上沿缩放。城匾内的图稿已继承缩放，独立焰尖传入投影比例。 */
function firePosition(width: number, scale = 1) {
  return { x: (-width / 2 - 1) * scale, y: CITY_PLAQUE.y - 29 * scale };
}

function fireTransform(width: number) {
  const { x, y } = firePosition(width);
  return `translate(${x} ${y})`;
}

/** 受击和施火者印章只画火焰，倒计时跟城匾留在原地。 */
export function FireGlyph({ turns, hot }: { turns?: number; hot?: boolean }) {
  return (
    <>
      <path
        d="M9 1C11 9 3 11 6 17Q3 15 3 11C-4 22 5 31 15 27C24 24 23 15 18 10Q18 14 16 15C17 9 14 5 9 1Z"
        fill={rgba(turns === 1 ? Theme.cityArt.burnFill : burning.flame)}
        stroke={rgba(burning.ink)}
        strokeWidth={1.6}
        strokeLinejoin="round"
      />
      <path
        d="M11 7C12 15 3 18 6 24C10 30 21 25 17 17L14 21Q16 14 11 7Z"
        fill={rgba(hot ? burning.ink : fireLight)}
      />
      {turns === undefined ? (
        <path d={FIRE_TIPS} fill={rgba(burning.ink)} />
      ) : (
        <text
          x={10.5}
          y={25}
          textAnchor="middle"
          fontFamily="system-ui, sans-serif"
          fontSize={20}
          fontWeight={700}
          fill={rgba(Theme.goldBright)}
          stroke={rgba(Theme.bgDeep)}
          strokeWidth={3}
          strokeLinejoin="round"
          paintOrder="stroke"
        >
          {turns}
        </text>
      )}
    </>
  );
}

// 小盾、断墙和闭门让出焰心数字，右沿仍落在原火纹范围内。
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
  const turns = cityBurnTurnsRemaining(progress);
  const mark = risk && risk !== "defense" ? riskMarks[risk] : null;
  return (
    <g transform={fireTransform(width)} pointerEvents="none" aria-hidden="true">
      <FireGlyph turns={turns} hot={hot && turns === 1} />
      {mark && (
        <path
          transform="translate(18 11) scale(0.89)"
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
    <CityBurningBadge width={width} progress={progress} risk={risk} hot={pulse} />
  ) : null;
}

/** 焰尖在独立的氛围层轻摆，城匾、数字和整盘 SVG 保持静止。 */
export function BoardFireTips({
  cities,
  layout: { centers, projection },
}: {
  cities: readonly CityScene[];
  layout: BoardLayout;
}) {
  const lit = cities.filter(
    ({ state }) => state.fireMarks > 0 && state.capitalCandidateOrder === null,
  );
  if (!projection || lit.length === 0) return null;
  const { width, scale } = projection.plaque;
  const { x, y } = firePosition(width, scale);
  const unit = TILE_SCALE * scale;
  return (
    <div className="bv-ambient" aria-hidden="true">
      {lit.map(({ tile }) => {
        const center = centers[tile.index];
        return (
          <svg
            key={tile.index}
            className="bv-amb-fire-tips"
            style={{ left: center.x + x * TILE_SCALE, top: center.y + y * TILE_SCALE }}
            width={22 * unit}
            height={10 * unit}
            viewBox="0 0 22 10"
          >
            <path d={FIRE_TIPS} fill={rgba(burning.ink)} />
          </svg>
        );
      })}
    </div>
  );
}

/** 从城匾左角的原火纹向城内卷入，标记已耗尽时也保留这一拍。 */
export function BurningImpact({ width }: { width: number }) {
  const gate = width / 2 + 1;
  const trail = `M10 21Q${gate * 0.55} 1 ${gate} 23`;
  return (
    <g transform={fireTransform(width)}>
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
