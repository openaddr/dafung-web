import { formatMoney } from "@dafung/core/engine/money";
import { playerSealPaint, rgba } from "@dafung/core/engine/theme";
import { FireGlyph } from "@app/components/board/CityBurningBadge";
import type { TileVisualState } from "@app/components/board/city-scene";
import { cityLevelReading } from "./city-settlement";
import { CitySuccession } from "./CitySuccession";
import { StrikeSpear } from "./SpearTip";
import type { StrikeFrame, StrikeLoss } from "./city-strike";

type Stage = StrikeFrame["stage"];

/** 都城确已攻陷而没有扣款事件表示实扣为零。没有失银，不计入分池也不标为归国库。 */
export function capitalDebitLabel(payment: StrikeLoss["capitalLoss"]) {
  return payment === null ? `失去 ${formatMoney(0)}` : `−${formatMoney(payment.amount)}`;
}

export function CapitalLoss({ stage, loss }: { stage: Stage; loss: StrikeLoss }) {
  if (loss.impact !== "capitalBreached" || (stage !== "retained" && stage !== "paid")) return null;
  const payment = loss.capitalLoss;
  return (
    <span className={payment === null ? "text-paper-dim" : "text-danger"}>
      {capitalDebitLabel(payment)}
      {payment?.toTreasury && " · 归国库"}
    </span>
  );
}

export function CitySeal({ guohao, color }: { guohao: string; color: number }) {
  const seal = playerSealPaint(color);
  return (
    <span
      className="font-brush"
      style={{ backgroundColor: rgba(seal.fill), color: rgba(seal.ink) }}
    >
      {guohao}
    </span>
  );
}

/** 风纹随该城减数揭晓，贴在实扣旁，静显时仍可辨认来源。 */
export function EastWind({ bonus }: { bonus: number }) {
  return (
    <span className="city-east-wind" aria-hidden="true">
      <svg
        width="1.25em"
        height="0.65em"
        viewBox="0 0 25 20"
        preserveAspectRatio="none"
        fill="none"
      >
        <path
          d="M22 7H12C4 7 11 -2 14 4M23 11H5C-1 11 3 4 6 7M19 15H9C5 15 7 21 11 18"
          stroke="currentColor"
          strokeLinecap="round"
          strokeWidth="2.3"
        />
      </svg>
      +{bonus}
    </span>
  );
}

/** 本击的火纹与施火者印一起保留到交接或保旗，城上的倒数只属于尚未消耗的标记。 */
function BurningSource({ state }: { state: TileVisualState }) {
  const { fireSourceGuohao, fireSourceColorIndex } = state;
  return (
    <span className="city-fire-source">
      <svg width="0.9em" height="1.1em" viewBox="-1 0 24 30" aria-hidden="true">
        <FireGlyph />
      </svg>
      {fireSourceGuohao !== undefined && fireSourceColorIndex !== undefined && (
        <CitySeal guohao={fireSourceGuohao} color={fireSourceColorIndex} />
      )}
    </span>
  );
}

export function BurningLoss({ state }: { state: TileVisualState }) {
  const { shieldLoss, defenseLoss } = state;
  return (
    <>
      <BurningSource state={state} />
      {shieldLoss !== undefined && shieldLoss > 0 && (
        <span className="city-fire-shield">
          <svg width="0.85em" height="1em" viewBox="0 0 16 18" aria-hidden="true">
            <path d="M8 0L15 3V9Q15 14 8 18Q1 14 1 9V3Z" fill="currentColor" />
          </svg>
          −{shieldLoss}
        </span>
      )}
      {defenseLoss !== undefined && defenseLoss > 0 && (
        <span className="city-damage-total">−{defenseLoss}</span>
      )}
      {shieldLoss === 0 && defenseLoss === 0 && <span className="text-paper">0</span>}
    </>
  );
}

/** 播报随城匾逐拍揭晓，先见底，再换等级，最后列出新一级的满值。 */
export function CityLevelChange({
  stage,
  loss,
}: {
  stage: Stage;
  loss: Extract<StrikeLoss, { level: number }>;
}) {
  const { beforeLevel, beforeDefense, level, defense } = loss;
  const lowered = level < beforeLevel;
  return (
    <span className="city-level-change">
      {cityLevelReading(beforeLevel, beforeDefense)}
      {lowered && <span className="text-danger">→{beforeDefense - loss.defenseLoss}</span>}
      <span className={lowered ? "city-lowered text-paper" : "text-gold-bright"}>
        {stage !== "defense" && (
          <>
            {lowered ? " 降至" : " → "}
            {stage === "lowered" ? `${level}级` : cityLevelReading(level, defense)}
          </>
        )}
      </span>
    </span>
  );
}

/** 旧印退色时仍按完整一行占位，交接时才亮出箭头和新印。 */
export function CityCloseup({
  stage,
  loss,
  state,
}: {
  stage: Stage;
  loss: StrikeLoss;
  state: TileVisualState;
}) {
  const { takeover } = loss;
  const source = (
    <>
      {loss.origin === "burning" && <BurningSource state={state} />}
      <StrikeSpear state={state} />
    </>
  );
  const former = <CitySeal guohao={loss.ownerGuohao} color={loss.ownerColorIndex} />;
  return takeover ? (
    <>
      {source}
      <span className="city-former">{former}</span>
      <span className="city-successor" aria-hidden={stage === "vacated"}>
        <span>{stage !== "vacated" && "→"}</span>
        <CitySuccession takeover={takeover} revealed={stage !== "vacated"} />
      </span>
    </>
  ) : (
    <span className="city-capital-debit">
      {source}
      {former}
      <CapitalLoss stage={stage} loss={loss} />
    </span>
  );
}
