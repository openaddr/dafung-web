import { useId } from "react";
import { Theme, rgba } from "@dafung/core/engine/theme";
import type { CityHighlight } from "./city-scene";

const colors = Theme.cityArt;
const { plinthBase } = colors;

const PLINTH_FRONT = "M-47 2H47V14L42 16H-42L-47 14Z";

function plinthFill(highlight: CityHighlight, surface: "top" | "front") {
  if (highlight === "affected" || highlight === "own") return colors.firePlinth;
  if (highlight === "focus") return colors.focusedPlinth;
  return plinthBase[surface];
}

/** 城楼后方的台基顶面、侧面与落影。 */
export function CityPlinthBack({ highlight }: { highlight: CityHighlight }) {
  return (
    <>
      <ellipse cy={9} rx={60} ry={17} fill={rgba(plinthBase.shadow, plinthBase.shadowOpacity)} />
      <path d="M-52 -3L-43 -9H43L52 -3L47 7H-47Z" fill={rgba(plinthFill(highlight, "top"))} />
      <path d="M-52 -3L-47 7V16L-52 12Z" fill={rgba(plinthBase.leftSide)} />
      <path d="M52 -3L47 7V16L52 12Z" fill={rgba(plinthBase.rightSide)} />
    </>
  );
}

export function CityPlinth({ highlight, picked }: { highlight: CityHighlight; picked: boolean }) {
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
          strokeWidth={picked ? 11 : 8}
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
    </g>
  );
}
