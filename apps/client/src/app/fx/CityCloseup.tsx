import type { CSSProperties } from "react";
import { formatMoney } from "@dafung/core/engine/money";
import { playerSealPaint, rgba } from "@dafung/core/engine/theme";
import type { CityScene } from "@app/components/board/city-scene";
import { cityLevelReading } from "./city-settlement";
import type { StrikeFrame, StrikeLoss } from "./city-strike";

type Stage = StrikeFrame["stage"];

/** 都城确已攻陷而没有扣款事件表示实扣为零。没有失银，不计入分池也不标为归国库。 */
export function CapitalLoss({ stage, loss }: { stage: Stage; loss: StrikeLoss }) {
  if (loss.impact !== "capitalBreached" || (stage !== "retained" && stage !== "paid")) return null;
  const payment = loss.capitalLoss;
  return payment === null ? (
    <span className="text-paper-dim">失去 {formatMoney(0)}</span>
  ) : (
    <span className="text-danger">
      −{formatMoney(payment.amount)}
      {payment.toTreasury && " · 归国库"}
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
  const { tile } = city;
  const former = <CitySeal guohao={loss.ownerGuohao} color={loss.ownerColorIndex} />;
  if (loss.impact === "capitalBreached") {
    if (stage !== "retained") return null;
    return (
      <div className="fx-city-closeup fx-city-capital" data-strike-tile={tile.index} style={style}>
        {former}
        <CapitalLoss stage={stage} loss={loss} />
      </div>
    );
  }
  if (loss.takeover) {
    // 见底先留给实扣。退旧印时只交代最后一击，交接后才揭晓新主和判据。
    if (stage !== "vacated" && stage !== "taken") return null;
    const revealed = stage === "taken" ? loss.takeover : null;
    const lastHit = source === null ? null : `${source}最后一击`;
    const successor = revealed && (
      <span className="city-successor">
        {revealed.toSeat === null ? (
          "无主"
        ) : (
          <CitySeal guohao={revealed.ownerGuohao} color={revealed.ownerColorIndex} />
        )}
      </span>
    );
    const mark = {
      className: "fx-city-closeup fx-city-takeover",
      "data-stage": stage,
      "data-strike-tile": tile.index,
      style,
    };
    return (
      <>
        <div {...mark}>
          <span className="city-ownership">
            {former}
            {revealed === null ? lastHit : <>→{successor}</>}
          </span>
          {revealed?.decision && (
            <span>
              {lastHit && `${lastHit} · `}
              {revealed.ownerGuohao}
              {revealed.decision.reason}
            </span>
          )}
        </div>
        {revealed?.decision && (
          <div {...mark} data-compact="">
            {lastHit && `${lastHit} · `}
            {successor}接城
          </div>
        )}
      </>
    );
  }
  return null;
}
