import type { CSSProperties } from "react";
import { anchorPosition, type CityCenters } from "@app/components/board/board-viewport";
import { CityBurningBadge } from "@app/components/board/CityBurningBadge";
import { plaqueTransform, type PlaqueProjection } from "@app/components/board/city-plaque-geometry";
import { TILE_SCALE } from "@app/components/board/city-scene";
import type { StrikeFrame } from "./city-strike";
import { pathEffectBox } from "./effect-viewport";
import { FxViewport } from "./FxViewport";
import { cardMotionMs } from "./timings";

const INK = "var(--color-bg-deep)";
const GOLD = "var(--color-gold-bright)";
const IVORY = "var(--color-paper)";
const JADE = "var(--color-pawn-picked-edge)";
const LIGHT = "var(--color-pawn-picked-ring)";
const WOOD = "var(--color-match-wood-rim)";
const STEEL = "var(--color-defense-shield)";
const GATE_Y = -72;

function Fortification() {
  return (
    <>
      <g className="fx-shield-arc" strokeWidth={8} fill="none">
        <path d="M-138 54C-129 -129 129 -129 138 54" stroke={IVORY} />
        <path d="M-148 27C-119 -109 118 -109 148 27" stroke={STEEL} strokeWidth={5} />
      </g>
      <g className="fx-fortify" stroke={INK} strokeWidth={10}>
        <path
          d="M0 -85Q38 -61 81 -62L76 -2Q67 51 0 91Q-67 51 -76 -2L-81 -62Q-38 -61 0 -85Z"
          fill={IVORY}
        />
        <path
          d="M0 -64Q31 -45 60 -44L56 -5Q51 34 0 68Q-51 34 -56 -5L-60 -44Q-31 -45 0 -64Z"
          strokeWidth={6}
          fill={STEEL}
        />
        <path d="M0 -61Q27 -46 57 -42L53 -6Q48 33 0 64Z" fill={INK} stroke="none" opacity={0.58} />
        <path d="M0 -39L25 -6L0 37L-25 -6Z" fill={GOLD} strokeWidth={5} />
        <path d="M0 -26V22L14 -6Z" fill={IVORY} stroke="none" />
        <path d="M-65 -47L-64 -46M65 -47L64 -46M0 73V74" strokeWidth={9} />
      </g>
      <path
        className="fx-shield-light"
        d="M-64 -20L-31 -50L-17 -54L-58 -8Z M-52 3L0 -57L10 -51L-43 16Z"
        fill={IVORY}
        stroke="none"
      />
    </>
  );
}

function Masonry() {
  return (
    <g stroke={INK} strokeWidth={7}>
      {[-1, 1].map((side) => (
        <g key={side} transform={`translate(-14 0) scale(${side} 1)`}>
          <g className="fx-repair-stone">
            <path d="M0 18L17 5H80V47L66 62H0Z" fill={LIGHT} />
            <path d="M0 19H66L78 7M66 19V60" fill="none" strokeWidth={5} />
            <path d="M6 55H59V42L6 49Z" stroke="none" fill={JADE} />
          </g>
        </g>
      ))}
      <g transform="translate(55 -5) scale(0.81)">
        <g className="fx-repair-hammer">
          <path d="M-9 -84H9V31H-9Z" fill={WOOD} />
          <path d="M-1 -74V13" stroke={GOLD} strokeWidth={4} />
          <path d="M-44 -107H47V-63H-44Z" fill={GOLD} />
          <path d="M-45 -113H-25V-57H-45Z M30 -111H47V-59H30Z" fill={IVORY} />
          <path d="M-17 -76H22M-8 -91H1" stroke={WOOD} />
        </g>
      </g>
      <g transform="translate(-18 18)">
        <path className="fx-repair-joint" d="M0 0V40" stroke={IVORY} strokeWidth={10} />
        <path
          className="fx-mortar"
          d="M-22 -8L-95 -32L-47 -9Z M-18 -19L-52 -76L-27 -19Z M7 -22L36 -99L24 -32Z M35 -4L97 -31L50 -3Z"
          strokeWidth={3}
          fill={IVORY}
        />
      </g>
    </g>
  );
}

