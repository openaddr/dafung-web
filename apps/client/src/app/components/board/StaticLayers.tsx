import { memo } from "react";
import type { Board } from "@dafung/core/engine/board";
import { Theme, rgba } from "@dafung/core/engine/theme";

/** AmbientLayer 共用的都城光晕定义。 */
export function CityDefs() {
  return (
    <defs>
      <radialGradient id="bv-capital-glow-grad">
        <stop offset="0%" stopColor={rgba(Theme.gold)} stopOpacity={0.4} />
        <stop offset="55%" stopColor={rgba(Theme.gold)} stopOpacity={0.2} />
        <stop offset="100%" stopColor={rgba(Theme.gold)} stopOpacity={0} />
      </radialGradient>
    </defs>
  );
}

const ROAD_ARROW_D = "M-12 -10L0 0L-12 10";

/** 两张地图沿真实环路逐段绘制，换图或取景变化时才重建底板。 */
export const RoadsLayer = memo(function RoadsLayer({ board }: { board: Board }) {
  const segments = board.tiles.map(({ index, position: a }) => {
    const to = (index + 1) % board.count;
    const b = board.positionOf(to);
    return {
      index,
      to,
      line: { x1: a.x, y1: a.y, x2: b.x, y2: b.y },
      x: (a.x + b.x) / 2,
      y: (a.y + b.y) / 2,
      angle: (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI,
    };
  });
  const { roadEdge, road, roadArrow } = Theme.cityArt;
  return (
    <g id="bv-roads" strokeLinecap="round" strokeLinejoin="round">
      <g stroke={rgba(roadEdge)} strokeWidth={34}>
        {segments.map(({ index, line }) => (
          <line key={index} {...line} />
        ))}
      </g>
      <g stroke={rgba(road)} strokeWidth={25}>
        {segments.map(({ index, to, line }) => (
          <line key={index} {...line} data-segment={index + "-" + to} />
        ))}
      </g>
      <g fill="none" stroke={rgba(roadArrow)} strokeWidth={5}>
        {segments.map(({ index, x, y, angle }) => (
          <g key={index} transform={`translate(${x} ${y}) rotate(${angle})`}>
            <path d={ROAD_ARROW_D} />
            {index === 0 ? <path d={ROAD_ARROW_D} transform="translate(13 0)" /> : null}
          </g>
        ))}
      </g>
    </g>
  );
});
