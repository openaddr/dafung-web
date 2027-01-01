import { formatCashChange, formatMoney } from "@dafung/core/engine/money";
import { MarchMark, MarchSupplyMark } from "@app/components/board/MarchSteps";
import { CityRewardIcon } from "@app/fx/CityRewardMarks";
import type { SeatCashReceipt } from "@app/fx/cash-lead";
import type { CashStanding } from "./cash-standings";
import { CityIcon } from "./CityIcon";
import { HandIcon } from "./HandIcon";
import { TradeSourceMark } from "./TreasureTransfer";
import { cashChangeClass } from "./useDeltaFloat";

export function signedAmount(amount: number) {
  return (amount < 0 ? "−" : amount === 0 ? "±" : "+") + Math.abs(amount);
}

/** 领跑席的数字是距目标的差额。追赶席的箭头指向方孔钱，数字是与领跑席的差额。 */
export function StandingMark({
  standing,
  compact,
}: {
  standing: NonNullable<CashStanding>;
  compact?: boolean;
}) {
  const { lead, chase, reached, remaining } = standing;
  return (
    <span className="cash-gap" data-lead={lead} aria-hidden>
      {chase !== null && (
        <svg width="15" height="10" viewBox="0 0 15 10" fill="currentColor">
          <path d="M0 1h2l4 4-4 4H0l4-4Z" />
          <path fillRule="evenodd" d="M15 5a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM10 4v2h2V4Z" />
        </svg>
      )}
      {!compact && (chase !== null ? chase : !reached && remaining)}
      {(reached || (lead && !compact)) && (
        <svg width="10" height="10" viewBox="0 0 10 10" fill="currentColor">
          <path d="M0 0h1v10H0ZM1 0h3v3H1ZM7 0h3v3H7ZM4 3h3v3H4Z" />
        </svg>
      )}
    </span>
  );
}

export function SkillMark({ kind }: { kind: NonNullable<SeatCashReceipt["mark"]> }) {
  switch (kind) {
    case "city":
      return <CityIcon passing />;
    case "card":
      return <HandIcon crossed={false} />;
    case "die":
      return <MarchMark source="die" />;
    case "treasure":
    case "loss":
      return <TradeSourceMark kind={kind} />;
  }
}

/** 转折印只贴实际那一笔。原席已有奖印，屏外沿用同一组来源图形。 */
export function CashFigure({ row, edge = false }: { row: SeatCashReceipt; edge?: boolean }) {
  const { amount, parts, mark } = row;
  const grouped = parts.length > 1 || parts[0].amount !== amount;
  const subtotal = grouped && parts.filter((part) => part.signal || part.city === "capitalLoss");
  const rewards = edge && row.kind === "city" && new Set(parts.map((part) => part.city));
  return (
    <span className={"cash-figure " + cashChangeClass(amount)}>
      {edge && mark && <SkillMark kind={mark} />}
      {(row.kind === "round" || row.kind === "purchase") && <CityIcon />}
      {row.kind === "supply" && <MarchSupplyMark />}
      {row.kind === "trade" && <TradeSourceMark kind="treasure" />}
      {rewards &&
        [...rewards].map(
          (kind) =>
            kind &&
            kind !== "purchase" &&
            kind !== "capitalLoss" && <CityRewardIcon key={kind} kind={kind} />,
        )}
      <span data-crossing={grouped ? undefined : parts[0].signal}>
        {edge ? signedAmount(amount) : formatCashChange(amount)}
      </span>
      {subtotal && subtotal.length > 0 && (
        <span className="cash-steps subtotal" aria-hidden>
          (含
          {subtotal.map(({ id, amount, city, signal }) => (
            <span key={id} className={cashChangeClass(amount)} data-crossing={signal}>
              {city && city !== "purchase" && city !== "capitalLoss" && (
                <CityRewardIcon kind={city} />
              )}
              {amount < 0 ? "−" : ""}
              {Math.abs(amount)}
            </span>
          ))}
          )
        </span>
      )}
    </span>
  );
}

/** 原席的技能自带实收，数字区只显示其余来源。 */
export function SeatCash({
  readings,
  amount,
  levy,
}: {
  readings: SeatCashReceipt[] | undefined;
  amount: number;
  levy?: boolean;
}) {
  if (levy && amount === 0) return formatMoney(amount);
  const payments = readings?.filter((row) => row.kind !== "skill");
  const current = payments?.at(-1);
  if (!payments || !current) return formatCashChange(amount);
  // 相邻两笔不同来源的收入并列，变卖后付款仍只标实付。转折与都城实扣各到原截止。
  const previous = payments.at(-2);
  const earlier = payments
    .slice(0, -1)
    .filter(
      (row) =>
        (row === previous && row.kind !== current.kind && row.amount > 0 && current.amount > 0) ||
        row.kind === "purchase" ||
        row.parts.some((part) => part.signal || part.city === "capitalLoss"),
    );
  return (
    <>
      {earlier.length > 0 && (
        <span className="cash-steps" aria-hidden>
          {earlier.map((row) => (
            <CashFigure key={row.id} row={row} />
          ))}
        </span>
      )}
      <CashFigure row={current} />
    </>
  );
}
