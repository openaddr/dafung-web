import type { CitySettlementRow } from "@app/fx/city-settlement";
import { siegeRewardOrigin } from "@app/fx/settlement-receipt";
import { Sym } from "@app/screens/shared/Sym";
import { formatCityDamageLoss } from "@dafung/core/engine/city-damage";
import { formatCashChange, formatMoney } from "@dafung/core/engine/money";
import { CurrentDamageRanking } from "./CityDamageRanking";
import { CityPayments } from "./CitySettlementPanel";
import type { JinnangScope } from "./jinnang-targets";

type Estimate = NonNullable<JinnangScope["estimate"]>;
type Hit = Estimate["result"]["cities"][number];

function consequence(hit: Hit, { seats, cities }: Estimate["seatBoard"], brief: boolean) {
  const { outcome, impact, capitalCashLoss, ownerSeat } = hit;
  if (hit.protected) return "空城计保城";
  if (impact === "capitalBreached") {
    if (brief) return "扣 " + formatMoney(capitalCashLoss === null ? 0 : capitalCashLoss.amount);
    const owner = seats[ownerSeat].guohao;
    return `攻陷 · ${owner}保有都城` + (capitalCashLoss === null ? "，失去 0 两" : "");
  }
  if (outcome.kind === "demolished") {
    const level = `降至 ${hit.level - hit.levelsLost} 级`;
    return brief ? level : `${level} · 余防 ${hit.remainingDefense} 点`;
  }
  if (outcome.kind === "lost") {
    const transfer = outcome.toSeat === null ? "回到无主" : `${seats[outcome.toSeat].guohao}接城`;
    return brief ? transfer : `攻陷 · ${transfer}`;
  }
  return cities[outcome.tileIndex].owner!.defense === 0 ? "都城免伤" : "未破防";
}

export function singleAttackResult({ seatBoard, result }: Estimate) {
  return "预计" + consequence(result.cities[0], seatBoard, true);
}

/** 摘要留给矮屏首两行与读屏通知，完整分银可在下方逐行查阅。 */
export function AttackSummary({ seatBoard, result }: Estimate) {
  const names = result.reached.map((seat) => seatBoard.seats[seat].guohao);
  return (
    <div className="match-attack-summary">
      {names.length > 0 ? (
        <span className="text-gold-bright">{names.join("、")}可能达标</span>
      ) : (
        "若本击生效"
      )}
      <span>
        收支预估
        <Sym name="nextGroup" size={11} />
      </span>
    </div>
  );
}

function payments({ rewards, ownerSeat, capitalCashLoss }: Hit): CitySettlementRow["cash"] {
  const rows = rewards.map(({ seat, amount, reason }) => ({
    seat,
    amount,
    ...siegeRewardOrigin(reason),
  }));
  if (capitalCashLoss === null) return rows;
  return [
    {
      seat: ownerSeat,
      amount: -capitalCashLoss.amount,
      kind: "capitalLoss",
      toTreasury: capitalCashLoss.toTreasury,
    },
    ...rows,
  ];
}

/** 预估按受击顺序排列。当前伤害榜仍只列已经记入的伤害。 */
export function AttackEstimate({ seatBoard, result, cityAttacks }: Estimate) {
  const { seats, cities } = seatBoard;
  return (
    <section className="match-attack-estimate" aria-label="攻城预估" tabIndex={0}>
      <p>按当前局面估算，假设本击生效</p>
      {result.reached.map((seat) => (
        <p key={seat} className="text-gold-bright">
          {seats[seat].guohao}可能达标 · {formatMoney(result.cashAfter[seat])}
        </p>
      ))}
      {result.cities.map((hit) => {
        const { outcome } = hit;
        const city = cities[outcome.tileIndex];
        return (
          <div key={outcome.tileIndex}>
            <p className="text-gold-bright">
              {city.tile.name} · {consequence(hit, seatBoard, false)}
            </p>
            <p>{formatCityDamageLoss(hit)}</p>
            <CityPayments cash={payments(hit)} seats={seats} />
            {hit.rewards.length === 0 && <p>无攻城奖励</p>}
          </div>
        );
      })}
      {result.cashAfter.map((cash, seat) => {
        const change = cash - seats[seat].cash;
        if (
          change === 0 &&
          !result.cities.some(
            (hit) =>
              (hit.ownerSeat === seat && hit.capitalCashLoss !== null) ||
              hit.rewards.some((reward) => reward.seat === seat && reward.amount > 0),
          )
        )
          return null;
        return (
          <p key={seat}>
            {seats[seat].guohao}合计{" "}
            <span className={change < 0 ? "text-danger" : "text-money"}>
              {formatCashChange(change)}
            </span>
          </p>
        );
      })}
      {Array.from(cityAttacks, ([index, hit]) => (
        <CurrentDamageRanking
          key={index}
          city={cities[index]}
          seats={seats}
          forecast={hit.forecast.detail}
        />
      ))}
    </section>
  );
}
