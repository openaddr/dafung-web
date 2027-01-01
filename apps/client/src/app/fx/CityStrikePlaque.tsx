import type { BoardPos } from "@dafung/core/engine/board";
import { formatMoney } from "@dafung/core/engine/money";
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
import { SpearTip } from "./SpearTip";
import { CitySuccession } from "./CitySuccession";
import { FxViewport } from "./FxViewport";

const colors = Theme.cityArt.nameplate;

/** 城旁放不下各笔金额时，按席把本城奖印并在实收者的印后。都城的分池已有专列。 */
function rewardSeals(rewards: StrikeLoss["rewards"], capital: boolean) {
  let width = 0;
  const seals = rewards.map(({ seat, guohao, colorIndex, parts }) => {
    const shown = capital ? parts.filter(({ kind }) => kind !== "pool") : parts;
    if (!shown.length) return null;
    const stamp = plaqueSealWidth(guohao);
    const start = width;
    width += stamp;
    const marks = shown.map(({ kind, amount }) => {
      const x = width - start;
      if (kind === "damage") {
        const label = `+${formatMoney(amount)}`;
        const length = label.length * 11;
        width += length + 2;
        return (
          <text
            key={kind}
            x={x + length / 2}
            dominantBaseline="central"
            fill={rgba(Theme.money)}
            fontFamily="var(--font-wenkai)"
            textLength={length}
            lengthAdjust="spacingAndGlyphs"
          >
            {label}
          </text>
        );
      }
      width += 16;
      return (
        <g key={kind} transform={`translate(${x} -8)`} fontSize={16}>
          <CityRewardIcon kind={kind} />
        </g>
      );
    });
    return (
      <g key={seat} transform={`translate(${start} 0)`}>
        <g transform={`translate(${stamp / 2} 0)`}>
          <PlaqueSeal guohao={guohao} seat={playerSealPaint(colorIndex)} width={stamp} />
        </g>
        {marks}
      </g>
    );
  });
  return { width, seals };
}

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
  const fire = state.burningDue;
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
  const gain = state.sharpen && state.sharpen.applied > 0 ? `+${state.sharpen.applied}` : "";
  const gainWidth = gain.length * 10;
  const comparison = strikeComparison(state, false);
  const before = comparison ? comparison.before.length * 12 : 0;
  const prior = comparison ? before + comparison.after.length * 12 : 0;
  const closing = succession || retained;
  // 交接时连击实扣、施火国号和本击枪尖仍在原位，不把新主或保旗席当作出手席。
  const debit =
    closing && !comparison && !fire && !gain
      ? 0
      : loss === null
        ? 44
        : edge + (gain ? 18 + gainWidth : 0) + 4;
  const protection =
    state.protectedBy !== undefined && seat ? { guohao: state.protectedBy, seat } : undefined;
  const { width: payment, seals } = rewardSeals(
    stage === "paid" && loss ? loss.rewards : [],
    retained,
  );
  const remaining =
    defense === null
      ? 0
      : Math.max(
          plaque.width - debit - sealWidth - payment - prior,
          shieldPoints > 0 || protection ? 59 : 26,
        );
  const content = closing ? plaque.width : remaining + sealWidth;
  const base = prior + debit + content;
  const width = base + payment;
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
        transform={`${cityTransform(center)} ${plaqueTransform(plaque.scale)}`}
        textAnchor="middle"
        fontSize={readoutSize}
      >
        <g
          className="city-compact-line"
          style={{
            ["--split-line" as string]: retained
              ? `scaleX(${plaque.width / (content + payment)}) translateX(${-payment / 2}px)`
              : `scaleX(${plaque.width / base}) translateX(${(prior + debit) / 2}px)`,
          }}
          data-pair={comparison ? true : undefined}
          transform={`scale(${plaque.width / width} 1) translate(${(prior + debit - payment) / 2} 0)`}
        >
          <rect
            x={-content / 2 - prior - debit}
            y={readoutTop}
            width={base}
            height={height}
            rx={3.5}
            fill={rgba(colors.empty)}
          />
          {comparison && (
            <g transform={`translate(${-content / 2 - prior - debit} 0)`}>
              {comparison.saved && (
                <path
                  d={`M7 49H1v6M1 64v6h6M${before - 7} 49h6v6M${before - 1} 64v6h-6`}
                  fill="none"
                  stroke={rgba(Theme.goldBright)}
                  strokeWidth={2}
                />
              )}
              <text
                x={prior / 2}
                y={readoutY}
                dominantBaseline="central"
                fill={rgba(Theme.paperDim)}
                textLength={prior - 2}
                lengthAdjust="spacingAndGlyphs"
              >
                <tspan fill={comparison.saved ? rgba(Theme.goldBright) : undefined}>
                  {comparison.before}
                </tspan>
                {comparison.after}
              </text>
            </g>
          )}
          {debit > 0 && (
            <g
              className={retained ? "capital-impact" : undefined}
              transform={`translate(${-content / 2 - debit} 0)`}
            >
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
              {gain && (
                <g transform={`translate(${edge} ${readoutY - 9})`} color={rgba(Theme.goldBright)}>
                  <SpearTip size={17} />
                  <text
                    x={18 + gainWidth / 2}
                    y={9}
                    dominantBaseline="central"
                    fill="currentColor"
                    textLength={gainWidth}
                    lengthAdjust="spacingAndGlyphs"
                  >
                    {gain}
                  </text>
                </g>
              )}
            </g>
          )}
          {retained ? (
            <CapitalPlaque loss={loss} stage={stage} width={plaque.width} />
          ) : succession ? (
            <g transform={`translate(0 ${readoutTop})`}>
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
              {defense !== null && (
                <g transform={`translate(${remaining / 2} 0)`}>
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
          {payment > 0 && (
            <g
              className="city-compact-rewards"
              transform={`translate(${content / 2} ${readoutY - 1})`}
            >
              <rect
                y={readoutTop - readoutY + 1}
                width={payment}
                height={height}
                rx={3.5}
                fill={rgba(colors.empty)}
              />
              {seals}
            </g>
          )}
        </g>
      </g>
    </FxViewport>
  );
}