/** 沿出手棋到城门的方向进城。横向从墙外起步，纵向让开城匾，同城不越过出手棋。 */
function ReliefColumn({ dx, dy }: { dx: number; dy: number }) {
  const span = Math.max(1, Math.hypot(dx / 144, dy / 65));
  const approach = {
    "--aid-from": `${dx / span}px ${dy / span}px`,
  } as CSSProperties;
  return (
    <g className="fx-aid-column" style={approach} stroke={INK} strokeWidth={7}>
      <g transform={`scale(${dx > 0 ? -1 : 1} 1)`}>
        {[-1, 1, 0].map((side) => (
          <g
            key={side}
            transform={`translate(${side * 58 + 10} ${side === 0 ? -7 : 8}) rotate(${side * 14}) scale(${side === 0 ? 1 : 0.73})`}
          >
            <g className="fx-aid-flag">
              <path d="M0 72V-71" strokeWidth={13} />
              <path d="M0 69V-75" stroke={GOLD} strokeWidth={5} />
              <path d="M0 -97L11 -75L0 -67L-11 -75Z" fill={GOLD} strokeWidth={5} />
              <path
                d="M-3 -64C-35 -41 -55 -77 -101 -56L-78 -30L-100 0C-64 -13 -26 23 -3 -3Z"
                fill={side === 0 ? JADE : LIGHT}
              />
              <path
                d="M-61 -32H-22M-42 -51V-12"
                stroke={side === 0 ? IVORY : JADE}
                strokeWidth={11}
              />
            </g>
          </g>
        ))}
      </g>
    </g>
  );
}

function Quench({ plaque, progress }: { plaque: PlaqueProjection; progress: number }) {
  // 借用刚撤下的火纹及其投影，水头先卷走这枚火，再沿城墙向右消散。
  return (
    <>
      <g transform={`scale(${TILE_SCALE})`}>
        <g transform={plaqueTransform(plaque.scale)}>
          <g className="fx-doused">
            <CityBurningBadge width={plaque.width} progress={progress} />
          </g>
        </g>
      </g>
      <g transform={`translate(${(10 - plaque.width / 2) * plaque.scale * TILE_SCALE} -24)`}>
        <path
          className="fx-steam"
          d="M-8 -21Q-46 -55 -23 -76M21 -37Q45 -61 19 -108M46 -16L64 -45"
          fill="none"
          stroke={IVORY}
          strokeWidth={10}
        />
        <g className="fx-quench">
          <path
            d="M-91 5C-26 28 -48 -59 11 -77Q56 -90 70 -50C50 -72 20 -52 28 -38Q58 4 117 -30Q31 63 -91 5Z"
            fill={LIGHT}
            stroke={INK}
            strokeWidth={7}
          />
          <path d="M-52 7C9 6 -38 -59 38 -67C-14 -46 5 20 81 -8Q30 23 -52 7Z" fill={JADE} />
          <path
            d="M-13 -42Q18 -96 60 -60Q34 -73 9 -38Z M68 -59L89 -84L82 -60Z M43 -88L53 -111L59 -93Z"
            fill={IVORY}
            stroke={JADE}
            strokeWidth={4}
          />
        </g>
      </g>
    </>
  );
}

/** 只响应已生效的锦囊。升级、回都修复和盾到期不播放守牌。 */
export function CityAidMotion({
  frame,
  centers,
  plaque,
}: {
  frame: StrikeFrame;
  centers: CityCenters;
  plaque: PlaqueProjection;
}) {
  const { stage, strike } = frame;
  if (strike.cardId === null) return null;
  const art =
    stage === "fortify" || stage === "purify"
      ? stage
      : stage === "restore" && strike.cardId === "修缮"
        ? "mend"
        : stage === "restore" && strike.cardId === "增援"
          ? "reinforce"
          : null;
  if (!art) return null;
  const center = centers[strike.tileIndex];
  const source = anchorPosition(centers, strike.from);
  const style = { "--card-beat": `${cardMotionMs()}ms` } as CSSProperties;
  return (
    <FxViewport box={pathEffectBox([center], 280)} style={style}>
      <g
        transform={`translate(${center.x} ${center.y})`}
        data-card-motion={art}
        data-tile={strike.tileIndex}
      >
        <g className="fx-city-aid" strokeLinecap="round" strokeLinejoin="round">
          {art === "purify" ? (
            <Quench plaque={plaque} progress={frame.loss!.beforeBurning!.progress} />
          ) : (
            <g transform={`translate(0 ${GATE_Y})`}>
              {art === "fortify" ? (
                <Fortification />
              ) : art === "mend" ? (
                <Masonry />
              ) : (
                <ReliefColumn dx={source.x - center.x} dy={source.y - center.y - GATE_Y} />
              )}
            </g>
          )}
        </g>
      </g>
    </FxViewport>
  );
}
