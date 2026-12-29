import type { CityDamageEntry } from "@dafung/core/engine/city-damage";
import { playerColor, rgba } from "@dafung/core/engine/theme";
import { INITIAL_CITY_LEVEL } from "@dafung/core/engine/constants";
import type { BoardSeat, SeatCity } from "@dafung/core/protocol/seat-queries";

/** 榜已经按累计值和达到顺序排好。草选只看当下，不把尚未命中的点数算进去。 */
export function CurrentDamageRanking({
  city: { owner, capital, tile },
  seats,
  targeting = false,
}: {
  city: SeatCity;
  seats: readonly BoardSeat[];
  targeting?: boolean;
}) {
  if (owner === null) return null;
  const regular = capital?.seat !== owner.seat;
  if (targeting && (!regular || owner.level !== INITIAL_CITY_LEVEL)) return null;
  const entries = owner.damageRanking;
  const [leader, next] = entries.filter(
    ({ seat }) => seat !== owner.seat && !seats[seat].isBankrupt,
  );
  const title = targeting ? tile.name : "当前伤害排行榜";
  const standing =
    leader === undefined
      ? "暂无人符合接城条件"
      : seats[leader.seat].guohao + (leader.damage === next?.damage ? "同分先达到" : "暂领先");
  return (
    <CityDamageRanking
      title={regular ? `${title} · ${standing}` : title}
      entries={entries}
      seats={seats}
      targeting={targeting}
    />
  );
}

export function CityDamageRanking({
  title,
  entries,
  seats,
  targeting,
}: {
  title: string;
  entries: readonly CityDamageEntry[];
  seats: readonly BoardSeat[];
  targeting?: boolean;
}) {
  if (entries.length === 0) return null;
  const maxDamage = entries[0].damage;
  return (
    <section className="city-quick-damage" data-targeting={targeting || undefined}>
      <h3>{title}</h3>
      <ol>
        {entries.map(({ seat, damage }) => (
          <li key={seat}>
            <div>
              <span className={seats[seat].isBankrupt ? "line-through" : undefined}>
                {seats[seat].guohao}
                {seats[seat].isBankrupt && <span className="sr-only">已破产</span>}
              </span>
              <span className="city-quick-damage-track" aria-hidden="true">
                <i
                  style={{
                    width: `${(damage / maxDamage) * 100}%`,
                    backgroundColor: rgba(playerColor(seats[seat].colorIndex)),
                  }}
                />
              </span>
              <strong>{damage} 点</strong>
            </div>
          </li>
        ))}
      </ol>
      {targeting && <p>按累计伤害接城，待结算</p>}
    </section>
  );
}
