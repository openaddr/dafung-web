import { usePrefersReducedMotion } from "@app/hooks/use-media-query";
import { Fragment } from "react";
import type { Board } from "@dafung/core/engine/board";
import { fireWallSplashTiles } from "@dafung/core/engine/choices";
import { useFxStore } from "./fxStore";
import { FireFront, RoofFlames } from "./FireSweep";
import { fireTravelMs } from "./timings";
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
function CityStrikeApproach({ strike, centers }: { strike: CityStrike; centers: CityCenters }) {
  const approach = gateOf(strike, centers);
  if (strike.cardId === "冲车")
    return <BatteringRam {...approach} nearby={strike.nearby} impact={false} />;
  return <StoneFlight {...approach} nearby={strike.nearby} />;
}

/** 退盾和扣防之间保持同一件，整次命中只落一次。 */
function CityImpact({ strike, centers }: { strike: CityStrike; centers: CityCenters }) {
  const approach = gateOf(strike, centers);
  if (strike.cardId === "冲车") return <BatteringRam {...approach} nearby={strike.nearby} impact />;
  return <StoneImpact {...approach} />;
}

/** 器物只跟随原牌定格的目标。草选撤掉读数和指向后，落点仍留在同一座城。 */
export function CityStrikeMotion({ board, centers }: { board: Board; centers: CityCenters }) {
  const beat = useFxStore((s) => s.attack);
  const reduced = usePrefersReducedMotion();
  if (!beat || reduced) return null;
  const { strike } = beat;
  if (beat.stage === "flight") return <CityStrikeApproach strike={strike} centers={centers} />;
  if (!strike.fireSource) return <CityImpact key={beat.id} strike={strike} centers={centers} />;
  const path = fireWallSplashTiles(board, strike.fireSource.tileIndex);
  const travel = fireTravelMs(beat.duration);
  const leg = travel / (path.length - 1);
  return path.map(({ index }, i) => (
    <Fragment key={`${beat.id}-${index}`}>
      {i > 0 && (
        <FireFront
          from={centers[path[i - 1].index]}
          to={centers[index]}
          delay={(i - 1) * leg}
          duration={leg}
        />
      )}
      {beat.tiles.includes(index) && (
        <RoofFlames at={centers[index]} delay={leg * i} duration={beat.duration - travel} />
      )}
    </Fragment>
  ));
}
