import { useId } from "react";
import type { BoardPos } from "@dafung/core/engine/board";
import { Theme, rgba } from "@dafung/core/engine/theme";
import { useFxStore } from "@app/fx/fxStore";
import { FxViewport } from "@app/fx/FxViewport";
import { MARCH } from "@app/fx/timings";
import type { CityCenters } from "./board-viewport";
import { TILE_SCALE, cityTransform, type CityScene } from "./city-scene";
import { levelStoneCenter } from "./CityPlinth";

const colors = Theme.cityArt.capitalFlag;
const FLAG_TOP = -36;
const FLAG_FOOT = 1.5;

/** 常驻旗和退场旗共用图稿盒与旗脚。 */
export function capitalFlagBox({ x, y }: BoardPos) {
  return {
    x: x - 4 * TILE_SCALE,
    y: y - 43 * TILE_SCALE,
    width: 68 * TILE_SCALE,
    height: 48 * TILE_SCALE,
  };
}

export function capitalFlagFoot(level: number) {
  return { x: levelStoneCenter(level, level - 1) + 2, y: FLAG_FOOT };
}

function FlagTimber({ d, width }: { d: string; width: number }) {
  return (
    <g fill="none">
      <path d={d} stroke={rgba(colors.timberDark)} strokeWidth={width} />
      <path d={d} stroke={rgba(colors.timberLight)} strokeWidth={width * 0.47} />
    </g>
  );
}

/** 本席筑印升旗，回都摆旗。其余席位和恢复局面直接在立石锚点静摆。 */
export function BoardCapitalFlags({
  centers,
  cities,
}: {
  centers: CityCenters;
  cities: readonly CityScene[];
}) {
  const founding = useFxStore(({ seals }) =>
    seals.find((seal) => seal.char === "筑" && !seal.aligned),
  );
  const returning = useFxStore(({ marchArrival }) =>
    marchArrival?.stage === "arrived" && marchArrival.ownCapital && !marchArrival.aligned
      ? marchArrival.tileIndex
      : null,
  );
  return cities.map(({ tile, state }) => {
    if (!state.isCapital) return null;
    const center = centers[tile.index];
    const raising = founding?.tileIndex === tile.index;
    return (
      <FxViewport
        key={tile.index}
        className={
          raising ? "bv-capital-raise" : tile.index === returning ? "bv-capital-return" : ""
        }
        box={capitalFlagBox(center)}
        style={{ animationDuration: `${raising ? founding.lingerMs : MARCH.flagMs}ms` }}
      >
        <g transform={cityTransform(center)}>
          <CapitalFlag level={state.level} />
        </g>
      </FxViewport>
    );
  });
}

/** 金色燕尾旗插在最右一块立石的顶面。 */
export function CapitalFlag({ level }: { level: number | null }) {
  const cloth = useId();
  if (level === null) throw new Error("都城缺少城池等级");
  const poleX = capitalFlagFoot(level).x;
  return (
    <g transform={`translate(${poleX} 0)`} strokeLinecap="round" strokeLinejoin="round">
      <defs>
        <linearGradient id={cloth} gradientUnits="userSpaceOnUse" x1={0} y1={0} x2={24} y2={14}>
          <stop offset={0} stopColor={rgba(colors.clothStart)} />
          <stop offset={0.45} stopColor={rgba(colors.clothMiddle)} />
          <stop offset={1} stopColor={rgba(colors.clothEnd)} />
        </linearGradient>
      </defs>
      <ellipse cy={FLAG_FOOT} rx={2.5} ry={0.85} fill={rgba(colors.socket)} />
      <FlagTimber d={`M0 ${FLAG_TOP - 3}V${FLAG_FOOT}`} width={3.5} />
      <path
        transform={`translate(1 ${FLAG_TOP})`}
        d="M0 0Q11 1.8 24 -1.2L17 7L24 15Q11 18 0 17Z"
        fill={`url(#${cloth})`}
        stroke={rgba(colors.clothEdge)}
        strokeWidth={2.2}
      />
      <FlagTimber d={`M-1 ${FLAG_TOP + 2}H2M-1 ${FLAG_TOP + 15}H2`} width={2} />
    </g>
  );
}
