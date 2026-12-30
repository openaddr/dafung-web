import { cityConquestStanding } from "@dafung/core/engine/city-conquest";
import type { CityDamageEntry } from "@dafung/core/engine/city-damage";
import { playerColor, rgba } from "@dafung/core/engine/theme";
import { INITIAL_CITY_LEVEL } from "@dafung/core/engine/constants";
import type { BoardSeat, SeatCity } from "@dafung/core/protocol/seat-queries";

/** 榜单只列当前记录，草选的推演单列在榜下。 */
export function CurrentDamageRanking({
  city: { owner, capital, tile },
  seats,
  forecast,
}: {
  city: SeatCity;
  seats: readonly BoardSeat[];
  forecast?: string;
}) {
  if (owner === null) return null;
  const targeting = forecast !== undefined;
  const regular = capital?.seat !== owner.seat;
  if (targeting && (!regular || owner.level !== INITIAL_CITY_LEVEL)) return null;
  const entries = owner.damageRanking;
  const { winner: leader, succession } = cityConquestStanding(seats, owner.seat, entries);
  const title = targeting ? tile.name : "当前伤害排行榜";
  const standing =
    entries.length === 0
      ? "暂无伤害"
      : leader === undefined
        ? "暂无人符合接城条件"
        : seats[leader.seat].guohao + (succession === "firstToReach" ? "同分先达到" : "暂领先");
  return (
    <CityDamageRanking
      title={regular ? `${title} · ${standing}` : title}
      entries={entries}
      seats={seats}
      forecast={forecast}
    />
  );
}

export function CityDamageRanking({
  title,
  entries,
  seats,
  forecast,
}: {
  title: string;
  entries: readonly CityDamageEntry[];
  seats: readonly BoardSeat[];
  forecast?: string;
}) {
  if (entries.length === 0 && forecast === undefined) return null;
  return (
    <section
      className="city-quick-damage"
      data-targeting={forecast === undefined ? undefined : true}
    >
      <h3>{title}</h3>
      {entries.length > 0 && (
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
                      width: `${(damage / entries[0].damage) * 100}%`,
                      backgroundColor: rgba(playerColor(seats[seat].colorIndex)),
                    }}
                  />
                </span>
                <strong>{damage} 点</strong>
              </div>
            </li>
          ))}
        </ol>
      )}
      {forecast !== undefined && <p>若生效，{forecast}</p>}
    </section>
  );
}
