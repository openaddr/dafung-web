import type { CSSProperties } from "react";
import { playerSealPaint, rgba } from "@dafung/core/engine/theme";
import { CapitalFlag, capitalFlagBox } from "@app/components/board/CapitalFlag";
import type { BoardLayout } from "@app/components/board/board-viewport";
import { CITY_PLAQUE } from "@app/components/board/city-plaque-geometry";
import {
  CITY_ART_BOX,
  TILE_SCALE,
  cityTransform,
  type CityScene,
} from "@app/components/board/city-scene";
import { CityNamePlaque, type PlaqueTransition } from "@app/components/board/CityNamePlaque";
import { CityPlinth } from "@app/components/board/CityPlinth";
import { Building } from "@app/components/board/tile-building";
import { usePrefersReducedMotion } from "@app/hooks/use-media-query";
import type { StrikeFrame, StrikeLoss } from "./city-strike";
import { CapitalLoss, CityCloseup, CityLevelChange } from "./CityCloseup";
import { CityImpact } from "./CityStrikeMotion";
import { FxViewport } from "./FxViewport";
import { CITY_STRIKE } from "./timings";
import "./city-strike.css";

const HALF_WIDTH = 52;
const BOTTOM = CITY_PLAQUE.readoutY + 13;

/** 已公布的受击火源仍有描金，只有本席选城需要让出反馈。 */
function selectingCity(state: CityScene["state"]) {
  return state.isCityTarget || (state.isCityPicked && state.firePreview === null);
}

/** 逐笔换读数，只有此局部视口在白、蓝段退让期间更新。 */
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
  if (selectingCity(city.state) || (stage === "shield" && loss.shieldLoss === 0)) return null;
  const center = layout.centers[strike.tileIndex];
  const { x, y } = center;
  const still = reduced || frame.aligned;
  const capital = loss.origin !== "fortify" && loss.impact === "capitalBreached";
  const shade =
    focus &&
    !still &&
    capital &&
    (stage === "defense" || stage === "capitalBreach" || stage === "retained")
      ? layout.fit
      : null;
  const retained = capital && (stage === "retained" || stage === "paid");
  const takeover = stage === "taken" || stage === "paid" ? loss.takeover : null;
  const leaving = loss.takeover !== null && (stage === "defense" || stage === "vacated");
  const owner = retained || leaving ? loss : takeover;
  const seal =
    owner && owner.ownerColorIndex !== null ? playerSealPaint(owner.ownerColorIndex) : null;
  const scale = TILE_SCALE;
  const width = (HALF_WIDTH + (strike.cardId === "修缮" ? 4 : 0)) * scale;
  const improveMs = CITY_STRIKE.improve(strike.cardId);
  const restoreKind =
    strike.cardId === "修缮" ? "mend" : strike.cardId === "增援" ? "reinforce" : "restore";
  const transition: PlaqueTransition | undefined =
    loss.origin === "fortify"
      ? { kind: "fortify", shield: loss.beforeShield, duration: improveMs }
      : stage === "shield" || stage === "defense" || stage === "restore"
        ? {
            kind: stage === "restore" ? restoreKind : "damage",
            defense: loss.beforeDefense,
            shield: stage === "shield" ? loss.beforeShield : loss.shield,
            duration:
              stage === "shield"
                ? CITY_STRIKE.shield(strike.nearby)
                : stage === "restore" && strike.cardId !== null
                  ? improveMs
                  : CITY_STRIKE.stoneMs,
          }
        : undefined;
  const style = {
    "--city-feedback": `${CITY_STRIKE.feedbackMs}ms`,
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
      {/* 与立石上的原旗同图同锚，保旗拍提到同城圆棋前，旗脚不动。 */}
      {capital && shade && stage === "retained" && (
        <FxViewport box={capitalFlagBox(center)} className="fx-capital-retained" style={style}>
          <g transform={cityTransform(center)}>
            <CapitalFlag level={loss.level} />
          </g>
        </FxViewport>
      )}
      {!still && stage === "vacated" && (
        <FxViewport
          className="fx-city-vacated"
          style={{ animationDuration: `${CITY_STRIKE.vacateMs}ms` }}
          box={{
            x: x + CITY_ART_BOX.x * TILE_SCALE,
            y: y + CITY_ART_BOX.y * TILE_SCALE,
            width: CITY_ART_BOX.w * TILE_SCALE,
            height: CITY_ART_BOX.h * TILE_SCALE,
          }}
        >
          <g transform={`translate(${x} ${y}) scale(${TILE_SCALE})`}>
            <Building tier={city.tier} ownerColorIndex={loss.ownerColorIndex} />
          </g>
        </FxViewport>
      )}
      {!still && stage !== "paid" && (
        <FxViewport
          key={stage}
          className="fx-city-plaque"
          style={style}
          box={{ x: x - width, y: y - 3 * scale, width: width * 2, height: (BOTTOM + 3) * scale }}
        >
          <g transform={`translate(${x} ${y}) scale(${scale})`} data-stage={stage}>
            {(stage === "upgrade" || stage === "lowered") && (
              <CityPlinth state={city.state} highlight={null} />
            )}
            <CityNamePlaque
              state={city.state}
              name={city.tile.name}
              highlight={null}
              transition={transition}
            />
          </g>
        </FxViewport>
      )}
      {!still && (stage === "shield" || stage === "defense" || stage === "fortify") && (
        <CityImpact strike={strike} centers={layout.centers} />
      )}
      <div
        key={takeover || retained ? "owner" : "change"}
        className="fx-city-delta"
        data-aligned={still || undefined}
        data-strike-tile={strike.tileIndex}
        data-vacating={stage === "vacated" || undefined}
        style={style}
      >
        {still && takeover && <span className="text-paper-dim">{loss.ownerGuohao}→</span>}
        {owner && (
          <span
            className="font-brush text-paper"
            style={seal ? { backgroundColor: rgba(seal.fill), color: rgba(seal.ink) } : undefined}
          >
            {owner.ownerGuohao === null ? "无主" : owner.ownerGuohao}
          </span>
        )}
        {loss.origin === "fortify" && <span className="text-paper">盾 +{loss.shieldGain}</span>}
        {!takeover && loss.shieldLoss > 0 && <span>盾 −{loss.shieldLoss}</span>}
        {!takeover && stage !== "shield" && loss.defenseLoss > 0 && (
          <span>防 −{loss.defenseLoss}</span>
        )}
        {loss.origin !== "fortify" &&
          (stage === "paid" || stage === "rebuilt" || stage === "lowered") &&
          loss.level < loss.beforeLevel && (
            <span>
              {loss.beforeLevel}→{loss.level}级
            </span>
          )}
        <CapitalLoss stage={stage} loss={loss} />
        {loss.restored > 0 && <span className="text-money">防 +{loss.restored}</span>}
        {loss.rankingCleared && <span className="text-paper">伤害榜已清</span>}
        {loss.origin === "upgrade" && <CityLevelChange loss={loss} stage={stage} />}
      </div>
      {focus && !still && stage !== "shield" && stage !== "paid" && (
        <CityCloseup
          city={city}
          stage={stage}
          loss={loss}
          source={loss.sourceSeat === null ? null : strike.guohao}
          style={style}
        />
      )}
    </>
  );
}
