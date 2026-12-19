import { memo, useId } from "react";
import type { BoardPos } from "@dafung/core/engine/board";
import { Theme, rgba } from "@dafung/core/engine/theme";
import { useFxStore } from "@app/fx/fxStore";
import { FxViewport } from "@app/fx/FxViewport";
import { MARCH } from "@app/fx/timings";
import type { CityCenters } from "./board-viewport";
import { TILE_SCALE, cityTransform, type CityScene } from "./city-scene";
import { levelStoneCenter } from "./CityPlinth";

const colors = Theme.cityArt.capitalFlag;
const FLAG_TOP = -54;
const FLAG_FOOT = 1.5;
const FLAG_VIEW = { left: 31, top: FLAG_TOP - 7, right: 70, bottom: 5 };

/** 常驻旗和退场旗共用图稿盒与旗脚。 */
export function capitalFlagBox({ x, y }: BoardPos) {
  return {
    x: x + FLAG_VIEW.left * TILE_SCALE,
    y: y + FLAG_VIEW.top * TILE_SCALE,
    width: (FLAG_VIEW.right - FLAG_VIEW.left) * TILE_SCALE,
    height: (FLAG_VIEW.bottom - FLAG_VIEW.top) * TILE_SCALE,
  };
}

export function capitalFlagFoot(level: number | null) {
  if (level === null) throw new Error("都城缺少城池等级");
  return { x: levelStoneCenter(level, level - 1, true) + 2, y: FLAG_FOOT };
}

/** 建都、回都与倒旗均绕同一块立石，原点相对局部 SVG 的左上角。 */
export function capitalFlagOrigin(level: number | null) {
  const foot = capitalFlagFoot(level);
  return `${(foot.x - FLAG_VIEW.left) * TILE_SCALE}px ${(foot.y - FLAG_VIEW.top) * TILE_SCALE}px`;
}

function FlagTimber({ d, width }: { d: string; width: number }) {
  return (
    <g fill="none">
      <path d={d} stroke={rgba(colors.timberDark)} strokeWidth={width} />
      <path d={d} stroke={rgba(colors.timberLight)} strokeWidth={width * 0.47} />
    </g>
  );
}

/** 按城匹配各席公开的筑印。连续建都时，每面旗都跟随自己的印。 */
export function BoardCapitalFlags({
  centers,
  cities,
}: {
  centers: CityCenters;
  cities: readonly CityScene[];
}) {
  const seals = useFxStore((state) => state.seals);
  const returning = useFxStore(({ marchArrival }) =>
    marchArrival?.stage === "arrived" && marchArrival.ownCapital && !marchArrival.aligned
      ? marchArrival.tileIndex
      : null,
  );
  return cities.map(({ tile, tier, state }) => {
    if (!state.isCapital) return null;
    const center = centers[tile.index];
    const founding = seals.find(
      (seal) => seal.char === "筑" && !seal.aligned && seal.tileIndex === tile.index,
    );
    return (
      <FxViewport
        key={tile.index}
        className={
          founding ? "bv-capital-raise" : tile.index === returning ? "bv-capital-return" : ""
        }
        box={capitalFlagBox(center)}
        style={{
          transformOrigin: capitalFlagOrigin(state.level),
          animationDuration: `${founding ? founding.lingerMs : MARCH.flagMs}ms`,
        }}
      >
        <g transform={cityTransform(center)}>
          <CapitalFlag level={state.level} tier={tier} occupantCount={state.occupantCount} />
        </g>
      </FxViewport>
    );
  });
}

/** 金色燕尾旗插在最右一块立石的顶面。 */
export const CapitalFlag = memo(function CapitalFlag({
  level,
  tier,
  occupantCount,
}: {
  level: number | null;
  tier: CityScene["tier"];
  occupantCount: number;
}) {
  const cloth = useId();
  const foot = capitalFlagFoot(level);
  // 沿台基伸出旗杆，让开奇城双堡与同城圆棋。燕尾收在图稿右界内。
  const poleX = occupantCount > 6 ? 58 : occupantCount > 1 ? 54 : tier === "奇" ? 48 : foot.x;
  const narrow = poleX !== foot.x;
  const scaleX = (FLAG_VIEW.right - 2 - poleX) / 25;
  return (
    <g strokeLinecap="round" strokeLinejoin="round">
      <defs>
        <linearGradient id={cloth} gradientUnits="userSpaceOnUse" x1={0} y1={0} x2={24} y2={14}>
          <stop offset={0} stopColor={rgba(colors.clothStart)} />
          <stop offset={0.45} stopColor={rgba(colors.clothMiddle)} />
          <stop offset={1} stopColor={rgba(colors.clothEnd)} />
        </linearGradient>
      </defs>
      <ellipse cx={foot.x} cy={foot.y} rx={2.5} ry={0.85} fill={rgba(colors.socket)} />
      <FlagTimber d={`M${foot.x} ${foot.y}H${poleX}V${FLAG_TOP - 3}`} width={4.4} />
      <g transform={`translate(${poleX} ${FLAG_TOP})`}>
        <path
          transform={`scale(${scaleX} ${narrow ? 1 : 1.3})`}
          d="M0 0Q11 1.8 24 -1.2L17 7L24 15Q11 18 0 17Z"
          fill={`url(#${cloth})`}
          stroke={rgba(colors.clothEdge)}
          strokeWidth={narrow ? 3.5 : 2.5}
        />
        <FlagTimber d={`M-1 2H2M-1 ${narrow ? 15 : 20}H2`} width={2} />
      </g>
    </g>
  );
});
