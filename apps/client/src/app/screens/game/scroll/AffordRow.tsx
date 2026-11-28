import { formatMoney } from "@dafung/core/engine/money";

export function AffordRow({ cash, cost, income }: { cash: number; cost: number; income: number }) {
  const after = cash - cost;
  return (
    <dl className="land-decision-numbers">
      <div>
        <dt>购价</dt>
        <dd>{formatMoney(cost)}</dd>
      </div>
      <div>
        <dt>{after >= 0 ? "买后现金" : "还差"}</dt>
        <dd className={after >= 0 ? "text-attr-cash" : "text-danger"}>
          {after >= 0 ? `${cash} → ${formatMoney(after)}` : formatMoney(-after)}
        </dd>
      </div>
      <div>
        <dt>每轮守城收益</dt>
        <dd className="text-attr-cash">+{formatMoney(income)}</dd>
      </div>
    </dl>
  );
}
