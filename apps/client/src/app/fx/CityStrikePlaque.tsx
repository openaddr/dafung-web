import type { BoardPos } from "@dafung/core/engine/board";
import { playerSealPaint, rgba, Theme } from "@dafung/core/engine/theme";
import { FireGlyph } from "@app/components/board/CityBurningBadge";
import {
  CityDefenseReadout,
  PlaqueSeal,
  plaqueSealWidth,
} from "@app/components/board/CityNamePlaque";
import {
  CITY_PLAQUE,
  SHIELD_PATH,
  WALL_PATH,
  plaqueBottom,
  plaqueTransform,
  readoutTop,
  type PlaqueProjection,
} from "@app/components/board/city-plaque-geometry";
import {
  cityTransform,
  strikeComparison,
  strikeDeductions,
  TILE_SCALE,
  type TileVisualState,
} from "@app/components/board/city-scene";
import { capitalRecipients, type StrikeFrame, type StrikeLoss } from "./city-strike";
import { capitalDebitLabel } from "./CityCloseup";
import { CityRewardIcon } from "./CityRewardMarks";
import { CitySuccession } from "./CitySuccession";
import { FxViewport } from "./FxViewport";

const colors = Theme.cityArt.nameplate;

/** 都城见底后，确数行保留 0，原主印和实扣接到分银印。只列本城实际领到分池的席位。 */
function CapitalPlaque({
  loss,
  stage,
  width,
}: {
  loss: StrikeLoss;
  stage: StrikeFrame["stage"];
  width: number;
}) {
  const { capitalLoss, ownerGuohao, ownerColorIndex } = loss;
  const { readoutY, readoutSize } = CITY_PLAQUE;
  const owner = plaqueSealWidth(ownerGuohao);
  const debit = capitalDebitLabel(capitalLoss);
  const debitWidth = capitalLoss === null ? 77 : 36 + String(capitalLoss.amount).length * 10;
  const pool = stage === "paid" ? capitalRecipients(loss.rewards, "pool") : [];
  const destination = owner + debitWidth;
  const treasury = capitalLoss?.toTreasury;
  const share = treasury ? 40 : pool.length ? 18 : 0;
  let edge = destination + share;
  const seals = pool.map(({ seat, guohao, colorIndex }) => {
    const span = plaqueSealWidth(guohao);
    const x = edge + span / 2;
    edge += span;
    return (
      <g key={seat} transform={`translate(${x} ${readoutY - 1})`}>
        <PlaqueSeal guohao={guohao} seat={playerSealPaint(colorIndex)} width={span} />
      </g>
    );
  });
  const total = edge + 20;
  const poolWidth = total - destination;
  return (
    <>
      <rect
        x={-width / 2}
        y={readoutTop}
        width={width}
        height={plaqueBottom(1) - readoutTop}
        rx={3.5}
        fill={rgba(colors.empty)}
      />
      <g
        className="capital-compact"
        style={{
          fontVariantNumeric: "tabular-nums",
          ["--pool-only" as string]: `scaleX(${Math.min(1, width / poolWidth)}) translateX(${-destination - poolWidth / 2}px)`,
        }}
        transform={`scale(${width / total} 1) translate(${-total / 2} 0)`}
        textAnchor="middle"
        fontFamily="var(--font-wenkai)"
        fontSize={readoutSize}
      >
        <g className="capital-compact-loss">
          <g
            transform={`translate(${owner / 2} ${readoutY - 1})`}
            stroke={rgba(Theme.goldBright)}
            strokeWidth={2}
          >
            <PlaqueSeal
              guohao={ownerGuohao}
              seat={playerSealPaint(ownerColorIndex)}
              width={owner}
            />
          </g>
          <text
            x={owner + debitWidth / 2}
            y={readoutY}
            dominantBaseline="central"
            textLength={debitWidth - 3}
            lengthAdjust="spacingAndGlyphs"
            fill={rgba(capitalLoss === null ? Theme.paperDim : Theme.danger)}
          >
            {debit}
          </text>
        </g>
        {treasury && (
          <text
            x={destination + share / 2}
            y={readoutY}
            dominantBaseline="central"
            fill={rgba(Theme.goldBright)}
          >
            国库
          </text>
        )}
        {pool.length > 0 && (
          <g transform={`translate(${destination} ${readoutY - 10})`} fontSize={share}>
            <CityRewardIcon kind="pool" />
          </g>
        )}
        {seals}
        <g transform={`translate(${edge + 10} 0)`}>
          <CityDefenseReadout width={20} value={0} />
          <rect x={-9} y={readoutY - 9} width={1.5} height={16} fill={rgba(Theme.paperDim)} />
        </g>
      </g>
    </>
  );
}

