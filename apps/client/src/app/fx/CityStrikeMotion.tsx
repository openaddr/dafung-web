import { usePrefersReducedMotion } from "@app/hooks/use-media-query";
import { Fragment } from "react";
import type { Board } from "@dafung/core/engine/board";
import { fireWallSplashTiles } from "@dafung/core/engine/choices";
import { useFxStore } from "./fxStore";
import { FireFront, RoofFlames } from "./FireSweep";
import { fireTravelMs } from "./timings";
import type { CityStrike } from "./city-strike";
import type { CityCenters } from "@app/components/board/board-viewport";
import { siegeApproach } from "./siege-approach";
import { SiegeImpact, SiegeTarget } from "./SiegeImpact";
import { BatteringRam } from "./BatteringRam";
import { StoneFlight } from "./StoneShot";

type MotionProps = {
  board: Board;
  centers: CityCenters;
  target: CityStrike | null;
};

export function CityStrikeMotion(props: MotionProps) {
  const fires = useFxStore((s) => s.roofFlames);
  return (
    <>
      <WeaponMotion {...props} />
      {fires.map(({ id, tile, duration }) => (
        <RoofFlames key={id} at={props.centers[tile]} delay={0} duration={duration} />
      ))}
    </>
  );
}

/** 器物只跟随原牌定格的目标。草选撤掉读数和指向后，落点仍留在同一座城。 */
function WeaponMotion({ board, centers, target }: MotionProps) {
  const beat = useFxStore((s) => s.attack);
  const reduced = usePrefersReducedMotion();
  if (!beat || reduced)
    return target && <SiegeTarget path={siegeApproach(target, centers)} tile={target.tileIndex} />;
  const { strike, duration } = beat;
  if (beat.stage === "flight" || !strike.fireSource) {
    const path = siegeApproach(strike, centers);
    // 每击只在首次实扣时挂载一次，退盾和扣防之间不重置。
    return (
      <>
        {beat.stage === "flight" && target === strike && (
          <SiegeTarget path={path} tile={strike.tileIndex} duration={duration} />
        )}
        {path.weapon === "冲车" ? (
          <BatteringRam path={path} duration={duration} recoil={beat.stage === "hit"} />
        ) : (
          beat.stage === "flight" && <StoneFlight path={path} duration={duration} />
        )}
        {beat.stage === "hit" && (
          <SiegeImpact key={beat.id} path={path} duration={duration} contact={beat.siege!} />
        )}
      </>
    );
  }
  const path = fireWallSplashTiles(board, strike.fireSource.tileIndex);
  const travel = fireTravelMs(duration);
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
        <RoofFlames at={centers[index]} delay={leg * i} duration={duration - travel} />
      )}
    </Fragment>
  ));
}
