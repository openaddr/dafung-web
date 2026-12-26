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

/** 两城之间的一道火舌。火尾沿来路拉长，转角处由下一段接走，竖向段让开城匾。 */
export function FireFront({
  from,
  to,
  delay,
  duration,
}: FireBeat & { from: BoardPos; to: BoardPos }) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const length = Math.hypot(dx, dy);
  const tilt = (Math.atan2(dy, dx) * 180) / Math.PI;
  const style = {
    "--fire-run": `${length}px`,
    animationDelay: `${delay}ms`,
    animationDuration: `${duration}ms`,
  } as CSSProperties;
  return (
    <FxViewport box={pathEffectBox([from, to], 52)}>
      <g transform={`translate(${from.x} ${from.y}) rotate(${tilt})`}>
        <g className="fx-fire-front" style={style}>
          <g transform={`scale(${Math.min(1, length / 155)} 1)`}>
            <path
              d="M-150 -32 Q-95 1 -70 -19 L-97 -43 Q-67 -40 -34 -30 C20 -42 40 32 -28 34 Q-64 33 -122 17 L-75 13Z"
              fill={rgba(burnFill)}
              stroke={rgba(burning.flame)}
              strokeWidth={6}
              strokeLinejoin="round"
            />
            <path
              d="M-126 -20 Q-64 13 -16 -16 Q22 -13 2 12 Q-25 39 -95 7 L-58 5Z"
              fill={rgba(friendlyFireLight)}
            />
            <path d="M-62 4 Q-36 2 -7 -6 Q5 0 -7 9Z" fill={rgba(burning.ink)} />
          </g>
        </g>
      </g>
    </FxViewport>
  );
}

/** 红焰、金心和飞火各走一条曲线。焰底始终贴在建筑上，留出下方城名和防盾条。 */
export function RoofFlames({ at, delay, duration }: FireBeat & { at: BoardPos }) {
  const style = {
    "--fire-delay": `${delay}ms`,
    "--fire-life": `${duration}ms`,
  } as CSSProperties;
  return (
    <FxViewport box={{ x: at.x - 155, y: at.y - 224, width: 310, height: 240 }} style={style}>
      <g transform={`translate(${at.x} ${at.y - 5})`}>
        <g className="fx-roof-flames">
          <ellipse cx={0} cy={-53} rx={127} ry={74} opacity={0.28} fill={rgba(fireHalo)} />
          <path
            d="M-85 -15Q-139 -47 -112 -130Q-105 -88 -75 -78L-48 -14 M70 -14Q77 -86 107 -102L119 -138Q139 -68 94 -14Z"
            fill={rgba(burnFill)}
            stroke={rgba(burning.flame)}
            strokeWidth={6}
            strokeLinejoin="round"
          />
          <path
            d="M-95 -36Q-116 -52 -110 -92L-84 -52Z M90 -30Q86 -60 115 -96Q116 -48 90 -30Z"
            fill={rgba(friendlyFireLight)}
          />
          <path
            d="M-86 -8 C-127 -36 -77 -73 -106 -106 Q-69 -96 -58 -64 C-27 -97 -67 -129 3 -181 C-13 -122 35 -126 26 -80 Q56 -98 58 -135 C106 -87 60 -65 101 -83 Q128 -35 80 -8 Q0 8 -86 -8Z"
            fill={rgba(burnFill)}
            stroke={rgba(burning.flame)}
            strokeWidth={7}
            strokeLinejoin="round"
          />
          <path
            d="M-76 -8 Q-90 -27 -86 -65 Q-66 -36 -45 -42 C-26 -51 -49 -90 -16 -126 C-16 -75 35 -90 16 -46 Q54 -66 58 -87 Q74 -59 67 -41 L96 -51 Q97 -20 66 -8Z"
            fill={rgba(fireLight)}
          />
          <g className="fx-fire-heart">
            <path
              d="M-62 -6 Q-69 -19 -67 -41 C-12 -9 -43 -69 -6 -100 C-16 -56 34 -57 23 -30 Q48 -33 60 -55 Q70 -20 45 -6Z"
              fill={rgba(friendlyFireLight)}
            />
            <path
              d="M-29 -5 Q-34 -22 -5 -52 Q-4 -30 22 -21 L38 -26 Q34 -8 20 -5Z"
              fill={rgba(burning.ink)}
            />
          </g>
        </g>
        <g className="fx-fire-sparks" strokeLinecap="round" strokeWidth={11}>
          <path d="M-99 -46l-17 -23 M70 -59l15 -33 M-37 -86l8 -24" stroke={rgba(burning.flame)} />
          <path
            d="M-70 -71l-8 -19 M15 -102l15 -22 M91 -34l21 -12"
            stroke={rgba(friendlyFireLight)}
          />
        </g>
      </g>
    </FxViewport>
  );
}
