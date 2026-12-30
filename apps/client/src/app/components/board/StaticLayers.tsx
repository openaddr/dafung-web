import { memo, useId } from "react";
import { Theme, rgba } from "@dafung/core/engine/theme";
import { BOARD_ASPECT_RATIO, type CityCenters } from "./board-viewport";
import { CITY_ART_BOX, cityOpacity, cityTransform, type CityScene } from "./city-scene";

const Roads = memo(function Roads({ centers }: { centers: CityCenters }) {
  const { roadEdge, road, roadArrow } = Theme.cityArt;
  const points = centers.map(({ x, y }) => `${x},${y}`).join(" ");
  return (
    <g fill="none" strokeLinecap="round" strokeLinejoin="round">
      <polygon points={points} stroke={rgba(roadEdge)} strokeWidth={34} />
      <polygon points={points} stroke={rgba(road)} strokeWidth={25} />
      <g stroke={rgba(roadArrow)} strokeWidth={5}>
        {centers.map((a, index) => {
          const b = centers[(index + 1) % centers.length];
          const angle = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;
          // 箭头指向下一城，环首段用双箭头。
          return (
            <path
              key={index}
              transform={`translate(${(a.x + b.x) / 2} ${(a.y + b.y) / 2}) rotate(${angle})`}
              d={index === 0 ? "M-12 -10L0 0L-12 10M1 -10L13 0L1 10" : "M-12 -10L0 0L-12 10"}
            />
          );
        })}
      </g>
    </g>
  );
});

// WebView 换窗时的软件快照会漏掉独立合成的画布。把已经解码的贴图与驿道留在
// 同一张静态 SVG 里。读数、棋子和演出各有自己的图层，更新时不动底板。
export const BoardBackdrop = memo(function BoardBackdrop({
  viewBox,
  centers,
  cities,
  sprites,
}: {
  viewBox: string;
  centers: CityCenters;
  cities: readonly CityScene[];
  sprites: readonly (HTMLImageElement | null)[];
}) {
  const focused = cities.some(({ state }) => state.isCityTarget);
  const { x, y, w, h } = CITY_ART_BOX;
  // 一种外观只交一次完整 PNG 地址给 WebView。位置、弱化与点按仍各城独立。
  const prefix = useId();
  const sources = new Map<HTMLImageElement, string>();
  for (const sprite of sprites) {
    if (sprite !== null && !sources.has(sprite))
      sources.set(sprite, `${prefix}-city-${sources.size}`);
  }
  return (
    <svg
      className="bv-city-backdrop"
      aria-hidden="true"
      viewBox={viewBox}
      preserveAspectRatio={BOARD_ASPECT_RATIO}
    >
      <defs>
        {Array.from(sources, ([image, id]) => (
          <image key={id} id={id} x={x} y={y} width={w} height={h} href={image.src} />
        ))}
      </defs>
      <Roads centers={centers} />
      {cities.map((city, index) => {
        const sprite = sprites[index];
        // 易主时新贴图未就绪的城由输入层同拍显示新图稿。
        if (sprite === null) return null;
        return (
          <use
            key={city.tile.index}
            transform={cityTransform(centers[city.tile.index])}
            opacity={cityOpacity(city, focused)}
            href={`#${sources.get(sprite)!}`}
          />
        );
      })}
    </svg>
  );
});
