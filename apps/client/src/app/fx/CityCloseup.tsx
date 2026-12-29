import { formatMoney } from "@dafung/core/engine/money";
import { playerSealPaint, rgba } from "@dafung/core/engine/theme";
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
export function CityCloseup({ stage, loss }: { stage: Stage; loss: StrikeLoss }) {
  const { takeover } = loss;
  const former = <CitySeal guohao={loss.ownerGuohao} color={loss.ownerColorIndex} />;
  return takeover ? (
    <>
      <span className="city-former">{former}</span>
      <span className="city-successor" aria-hidden={stage === "vacated"}>
        →
        {takeover.toSeat === null ? (
          "无主"
        ) : (
          <CitySeal guohao={takeover.ownerGuohao} color={takeover.ownerColorIndex} />
        )}
      </span>
    </>
  ) : (
    <>
      {former}
      <CapitalLoss stage={stage} loss={loss} />
    </>
  );
}
