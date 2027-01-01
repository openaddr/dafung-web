import type { CSSProperties } from "react";
import { CapitalFlag, capitalFlagBox } from "@app/components/board/CapitalFlag";
import type { BoardLayout } from "@app/components/board/board-viewport";
import {
  CITY_PLAQUE,
  SHIELD_PATH,
  WALL_PATH,
  plaqueBottom,
  plaqueTransform,
} from "@app/components/board/city-plaque-geometry";
import { BurningImpact } from "@app/components/board/CityBurningBadge";
import {
  CITY_ART_BOX,
  TILE_SCALE,
  cityTransform,
  strikeComparison,
  strikeDeductions,
  type CityScene,
} from "@app/components/board/city-scene";
import { CityNamePlaque, type PlaqueTransition } from "@app/components/board/CityNamePlaque";
import { usePrefersReducedMotion } from "@app/hooks/use-media-query";
import type { StrikeFrame, StrikeLoss } from "./city-strike";
import { ImpactShield } from "./SiegeImpact";
import { StrikeSpear } from "./SpearTip";
import { BurningLoss, CityCloseup, CityLevelChange, CitySeal, EastWind } from "./CityCloseup";
import { FireEmbers } from "./FireWall";
import { CityAidMotion } from "./CityAidMotion";
import { CityRewardMarks } from "./CityRewardMarks";
import { CityStrikePlaque } from "./CityStrikePlaque";
import { FxViewport } from "./FxViewport";
import { CITY_STRIKE, siegeWeapon } from "./timings";

const HALF_WIDTH = 52;

function CityGain({
  label,
  gain,
  total,
  still,
}: {
  label: "盾" | "防";
  gain: number;
  total: number;
  still: boolean;
}) {
  const color = label === "盾" ? "text-paper" : "text-money";
  if (still)
    return (
      <span className={color}>
        {label} {total}（+{gain}）
      </span>
    );
  return (
    <span className={`city-gain ${color}`}>
      <span>
        {label} +{gain}
      </span>
      <span>
        {label} {total}
      </span>
    </span>
  );
}

/** 已公布的受击火源仍有描金，只有本席选城需要让出反馈。 */
function selectingCity(state: CityScene["state"]) {
  return (
    state.defenseReadout === "preview" ||
    state.isCityTarget ||
    (state.isCityPicked && state.firePreview === null)
  );
}

