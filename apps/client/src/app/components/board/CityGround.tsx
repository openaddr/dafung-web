import { useId } from "react";
import { Theme, rgba } from "@dafung/core/engine/theme";
import { CITY_ART_CELL, CITY_GROUND_Y, cityBuildingBox } from "./city-art";
import { cityHighlight, type CityScene } from "./city-scene";

type GroundProps = Pick<CityScene, "tier" | "state">;
const colors = Theme.cityArt;

// 在 240 × 176 原图上沿屋脊、飞檐和城墙外沿走笔。与城楼用同一缩放和落点。
const contour = {
  县: "M20 165L26 107H73V103L57 84Q79 86 88 68Q120 73 152 68Q161 86 183 84L167 103V107H214L220 165Z",
  郡: "M14 165L31 95V76L19 56Q39 58 46 41Q66 45 86 41Q93 58 113 56L101 76V90H139V76L127 56Q147 58 154 41Q174 45 194 41Q201 58 221 56L209 76V95L226 165Z",
  名: "M6 170V133L0 116Q20 116 26 100H64V96L49 79Q80 79 92 55Q120 61 148 55Q160 79 191 79L176 96V100H214Q220 116 240 116L234 133V170L120 174Z",
} satisfies Record<CityScene["tier"], string>;

/** 选城时只描轮廓。未选目标和免伤城用虚线，波及己城时与城匾同用双色纹。 */
export function CityOutline({ tier, state }: GroundProps) {
  const highlight = cityHighlight(state);
  const picked = state.isCityPicked && state.capitalCandidateOrder === null;
  const target = state.isCityTarget && state.capitalCandidateOrder === null;
  if (highlight === null && !state.isActive && !target && !picked) return null;

  const { x, y, width } = cityBuildingBox({ tier, ownerColorIndex: state.ownerColorIndex });
  const focus = highlight === "focus" && !picked && !target;
  const fire = highlight === "affected" || highlight === "own";
  const range = highlight === "range";
  const dashed = range || (target && !picked && !fire);
  const edge = focus
    ? colors.focusEdge
    : fire || range
      ? colors.fireEdge
      : colors.capitalFlag.clothEdge;
  const ink = focus ? colors.focusLight : fire || range ? colors.fireLight : Theme.goldBright;
  return (
    <g
      transform={`translate(${x} ${y}) scale(${width / CITY_ART_CELL.width})`}
      fill="none"
      strokeLinejoin="round"
      strokeDasharray={dashed ? "14 9" : undefined}
    >
      <path d={contour[tier]} stroke={rgba(edge)} strokeWidth={picked ? 13 : 10} />
      <path d={contour[tier]} stroke={rgba(ink)} strokeWidth={picked ? 8 : 6} />
      {highlight === "own" && (
        <path
          d={contour[tier]}
          stroke={rgba(colors.friendlyFireDark)}
          strokeDasharray="8 9"
          strokeWidth={6}
        />
      )}
    </g>
  );
}

export function CityGround({ tier, state }: GroundProps) {
  const shadow = useId();
  const { width } = cityBuildingBox({ tier, ownerColorIndex: state.ownerColorIndex });
  return (
    <>
      <defs>
        <radialGradient id={shadow}>
          <stop offset={0} stopColor={rgba(colors.groundShadow)} stopOpacity={0.46} />
          <stop offset={0.64} stopColor={rgba(colors.groundShadow)} stopOpacity={0.29} />
          <stop offset={1} stopColor={rgba(colors.groundShadow)} stopOpacity={0} />
        </radialGradient>
      </defs>
      <ellipse cy={CITY_GROUND_Y - 1} rx={width / 2} ry={width / 14} fill={`url(#${shadow})`} />
      <CityOutline tier={tier} state={state} />
    </>
  );
}