/** 只借薄条下的确数行。扣盾与扣防用盾形与城墙区分，原城名、等级与防盾条不动。
 *  退印、接城、保旗和降级只取当前城匾已揭晓的归属。 */
export function CityStrikePlaque({
  center,
  plaque,
  state,
  lastHit,
  loss,
  stage,
}: {
  center: BoardPos;
  plaque: PlaqueProjection;
  state: TileVisualState;
  lastHit?: string;
  loss: StrikeLoss | null;
  stage: StrikeFrame["stage"];
}) {
  const { defense, shieldPoints, ownerGuohao, ownerColorIndex } = state;
  const seat = ownerColorIndex === null ? null : playerSealPaint(ownerColorIndex);
  const succession = (stage === "taken" || stage === "paid") && loss?.takeover;
  const retained = loss?.impact === "capitalBreached" && (stage === "retained" || stage === "paid");
  const closeup = stage === "vacated" || succession || retained;
  const showOwner = closeup || (state.level === state.loweredLevel && defense !== 0);
  const label = ownerGuohao === null ? "无主" : ownerGuohao;
  const sealWidth = showOwner ? plaqueSealWidth(label) : 0;
  const fire = state.burningDue && !closeup;
  const { fireSourceGuohao, fireSourceColorIndex } = state;
  const fireSeal =
    fire && fireSourceGuohao !== undefined && fireSourceColorIndex !== undefined
      ? {
          guohao: fireSourceGuohao,
          seat: playerSealPaint(fireSourceColorIndex),
          width: plaqueSealWidth(fireSourceGuohao),
        }
      : null;
  const sourceWidth = lastHit ? plaqueSealWidth(lastHit) : 0;
  let edge = sourceWidth + (fire ? 14 + (fireSeal ? fireSeal.width : 0) : 0);
  const deductions = strikeDeductions(state).map(({ shield, value }) => {
    const left = edge;
    const amount = value.length * 11;
    const icon = fire && !shield ? 0 : 17;
    edge += amount + icon;
    return (
      <g key={shield ? "shield" : "wall"} transform={`translate(${left} 0)`}>
        {icon > 0 && (
          <path
            transform={`translate(0 ${CITY_PLAQUE.readoutY - 9})`}
            d={shield ? SHIELD_PATH : WALL_PATH}
            fill={rgba(shield ? colors.shield : colors.defenseLight)}
          />
        )}
        <text
          x={icon + amount / 2}
          y={CITY_PLAQUE.readoutY}
          dominantBaseline="central"
          fontFamily="var(--font-wenkai)"
          style={{ fontVariantNumeric: "tabular-nums" }}
          fill={rgba(value === "0" ? Theme.paper : Theme.danger)}
          textLength={amount}
          lengthAdjust="spacingAndGlyphs"
        >
          {value}
        </text>
      </g>
    );
  });
  const debit = loss === null ? 44 : edge + 4;
  const protection =
    state.protectedBy !== undefined && seat ? { guohao: state.protectedBy, seat } : undefined;
  // 归账拍只从本城的扣防分项取即时奖励，不能带上同席的分池或邻城实收。
  const reward =
    stage === "paid" && loss ? capitalRecipients(loss.rewards, "damage")[0] : undefined;
  const stamp = reward ? plaqueSealWidth(reward.guohao) : 0;
  const payment = reward ? stamp + `+${reward.amount}`.length * 11 + 2 : 0;
  const comparison = strikeComparison(state, !!succession || retained);
  const prior = comparison.length * 12;
  const remaining =
    defense === null
      ? 0
      : Math.max(
          plaque.width - debit - sealWidth - payment - prior,
          shieldPoints > 0 || protection ? 59 : 26,
        );
  const content = succession || retained ? plaque.width : debit + remaining + sealWidth;
  const width = prior + content + payment;
  const { y, readoutY, readoutSize } = CITY_PLAQUE;
  const height = plaqueBottom(1) - readoutTop;
  const unit = TILE_SCALE * plaque.scale;
  // 交接时用整行比较累计伤害。焦点移走后，短尺给本城的确数让出两位。
  const reserve = stage === "paid" && defense !== null ? Math.min(28, plaque.width * 0.3) : 0;
  return (
    <FxViewport
      className="fx-city-compact"
      box={{
        x: center.x - (plaque.width * unit) / 2,
        y: center.y + y * TILE_SCALE + (readoutTop - y) * unit,
        width: plaque.width * unit,
        height: height * unit,
      }}
    >
      <g
        transform={`${cityTransform(center)} ${plaqueTransform(plaque.scale)} scale(${plaque.width / width} 1) translate(${(prior - payment) / 2} 0)`}
        textAnchor="middle"
        fontSize={readoutSize}
      >
        {comparison && (
          <g transform={`translate(${-content / 2 - prior} 0)`}>
            <rect y={readoutTop} width={prior} height={height} rx={3.5} fill={rgba(colors.empty)} />
            <text
              x={prior / 2}
              y={readoutY}
              dominantBaseline="central"
              fill={rgba(state.previousStrike!.loss?.protected ? Theme.goldBright : Theme.paperDim)}
              textLength={prior - 2}
              lengthAdjust="spacingAndGlyphs"
            >
              {comparison}
            </text>
          </g>
        )}
        {retained ? (
          <CapitalPlaque loss={loss} stage={stage} width={plaque.width} />
        ) : succession ? (
          <g transform={`translate(0 ${readoutTop})`}>
            <rect
              x={-plaque.width / 2}
              width={plaque.width}
              height={height}
              rx={3.5}
              fill={rgba(colors.empty)}
            />
            <g transform={`translate(${-reserve / 2} 0)`}>
              <CitySuccession
                takeover={succession}
                revealed
                compactWidth={plaque.width - reserve}
              />
            </g>
            {reserve > 0 && defense !== null && (
              <g
                transform={`translate(${(plaque.width - reserve) / 2} ${-readoutTop})`}
                textAnchor="middle"
              >
                <CityDefenseReadout width={reserve} value={defense} />
                <rect
                  x={-reserve / 2}
                  y={readoutY - 9}
                  width={1.5}
                  height={16}
                  fill={rgba(Theme.paperDim)}
                />
              </g>
            )}
          </g>
        ) : (
          <g transform={`translate(${-content / 2} 0)`}>
            <rect
              y={readoutTop}
              width={content}
              height={height}
              rx={3.5}
              fill={rgba(colors.empty)}
            />
            <rect
              x={debit - 2}
              y={readoutY - 9}
              width={1.5}
              height={16}
              fill={rgba(Theme.paperDim)}
            />
            {lastHit && (
              <g transform={`translate(${sourceWidth / 2} ${readoutY - 1})`}>
                <PlaqueSeal guohao={lastHit} seat={null} width={sourceWidth} />
              </g>
            )}
            <g transform={`translate(${sourceWidth + 1} ${readoutY - 9})`}>
              {fire && (
                <g transform="scale(0.6)">
                  <FireGlyph />
                </g>
              )}
              {fireSeal && (
                <g transform={`translate(${13 + fireSeal.width / 2} 8)`}>
                  <PlaqueSeal {...fireSeal} />
                </g>
              )}
            </g>
            {loss === null ? (
              <text
                x={(debit - 2) / 2}
                y={readoutY}
                dominantBaseline="central"
                fontFamily="var(--font-wenkai)"
                fill={rgba(Theme.paper)}
              >
                免损
              </text>
            ) : (
              deductions
            )}
            {defense !== null && (
              <g transform={`translate(${debit + remaining / 2} 0)`}>
                <CityDefenseReadout
                  value={defense}
                  width={remaining}
                  shieldPoints={shieldPoints}
                  protection={protection}
                />
              </g>
            )}
            {showOwner && (
              <g
                transform={`translate(${content - sealWidth / 2} ${readoutY - 1})`}
                stroke={rgba(stage === "vacated" ? Theme.danger : Theme.goldBright)}
                strokeWidth={2}
              >
                <PlaqueSeal guohao={label} seat={seat} width={sealWidth} />
              </g>
            )}
          </g>
        )}
        {reward && (
          <g transform={`translate(${content / 2} ${readoutY - 1})`}>
            <rect
              y={readoutTop - readoutY + 1}
              width={payment}
              height={height}
              rx={3.5}
              fill={rgba(colors.empty)}
            />
            <g transform={`translate(${stamp / 2} 0)`}>
              <PlaqueSeal
                guohao={reward.guohao}
                seat={playerSealPaint(reward.colorIndex)}
                width={stamp}
              />
            </g>
            <text
              x={(payment + stamp) / 2}
              dominantBaseline="central"
              fill={rgba(Theme.money)}
              fontFamily="var(--font-wenkai)"
              textLength={payment - stamp - 2}
              lengthAdjust="spacingAndGlyphs"
            >
              +{reward.amount}
            </text>
          </g>
        )}
      </g>
    </FxViewport>
  );
}
