import type { CSSProperties } from "react";
import { usePrefersReducedMotion } from "@app/hooks/use-media-query";
import { anchorPosition, type CityCenters } from "@app/components/board/board-viewport";
import type { CityStrike } from "./city-strike";
import { pathEffectBox } from "./effect-viewport";
import { FxViewport } from "./FxViewport";
import { BatteringRam } from "./BatteringRam";
import { StoneFlight, StoneImpact } from "./StoneShot";
import { CITY_STRIKE } from "./timings";

// 只画最后一段。起势和城门受力共用宣布时的方向，同城出手也保留真实棋子偏移。
function gateOf(strike: CityStrike, centers: CityCenters) {
  const from = anchorPosition(centers, strike.from);
  const to = centers[strike.tileIndex];
  const gate = { x: to.x, y: to.y - 60 };
  const dx = gate.x - from.x;
  const dy = gate.y - from.y;
  const distance = Math.hypot(dx, dy);
  return { gate, dx: dx / distance, dy: dy / distance, distance };
}

const STROKE = 7;

/** 只在已生效的实线拍入场。飞石沿短抛物线落下，冲车沿出手方向径直撞向城门。 */
export function CityStrikeApproach({
  strike,
  centers,
}: {
  strike: CityStrike;
  centers: CityCenters;
}) {
  const reduced = usePrefersReducedMotion();
  if (reduced || (strike.cardId !== "投石" && strike.cardId !== "冲车")) return null;
  const approach = gateOf(strike, centers);
  if (strike.cardId === "冲车")
    return <BatteringRam {...approach} nearby={strike.nearby} impact={false} />;
  return <StoneFlight {...approach} nearby={strike.nearby} />;
}

/** 退盾和扣防之间保持同一件，整次命中只落一次。 */
export function CityImpact({ strike, centers }: { strike: CityStrike; centers: CityCenters }) {
  if (strike.cardId !== "投石" && strike.cardId !== "冲车") return null;
  const approach = gateOf(strike, centers);
  const { gate, dx, dy } = approach;
  const duration = `${CITY_STRIKE.breachMs}ms`;
  if (strike.cardId === "冲车") {
    const shift = 25;
    const style = {
      "--recoil": `${dx * shift}px ${dy * shift}px`,
      animationDuration: duration,
    } as CSSProperties;
    const gateBox = [
      { x: gate.x - 44, y: gate.y - 57 },
      { x: gate.x + 44, y: gate.y + 28 },
    ];
    const displaced = gateBox.map(({ x, y }) => ({ x: x + dx * shift, y: y + dy * shift }));
    return (
      <>
        <FxViewport box={pathEffectBox([...gateBox, ...displaced], STROKE)}>
          <g transform={`translate(${gate.x} ${gate.y})`}>
            <g className="fx-city-gate" style={style}>
              <path
                d="M-44 28V-17Q-44 -57 0 -57T44 -17V28Z"
                strokeLinejoin="round"
                fill="var(--color-match-wood-surface)"
                stroke="var(--color-danger)"
                strokeWidth={STROKE * 2}
              />
              <path
                d="M0 -52V27M-35 -13H35M-35 10H35"
                stroke="var(--color-gold-bright)"
                strokeWidth={STROKE}
              />
            </g>
          </g>
        </FxViewport>
        <BatteringRam {...approach} nearby={strike.nearby} impact />
        <ImpactFlash {...gate} duration={duration} />
      </>
    );
  }
  return <StoneImpact {...approach} />;
}

function ImpactFlash({ x, y, duration }: { x: number; y: number; duration: string }) {
  return (
    <FxViewport box={pathEffectBox([{ x, y }], 132)}>
      <g transform={`translate(${x} ${y})`}>
        <g className="fx-impact-flash" style={{ animationDuration: duration }}>
          <path
            d="M-106 -37L-33 -31L-59 -109L-5 -46L27 -91L23 -29L98 -62L48 -7L116 24L32 19L53 58L0 32L-47 64L-35 13L-108 20L-54 -7Z"
            fill="var(--color-gold-bright)"
            stroke="var(--color-danger)"
            strokeWidth={7}
            strokeLinejoin="round"
          />
          <path
            d="M-64 -20L-12 -14L-30 -59L12 -16L49 -31L26 0L67 13L9 11L-2 26L-13 7L-51 8L-25 -2Z"
            fill="var(--color-paper)"
          />
        </g>
      </g>
    </FxViewport>
  );
}
