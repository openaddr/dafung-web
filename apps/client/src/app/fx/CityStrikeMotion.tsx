import { usePrefersReducedMotion } from "@app/hooks/use-media-query";
import { anchorPosition, type CityCenters } from "@app/components/board/board-viewport";
import type { CityStrike } from "./city-strike";
import { BatteringRam } from "./BatteringRam";
import { StoneFlight, StoneImpact } from "./StoneShot";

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

/** 只在已生效的实线拍入场。飞石沿短抛物线落下，冲车在门前放下撞木。 */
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
  if (strike.cardId === "冲车") return <BatteringRam {...approach} nearby={strike.nearby} impact />;
  return <StoneImpact {...approach} />;
}
