import { useId } from "react";
import { Theme, rgba } from "@dafung/core/engine/theme";
import { levelStoneCenter } from "./CityPlinth";

const colors = Theme.cityArt.capitalFlag;
const FLAG_TOP = -36;
const FLAG_FOOT = 1.5;

function FlagTimber({ d, width }: { d: string; width: number }) {
  return (
    <g fill="none">
      <path d={d} stroke={rgba(colors.timberDark)} strokeWidth={width} />
      <path d={d} stroke={rgba(colors.timberLight)} strokeWidth={width * 0.47} />
    </g>
  );
}

/** 金色燕尾旗插在最右一块立石的顶面。 */
export function CapitalFlag({ level }: { level: number | null }) {
  const cloth = useId();
  if (level === null) throw new Error("都城缺少城池等级");
  const poleX = levelStoneCenter(level, level - 1) + 2;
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