/** 逐笔换读数，只有此局部视口在护盾与防御扣减期间更新。 */
export function CityStrikeMark({
  frame,
  loss,
  cities,
  layout,
  focus,
}: {
  frame: StrikeFrame;
  focus: boolean;
  loss: StrikeLoss;
  cities: readonly CityScene[];
  layout: BoardLayout;
}) {
  const reduced = usePrefersReducedMotion();
  const { strike, stage } = frame;
  const city = cities[strike.tileIndex];
  const damage = loss.shieldLoss + loss.defenseLoss;
  if (selectingCity(city.state) || (stage === "shield" && loss.shieldLoss === 0)) return null;
  const hit = damage > 0 || loss.origin === "fireBlast" || loss.protected;
  if (hit && city.state.defenseReadout === null) return null;
  if (loss.origin === "burning" && !city.state.burningDue) return null;
  if (!layout.projection) return null;
  const { plaque } = layout.projection;
  const center = layout.centers[strike.tileIndex];
  const { x, y } = center;
  const still = reduced || frame.aligned === true;
  // 分两拍时只从原火纹起一次。释放过的标记不挂到下一座城的特写上。
  const tick =
    loss.origin === "burning" &&
    (stage === "shield" || stage === "target" || (stage === "defense" && loss.shieldLoss === 0));
  const top = tick ? CITY_PLAQUE.y - 36 * plaque.scale : -3;
  const capital = loss.beforeLevel !== undefined && loss.impact === "capitalBreached";
  const shade =
    focus &&
    !still &&
    capital &&
    (stage === "defense" || stage === "capitalBreach" || stage === "retained")
      ? layout.fit
      : null;
  const retained = capital && (stage === "retained" || stage === "paid");
  const takeover =
    loss.takeover !== null && (stage === "vacated" || stage === "taken" || stage === "paid");
  const closeup = takeover ? "fx-city-takeover" : retained ? "fx-city-capital" : null;
  const comparison = strikeComparison(city.state, closeup !== null);
  const lastHit =
    stage === "defense" &&
    loss.takeover &&
    loss.origin !== "burning" &&
    loss.sourceSeat !== null &&
    !comparison?.showsActor
      ? strike.guohao
      : undefined;
  const scale = TILE_SCALE;
  const width =
    Math.max(HALF_WIDTH, (plaque.width / 2 + (strike.cardId === "修缮" ? 9 : 3)) * plaque.scale) *
    scale;
  const improveMs = CITY_STRIKE.improve(strike.cardId);
  let transition: PlaqueTransition | undefined;
  if (loss.origin === "upgrade") {
    transition = {
      kind: "upgrade",
      level: loss.beforeLevel,
      defense: loss.beforeDefense,
      shield: loss.beforeShield,
      duration: CITY_STRIKE.levelMs,
    };
  } else if (stage === "fortify" || stage === "expired" || stage === "shield") {
    transition = {
      kind: "shield",
      shield: loss.beforeShield,
      duration: stage === "fortify" ? improveMs : CITY_STRIKE.barMs,
    };
  } else if (loss.beforeLevel !== undefined && (stage === "defense" || stage === "restore")) {
    transition = {
      kind: strike.cardId === "修缮" ? "mend" : "defense",
      defense: loss.beforeDefense,
      shield: loss.shield,
      duration: stage === "restore" && strike.cardId !== null ? improveMs : CITY_STRIKE.barMs,
    };
  }
  const style = {
    "--city-feedback": `${CITY_STRIKE.feedbackMs}ms`,
    "--city-hit": `${CITY_STRIKE.barMs}ms`,
    "--city-level": `${CITY_STRIKE.levelMs}ms`,
    "--city-improve": `${improveMs}ms`,
    "--city-vacate": `${CITY_STRIKE.vacateMs}ms`,
  } as CSSProperties;
  return (
    <>
      {shade && (
        <div
          className="fx-capital-shade"
          style={{
            ...style,
            left: x,
            top: y,
            width: shade.w * 0.72,
            height: shade.h * 1.5,
            ["--capital-radius" as string]: `${(CITY_ART_BOX.w * TILE_SCALE) / 2}px`,
          }}
        />
      )}
      {/* 保旗时沿用城墙旁的旗脚，金旗移到同城圆棋前。 */}
      {retained && (
        <FxViewport
          box={capitalFlagBox(center)}
          className="fx-capital-retained"
          style={still || !focus ? { animation: "none" } : style}
        >
          <g transform={cityTransform(center)}>
            <CapitalFlag tier={city.tier} occupantCount={city.state.occupantCount} />
          </g>
        </FxViewport>
      )}
      {!still && stage !== "paid" && (
        <FxViewport
          key={stage}
          className={stage === "rebuilt" ? "fx-city-plaque fx-city-rebuilt" : "fx-city-plaque"}
          style={style}
          box={{
            x: x - width,
            y: y + top * scale,
            width: width * 2,
            height: (plaqueBottom(plaque.scale) - top) * scale,
          }}
        >
          <g transform={`translate(${x} ${y}) scale(${scale})`}>
            <g transform={plaqueTransform(plaque.scale)}>
              {tick && <BurningImpact width={plaque.width} />}
              <CityNamePlaque
                state={city.state}
                name={city.tile.name}
                maxWidth={plaque.width}
                highlight={city.state.firePreview}
                transition={transition}
                departingLevel={stage === "lowered" ? loss.beforeLevel : undefined}
              />
            </g>
          </g>
        </FxViewport>
      )}
      {!still && <CityAidMotion frame={frame} centers={layout.centers} plaque={plaque} />}
      {!still && (stage === "shield" || stage === "defense") && loss.origin === "fireBlast" && (
        <FireEmbers {...center} />
      )}
      {/* 交接另起节点，撤掉实扣的引线和动画。退印与接城共用此节点。 */}
      <div
        key={closeup ? "closeup" : "delta"}
        className={closeup ? `fx-city-delta fx-city-closeup ${closeup}` : "fx-city-delta"}
        data-stage={closeup ? stage : undefined}
        data-aligned={still || undefined}
        data-hit={hit || undefined}
        data-strike-tile={strike.tileIndex}
        style={style}
      >
        {comparison && (
          <span className="city-prior-hit text-paper-dim">
            <span data-saved={comparison.saved || undefined}>{comparison.before}</span>
            {comparison.after}
          </span>
        )}
        {closeup ? (
          <CityCloseup stage={stage} loss={loss} state={city.state} />
        ) : (
          <>
            {/* 出牌席随原牌亮出。替他人补防或熄火时，回执上的印归受益城主。 */}
            {(loss.origin === "restore" || loss.origin === "purify") &&
              strike.seat !== loss.owner && (
                <CitySeal guohao={loss.ownerGuohao} color={loss.ownerColorIndex} />
              )}
            {loss.origin === "fortify" && (
              <CityGain
                still={still}
                label="盾"
                gain={loss.shield - loss.beforeShield}
                total={loss.shield}
              />
            )}
            {loss.origin === "expired" && (
              <span className="text-paper">盾到期 −{loss.beforeShield - loss.shield}</span>
            )}
            {loss.origin === "purify" && <span className="text-paper">熄火</span>}
            {/* 末击随实扣，接城随新印。旧火已经带有施火者的印。 */}
            {lastHit && <span className="text-paper">{lastHit}→</span>}
            {loss.origin === "burning" ? (
              <BurningLoss state={city.state} />
            ) : (
              hit &&
              strikeDeductions(city.state).map(({ shield, value }) => (
                <span
                  key={shield ? "shield" : "wall"}
                  className={shield ? "city-fire-shield" : "city-damage-total"}
                >
                  {shield && siegeWeapon(strike.cardId) ? (
                    <svg width="1.1em" height="1.1em" viewBox="-90 -90 180 180" aria-hidden="true">
                      <ImpactShield broken={loss.shield === 0} />
                    </svg>
                  ) : (
                    <svg width="0.85em" height="1em" viewBox="0 0 16 18" aria-hidden="true">
                      <path d={shield ? SHIELD_PATH : WALL_PATH} fill="currentColor" />
                    </svg>
                  )}
                  {value}
                </span>
              ))
            )}
            <StrikeSpear state={city.state} />
            {city.state.trendBonus !== undefined && <EastWind bonus={city.state.trendBonus} />}
            {loss.restored > 0 &&
              (loss.origin === "restore" &&
              (strike.cardId === "修缮" || strike.cardId === "增援") ? (
                <CityGain still={still} label="防" gain={loss.restored} total={loss.defense} />
              ) : (
                <span className="text-money">防 +{loss.restored}</span>
              ))}
            {loss.rankingCleared && <span className="text-paper">伤害榜已清空</span>}
            {loss.origin === "upgrade" && <CityLevelChange loss={loss} stage={stage} />}
          </>
        )}
        {stage === "paid" && <CityRewardMarks rewards={loss.rewards} capital={retained} />}
      </div>
      {hit && (
        <CityStrikePlaque
          center={center}
          plaque={plaque}
          state={city.state}
          lastHit={lastHit}
          loss={loss}
          stage={stage}
        />
      )}
    </>
  );
}
