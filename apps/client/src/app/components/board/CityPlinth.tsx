import { useId } from "react";
import { MAX_CITY_LEVEL } from "@dafung/core/engine/constants";
import { Theme, rgba } from "@dafung/core/engine/theme";
import type { CityHighlight, TileVisualState } from "./city-scene";

const colors = Theme.cityArt;
const { plinthBase, levelStone } = colors;

const PLINTH_FRONT = "M-47 2H47V14L42 16H-42L-47 14Z";
const STONE_WIDTH = 14;
const STONE_SPACING = 22;

interface CityPlinthProps {
  state: TileVisualState;
  highlight: CityHighlight;
}

export function levelStoneCenter(level: number, index: number, capital: boolean) {
  // 普通城居中。都城从右端的旗座向左添石，升降级时旗脚不在楼面上横移。
  const right = ((capital ? MAX_CITY_LEVEL : level) - 1) / 2;
  return (right - (level - 1 - index)) * STONE_SPACING;
}

function plinthFill(highlight: CityHighlight, surface: "top" | "front") {
  if (highlight === "affected" || highlight === "own") return colors.firePlinth;
  if (highlight === "focus") return colors.focusedPlinth;
  return plinthBase[surface];
}

/** 城楼后方的台基顶面、侧面与落影。 */
export function CityPlinthBack({ highlight }: CityPlinthProps) {
  return (
    <>
      <ellipse cy={9} rx={60} ry={17} fill={rgba(plinthBase.shadow, plinthBase.shadowOpacity)} />
      <path d="M-52 -3L-43 -9H43L52 -3L47 7H-47Z" fill={rgba(plinthFill(highlight, "top"))} />
      <path d="M-52 -3L-47 7V16L-52 12Z" fill={rgba(plinthBase.leftSide)} />
      <path d="M52 -3L47 7V16L52 12Z" fill={rgba(plinthBase.rightSide)} />
    </>
  );
}

function LevelStones({ level, capital }: { level: number; capital: boolean }) {
  const face = useId();
  return (
    <>
      <defs>
        <linearGradient id={face} gradientUnits="userSpaceOnUse" x1={0} y1={3} x2={0} y2={15}>
          <stop offset={0} stopColor={rgba(levelStone.faceTop)} />
          <stop offset={1} stopColor={rgba(levelStone.faceBottom)} />
        </linearGradient>
      </defs>
      {Array.from({ length: level }, (_, index) => {
        const x = levelStoneCenter(level, index, capital) - STONE_WIDTH / 2;
        return (
          <g key={index} data-level-stone={index + 1} transform={`translate(${x} 0)`}>
            <rect
              x={-0.9}
              y={2}
              width={STONE_WIDTH + 3.4}
              height={13.5}
              fill={rgba(levelStone.recess)}
            />
            <path
              d={`M0 3L2 .5H${STONE_WIDTH + 2}L${STONE_WIDTH} 3Z`}
              fill={rgba(levelStone.top)}
            />
            <path
              d={`M${STONE_WIDTH} 3L${STONE_WIDTH + 2} .5V12.6L${STONE_WIDTH} 15Z`}
              fill={rgba(levelStone.side)}
            />
            <rect y={3} width={STONE_WIDTH} height={12} fill={`url(#${face})`} />
          </g>
        );
      })}
    </>
  );
}

export function CityPlinth({ state, highlight }: CityPlinthProps) {
  const pattern = useId();
  const own = highlight === "own";
  const fire = own || highlight === "affected";
  const edge = highlight === "focus" ? colors.focusedPlinthEdge : colors.firePlinthEdge;
  return (
    <g>
      {own && (
        <defs>
          <pattern
            id={pattern}
            width={13}
            height={13}
            patternUnits="userSpaceOnUse"
            patternTransform="rotate(35)"
          >
            <rect width={13} height={13} fill={rgba(colors.friendlyFireLight)} />
            <rect width={5} height={13} fill={rgba(colors.friendlyFireDark)} />
          </pattern>
        </defs>
      )}
      {fire && (
        <path
          d={PLINTH_FRONT}
          fill="none"
          stroke={rgba(colors.firePlinthHalo)}
          strokeWidth={state.isCityPicked ? 11 : 8}
        />
      )}
      <path
        d={PLINTH_FRONT}
        fill={own ? `url(#${pattern})` : rgba(plinthFill(highlight, "front"))}
        stroke={highlight === null ? undefined : rgba(edge)}
        strokeWidth={4}
        strokeDasharray={highlight === "range" ? "7 5" : undefined}
      />
      <path d="M-49 1H49L46 3H-46Z" fill={rgba(plinthBase.upperRim)} />
      <path d="M-47 14H47L42 16H-42Z" fill={rgba(plinthBase.lowerRim)} />
      {state.level !== null && (
        <g opacity={0.35}>
          <LevelStones level={state.level} capital={state.isCapital} />
        </g>
      )}
    </g>
  );
}
