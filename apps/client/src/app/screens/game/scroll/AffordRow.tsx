import { formatMoney } from "@dafung/core/engine/money";

interface AffordRowProps {
  cash: number;
  cost: number;
  expansionCash: number;
  income: number;
}

export function AffordRow({ cash, cost, expansionCash, income }: AffordRowProps) {
  const affordable = cash >= cost;
  const rewarded = affordable && expansionCash > 0;
  return (
    <dl className="land-decision-numbers">
      <div>
        <dt>{rewarded ? "先付城价" : "城价"}</dt>
        <dd>{formatMoney(cost)}</dd>
      </div>
      {rewarded && (
        <div>
          <dt>开疆拓土</dt>
          <dd className="text-attr-cash">+{formatMoney(expansionCash)}</dd>
        </div>
      )}
      <div>
        <dt>{affordable ? "购后余银" : "还差"}</dt>
        <dd className={affordable ? "text-attr-cash" : "text-danger"}>
          {formatMoney(affordable ? cash - cost + expansionCash : cost - cash)}
        </dd>
      </div>
      <div className={rewarded ? "land-decision-income" : undefined}>
        <dt>{rewarded ? "预计每轮守城收益" : "每轮收益"}</dt>
        <dd className="text-attr-cash">+{formatMoney(income)}</dd>
      </div>
    </dl>
  );
}
