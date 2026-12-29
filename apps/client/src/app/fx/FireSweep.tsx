import type { BoardPos } from "@dafung/core/engine/board";
import { rgba, Theme } from "@dafung/core/engine/theme";
import type { CSSProperties } from "react";
import { pathEffectBox } from "./effect-viewport";
import { FxViewport } from "./FxViewport";

const { burning, fireHalo, fireLight, burnFill, friendlyFireLight } = Theme.cityArt;

interface FireBeat {
  delay: number;
  duration: number;
}

// 横向火舌掠过城门之间的驿道。纵向绕过城下防盾值和下一城头顶的实扣。
function frontPath(a: BoardPos, b: BoardPos) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const vertical = Math.abs(dy) > Math.abs(dx);
  const side = vertical ? (a.x < 0 ? 1 : -1) : Math.sign(dx);
  const from = { x: a.x + side * 98, y: a.y - 42 };
  const to = { x: b.x + (vertical ? side : -side) * 98, y: b.y - 42 };
  const edge = vertical ? 222 : 157;
  const p = { x: a.x + side * edge, y: a.y - 4 };
  const q = { x: b.x + (vertical ? side : -side) * edge, y: b.y - 4 };
  const d = `M${from.x} ${from.y} C${p.x} ${p.y} ${q.x} ${q.y} ${to.x} ${to.y}`;
  return { d, box: pathEffectBox([from, p, q, to], 25) };
}

const HEAD = { x: 0, y: 0, width: 166, height: 104 };

export function FireFront({
  from,
  to,
  delay,
  duration,
}: FireBeat & { from: BoardPos; to: BoardPos }) {
  const { d, box } = frontPath(from, to);
  const beat = { animationDelay: `${delay}ms`, animationDuration: `${duration}ms` };
  const flight = { ...beat, offsetPath: `path("${d}")`, transformOrigin: "132px 52px" };
  return (
    <>
      <FxViewport box={box}>
        <g className="fx-fire-trace" fill="none" strokeLinecap="round" style={beat}>
          <path d={d} pathLength={1} stroke={rgba(burning.flame)} strokeWidth={38} />
          <path d={d} pathLength={1} stroke={rgba(fireHalo)} strokeWidth={24} />
          <path d={d} pathLength={1} stroke={rgba(friendlyFireLight)} strokeWidth={10} />
        </g>
      </FxViewport>
      <FxViewport className="fx-fire-front" box={HEAD} style={flight}>
        <g transform="translate(132 52)">
          <path
            d="M-123 -13L-57 -17L-91 -41Q-40 -26 -8 -31C35 -29 40 21 -1 29L-92 40L-62 19Z"
            fill={rgba(burnFill)}
            stroke={rgba(burning.flame)}
            strokeWidth={7}
            strokeLinejoin="round"
          />
          <path
            d="M-99 -9L-17 -16Q3 -37 21 -5Q19 18 -17 20L-68 27L-44 11Z"
            fill={rgba(fireLight)}
          />
          <path d="M-60 -3L-12 -13Q19 -15 10 6L-15 13Z" fill={rgba(burning.ink)} />
        </g>
      </FxViewport>
    </>
  );
}

/** 焰底贴城门。外侧两缕先卷起，明亮的焰心随后收尖，留出上方扣值和下方城匾。 */
export function RoofFlames({ at, delay, duration }: FireBeat & { at: BoardPos }) {
  const style = {
    "--fire-delay": `${delay}ms`,
    "--fire-life": `${duration}ms`,
  } as CSSProperties;
  return (
    <FxViewport box={{ x: at.x - 207, y: at.y - 244, width: 414, height: 257 }} style={style}>
      <g transform={`translate(${at.x} ${at.y - 5}) scale(1.18 1.12)`}>
        <g className="fx-roof-flames">
          <ellipse cx={0} cy={-54} rx={135} ry={64} opacity={0.46} fill={rgba(fireHalo)} />
          <path
            d="M-98 -5Q-134 -30 -120 -108Q-114 -76 -73 -66Q-79 -117 -51 -131Q-62 -99 -37 -84Q-34 -136 27 -158Q1 -120 40 -81Q66 -97 64 -130Q100 -110 91 -63L127 -98Q136 -34 94 -5Z"
            fill={rgba(burnFill)}
            stroke={rgba(burning.flame)}
            strokeWidth={10}
            strokeLinejoin="round"
          />
          <path
            d="M-99 -9Q-111 -32 -108 -70L-68 -42L-54 -92L-29 -65L-3 -115Q38 -81 32 -51L68 -94L73 -38L110 -68Q102 -25 82 -8Z"
            fill={rgba(fireHalo)}
          />
          <g className="fx-fire-heart">
            <path
              d="M-81 -7Q-103 -26 -98 -57Q-82 -33 -63 -37C-38 -56 -74 -81 -40 -98Q-44 -70 -20 -58Q-21 -97 6 -126C-3 -86 43 -85 27 -46Q63 -57 60 -91Q87 -70 72 -36L98 -52Q97 -26 71 -7Z"
              fill={rgba(friendlyFireLight)}
            />
            <path
              d="M-63 -10L-68 -36L-37 -24L-34 -50L-13 -38L6 -84Q37 -50 19 -33L58 -52L45 -13Z"
              fill={rgba(burning.ink)}
            />
          </g>
        </g>
        <g
          className="fx-fire-sparks"
          fill={rgba(friendlyFireLight)}
          stroke={rgba(burning.flame)}
          strokeWidth={5}
          strokeLinejoin="round"
        >
          <path d="M-122 -46L-140 -85L-117 -68Z M-72 -92L-83 -119L-61 -111Z M97 -63L124 -94L118 -68Z" />
          <path d="M-22 -90L-10 -126L-4 -107Z M64 -81L83 -121L79 -93Z" fill={rgba(burning.ink)} />
        </g>
      </g>
    </FxViewport>
  );
}
