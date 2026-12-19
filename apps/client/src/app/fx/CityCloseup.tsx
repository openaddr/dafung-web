import type { CSSProperties } from "react";
import { formatMoney } from "@dafung/core/engine/money";
import { playerSealPaint, rgba } from "@dafung/core/engine/theme";
import { CityPlinth } from "@app/components/board/CityPlinth";
import { TILE_SCALE, type CityScene } from "@app/components/board/city-scene";
import { cityLevelReading } from "./city-settlement";
import type { StrikeFrame, StrikeLoss } from "./city-strike";
import "./city-closeup.css";

type Stage = StrikeFrame["stage"];

/** 都城确已攻陷而没有扣款事件表示实扣为零。没有失银，不计入分池也不标为归国库。 */
export function CapitalLoss({ stage, loss }: { stage: Stage; loss: StrikeLoss }) {
  if (loss.impact !== "capitalBreached" || (stage !== "retained" && stage !== "paid")) return null;
  const payment = loss.capitalLoss;
  return payment === null ? (
    <span className="text-paper-dim">失银 {formatMoney(0)}</span>
  ) : (
    <span className="text-danger">
      −{formatMoney(payment.amount)}
      {payment.toTreasury && " · 归国库"}
    </span>
  );
}

function CitySeal({ guohao, color }: { guohao: string; color: number }) {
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

/** 城旁和右栏按同一拍揭晓，先见底，再换立石，最后亮新一级的满值。 */
export function CityLevelChange({
  stage,
  loss,
  compact = false,
}: {
  stage: Stage;
  loss: Extract<StrikeLoss, { level: number }>;
  compact?: boolean;
}) {
  const { beforeLevel, beforeDefense, level, defense } = loss;
  const lowered = level < beforeLevel;
  const reading = (level: number, defense: number) =>
    compact ? `${level}级${defense}` : cityLevelReading(level, defense);
  return (
    <span className="city-level-change">
      {reading(beforeLevel, beforeDefense)}
      {lowered && <span className="text-danger">→{beforeDefense - loss.defenseLoss}</span>}
      <span className={lowered ? "city-lowered text-paper" : "text-gold-bright"}>
        {stage !== "defense" && (
          <>
            {lowered && !compact ? " 降至" : compact ? "→" : " → "}
            {stage === "lowered" ? `${level}级` : reading(level, defense)}
          </>
        )}
      </span>
    </span>
  );
}

/** 只强调当前一座。两种宽度共用读数，一次量完，只让放得下的一件显现。 */
export function CityCloseup({
  city,
  stage,
  loss,
  source,
  style,
}: {
  city: CityScene;
  stage: Stage;
  loss: StrikeLoss;
  source: string | null;
  style: CSSProperties;
}) {
  if (loss.beforeLevel === undefined) return null;
  const { state, tile } = city;
  const former = <CitySeal guohao={loss.ownerGuohao} color={loss.ownerColorIndex} />;
  if (loss.impact === "capitalBreached") {
    return (["full", "compact"] as const).map((size) => (
      <div
        key={size}
        className="fx-city-closeup fx-city-capital"
        data-compact={size === "compact" || undefined}
        data-stage={stage}
        data-strike-tile={tile.index}
        style={style}
      >
        {former}
        {size === "full" && (
          <span>
            {tile.name} {loss.level}级
          </span>
        )}
        <span className="text-paper-dim">
          防 {loss.beforeDefense}→{loss.defense}
        </span>
        <span className="city-capital-loss">
          <CapitalLoss stage={stage} loss={loss} />
        </span>
      </div>
    ));
  }
  if (loss.takeover) {
    // 退旧印时只显示最后一击。接城拍才把新国号、满防和异席判据交给两种排版。
    const revealed = stage === "taken" ? loss.takeover : null;
    return (["full", "compact"] as const).map((size) => (
      <div
        key={size}
        className="fx-city-closeup fx-city-takeover"
        data-compact={size === "compact" || undefined}
        data-stage={stage}
        data-strike-tile={tile.index}
        style={style}
      >
        <span className="city-ownership">
          {size === "full" && tile.name}
          {former}
          <span className="text-danger">{loss.beforeDefense}→0</span>
          <span className="city-successor">
            {revealed === null ? (
              source !== null && `${source}最后一击`
            ) : revealed.toSeat === null ? (
              "→ 无主"
            ) : (
              <>
                →
                <CitySeal guohao={revealed.ownerGuohao} color={revealed.ownerColorIndex} />
                {cityLevelReading(revealed.level, revealed.defense)}
              </>
            )}
          </span>
        </span>
        {revealed?.decision && (
          <span>
            {source !== null && `${source}最后一击 · `}
            {revealed.ownerGuohao}
            {revealed.decision.reason}
          </span>
        )}
      </div>
    ));
  }
  if (loss.impact !== "demolished") return null;
  const scale = TILE_SCALE * 1.36;
  return (
    <>
      <div className="fx-city-closeup" data-strike-tile={tile.index} style={style}>
        {former}
        <span>{tile.name}</span>
        <svg width={100 * scale} height={18 * scale} viewBox="-50 -1 100 18" aria-hidden>
          <CityPlinth state={state} highlight={null} />
        </svg>
        <CityLevelChange stage={stage} loss={loss} />
      </div>
      <div className="fx-city-closeup" data-compact="" data-strike-tile={tile.index} style={style}>
        <span>{tile.name}</span>
        <CityLevelChange stage={stage} loss={loss} compact />
      </div>
    </>
  );
}
