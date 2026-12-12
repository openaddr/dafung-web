import type { CSSProperties } from "react";
import { formatMoney } from "@dafung/core/engine/money";
import { playerSealPaint, rgba } from "@dafung/core/engine/theme";
import { computeFitView } from "@app/components/board/board-viewport";
import { CITY_PLAQUE } from "@app/components/board/city-plaque-geometry";
import {
  CITY_ART_BOX,
  CITY_FRAME,
  TILE_SCALE,
  type CityScene,
} from "@app/components/board/city-scene";
import { CityNamePlaque } from "@app/components/board/CityNamePlaque";
import { CityPlinth } from "@app/components/board/CityPlinth";
import { Building } from "@app/components/board/tile-building";
import { usePrefersReducedMotion } from "@app/hooks/use-media-query";
import type { StrikeFrame, StrikeLoss } from "./city-strike";
import { FxViewport } from "./FxViewport";
import { CITY_STRIKE } from "./timings";

// 放大台基及城匾，在本城覆盖同一份图稿。邻城的城名、确数和受击范围始终留出。
const ZOOM = 1.36;
const HALF_WIDTH = 52;
const BOTTOM = CITY_PLAQUE.readoutY + 13;

/** 已公布的受击火源仍有描金，只有本席选城需要让出反馈。 */
function selectingCity(state: CityScene["state"]) {
  return state.isCityTarget || (state.isCityPicked && state.reactionTarget !== "fire");
}

function roomToEnlarge(cities: readonly CityScene[], city: CityScene, loss: StrikeLoss) {
  const fit = computeFitView(cities.map(({ tile }) => tile));
  const { x, y } = city.tile.position;
  const width = HALF_WIDTH * TILE_SCALE * ZOOM;
  const bottom = y + BOTTOM * TILE_SCALE * ZOOM;
  if (x - width < fit.x || x + width > fit.x + fit.w || bottom > fit.y + fit.h) return false;
  return !cities.some(({ tile, state }) => {
    if (selectingCity(state)) return true;
    if (tile === city.tile) return false;
    const top =
      loss.origin === "burning" ||
      loss.origin === "fireWall" ||
      state.reactionTarget !== null ||
      state.firePreview !== null
        ? CITY_ART_BOX.y
        : CITY_PLAQUE.y;
    return (
      Math.abs(tile.position.x - x) <= width + (CITY_FRAME.width * TILE_SCALE) / 2 &&
      tile.position.y + BOTTOM * TILE_SCALE >= y &&
      tile.position.y + top * TILE_SCALE <= bottom
    );
  });
}

/** 逐笔换读数，只有此局部视口在白、蓝段退让期间更新。 */
export function CityStrikeMark({
  frame,
  loss,
  cities,
  focus,
}: {
  frame: StrikeFrame;
  focus: boolean;
  loss: StrikeLoss;
  cities: readonly CityScene[];
}) {
  const reduced = usePrefersReducedMotion();
  const { strike, stage } = frame;
  const city = cities[strike.tileIndex];
  if (selectingCity(city.state)) return null;
  const { x, y } = strike.to;
  const still = reduced || frame.aligned;
  const capital = loss.impact === "capitalBreached";
  const shadeCapital =
    capital && (stage === "defense" || stage === "capitalBreach" || stage === "retained");
  const retained = capital && (stage === "retained" || stage === "paid");
  const capitalMark = capital || loss.rankingCleared;
  const breached = loss.impact === "demolished" || loss.takeover !== null;
  const zoom =
    focus &&
    !still &&
    breached &&
    stage !== "shield" &&
    stage !== "paid" &&
    roomToEnlarge(cities, city, loss);
  const takeover = stage === "taken" || stage === "paid" ? loss.takeover : null;
  const owner = retained ? loss : takeover;
  const seal =
    owner && owner.ownerColorIndex !== null ? playerSealPaint(owner.ownerColorIndex) : null;
  const scale = TILE_SCALE * (zoom ? ZOOM : 1);
  const width = HALF_WIDTH * scale;
  const transition =
    stage === "shield" || stage === "defense" || stage === "restore"
      ? {
          defense: loss.beforeDefense,
          shield: stage === "shield" ? loss.beforeShield : loss.shield,
          duration: stage === "shield" ? CITY_STRIKE.shield(strike.nearby) : CITY_STRIKE.stoneMs,
        }
      : undefined;
  const style = { "--city-feedback": `${CITY_STRIKE.feedbackMs}ms` } as CSSProperties;
  // 都城读数放在旗顶，沿取景边界向内让位。
  const fit = capitalMark ? computeFitView(cities.map(({ tile }) => tile)) : null;
  const deltaStyle = {
    ...style,
    left: x,
    top: y - (capitalMark ? 42 : 38) * TILE_SCALE,
    ...(fit && { "--left-limit": `${fit.x - x}px`, "--right-limit": `${fit.x + fit.w - x}px` }),
  };
  return (
    <>
      {focus && !still && shadeCapital && (
        <div
          className="fx-capital-shade"
          style={{ ...style, left: x, top: y, width: CITY_ART_BOX.w * TILE_SCALE * 3 }}
        />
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
            {zoom && (
              <rect
                x={-HALF_WIDTH}
                y={-2}
                width={2 * HALF_WIDTH}
                height={BOTTOM + 2}
                rx={5}
                fill="var(--color-panel)"
              />
            )}
            {(zoom || stage === "upgrade" || stage === "lowered") && (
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
      <div
        key={owner ? "owner" : "change"}
        className="fx-city-delta"
        data-capital={capitalMark || undefined}
        style={deltaStyle}
      >
        {owner && (
          <span
            className="font-brush text-paper"
            style={seal ? { backgroundColor: rgba(seal.fill), color: rgba(seal.ink) } : undefined}
          >
            {owner.ownerGuohao === null ? "无主" : owner.ownerGuohao}
          </span>
        )}
        {!takeover && loss.shieldLoss > 0 && <span>盾 −{loss.shieldLoss}</span>}
        {!takeover && stage !== "shield" && loss.defenseLoss > 0 && (
          <span>防 −{loss.defenseLoss}</span>
        )}
        {stage === "paid" && loss.level < loss.beforeLevel && (
          <span>
            {loss.beforeLevel}→{loss.level}级
          </span>
        )}
        {retained && loss.capitalLoss !== null && (
          <span>−{formatMoney(loss.capitalLoss.amount)}</span>
        )}
        {loss.restored > 0 && <span className="text-money">防 +{loss.restored}</span>}
        {loss.rankingCleared && <span className="text-paper">伤害榜已清</span>}
        {stage === "upgrade" && (
          <span className="text-gold-bright">
            {loss.beforeLevel}→{loss.level}级
          </span>
        )}
      </div>
    </>
  );
}
