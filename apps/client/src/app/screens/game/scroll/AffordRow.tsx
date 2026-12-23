import { formatMoney } from "@dafung/core/engine/money";

export function AffordRow({ cash, cost, income }: { cash: number; cost: number; income: number }) {
  const after = cash - cost;
  return (
    <dl className="land-decision-numbers">
      <div>
        <dt>城价</dt>
        <dd>{formatMoney(cost)}</dd>
      </div>
      <div>
        <dt>{after >= 0 ? "购后余银" : "还差"}</dt>
        <dd className={after >= 0 ? "text-attr-cash" : "text-danger"}>
          {formatMoney(Math.abs(after))}
        </dd>
      </div>
      <div>
        <dt>每轮收益</dt>
        <dd className="text-attr-cash">+{formatMoney(income)}</dd>
      </div>
    </dl>
  );
}
