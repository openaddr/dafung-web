import type { CSSProperties } from "react";
import { playerSealPaint, rgba } from "@dafung/core/engine/theme";
import { CapitalFlag, capitalFlagBox } from "@app/components/board/CapitalFlag";
import type { BoardLayout } from "@app/components/board/board-viewport";
import { plaqueBottom, plaqueTransform } from "@app/components/board/city-plaque-geometry";
import {
  CITY_ART_BOX,
  TILE_SCALE,
  cityTransform,
  type CityScene,
} from "@app/components/board/city-scene";
import { CityNamePlaque, type PlaqueTransition } from "@app/components/board/CityNamePlaque";
import { Building } from "@app/components/board/tile-building";
import { usePrefersReducedMotion } from "@app/hooks/use-media-query";
import type { StrikeFrame, StrikeLoss } from "./city-strike";
import { CapitalLoss, CityCloseup, CityLevelChange } from "./CityCloseup";
import { CityImpact } from "./CityStrikeMotion";
import { FireEmbers } from "./FireWall";
import { CityAidMotion } from "./JinnangMotion";
import { FxViewport } from "./FxViewport";
import { CITY_STRIKE } from "./timings";

const HALF_WIDTH = 52;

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
  if (selectingCity(city.state) || (stage === "shield" && loss.shieldLoss === 0)) return null;
  if (!layout.projection) return null;
  const { plaque } = layout.projection;
  const center = layout.centers[strike.tileIndex];
  const { x, y } = center;
  const still = reduced || frame.aligned;
  const capital = loss.beforeLevel !== undefined && loss.impact === "capitalBreached";
  const shade =
    focus &&
    !still &&
    capital &&
    (stage === "defense" || stage === "capitalBreach" || stage === "retained")
      ? layout.fit
      : null;
  const lowered =
    loss.beforeLevel !== undefined &&
    (stage === "paid" || stage === "rebuilt" || stage === "lowered") &&
    loss.level < loss.beforeLevel;
  const retained = capital && (stage === "retained" || stage === "paid");
  const takeover = stage === "taken" || stage === "paid" ? loss.takeover : null;
  const leaving = loss.takeover !== null && (stage === "defense" || stage === "vacated");
  const owner = retained || leaving ? loss : takeover;
  const seal =
    owner && owner.ownerColorIndex !== null ? playerSealPaint(owner.ownerColorIndex) : null;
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
      {capital && shade && stage === "retained" && (
        <FxViewport box={capitalFlagBox(center)} className="fx-capital-retained" style={style}>
          <g transform={cityTransform(center)}>
            <CapitalFlag tier={city.tier} occupantCount={city.state.occupantCount} />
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
          box={{
            x: x - width,
            y: y - 3 * scale,
            width: width * 2,
            height: (plaqueBottom(plaque.scale) + 3) * scale,
          }}
        >
          <g transform={`translate(${x} ${y}) scale(${scale})`}>
            <g transform={plaqueTransform(plaque.scale)}>
              <CityNamePlaque
                state={city.state}
                name={city.tile.name}
                maxWidth={plaque.width}
                highlight={null}
                transition={transition}
              />
            </g>
          </g>
        </FxViewport>
      )}
      {!still && <CityAidMotion frame={frame} center={center} />}
      {!still &&
        (stage === "shield" || stage === "defense") &&
        (loss.origin === "fireBlast" ? (
          <FireEmbers {...center} />
        ) : (
          <CityImpact strike={strike} centers={layout.centers} />
        ))}
      <div
        key={takeover || retained ? "owner" : "change"}
        className="fx-city-delta"
        data-aligned={still || undefined}
        data-fire={loss.origin === "fireWall" || loss.origin === "burning" || undefined}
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
        {loss.origin === "fortify" && (
          <span className="text-paper">盾 +{loss.shield - loss.beforeShield}</span>
        )}
        {loss.origin === "expired" && (
          <span className="text-paper">盾到期 −{loss.beforeShield}</span>
        )}
        {loss.origin === "purify" && <span className="text-paper">熄火</span>}
        {!takeover && loss.shieldLoss > 0 && (
          <span className="city-shield-loss">
            <svg viewBox="0 0 16 18" fill="none" aria-hidden="true">
              <path d="M8 1 15 4v4q0 5-7 9-7-4-7-9V4Z" stroke="currentColor" strokeWidth="1.6" />
              <path d="M8 4v10q4.5-3 4.5-6V5.6Z" fill="currentColor" />
            </svg>
            <span className="sr-only">盾</span>−{loss.shieldLoss}
          </span>
        )}
        {!takeover && stage !== "shield" && loss.defenseLoss > 0 && (
          <span className="city-defense-loss">
            <span className={lowered ? "sr-only" : undefined}>防 </span>
            <span className="city-defense-number">−{loss.defenseLoss}</span>
          </span>
        )}
        {lowered && (
          <span className="city-loss-level">
            {loss.beforeLevel}→{loss.level}级
          </span>
        )}
        <CapitalLoss stage={stage} loss={loss} />
        {loss.restored > 0 && <span className="text-money">防 +{loss.restored}</span>}
        {loss.rankingCleared && <span className="text-paper">伤害榜已清空</span>}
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
