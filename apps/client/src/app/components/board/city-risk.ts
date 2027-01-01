import { shieldPointsOf } from "@dafung/core/engine/city-shield";
import type { BoardSeat, SeatBoard } from "@dafung/core/protocol/seat-queries";
import type { CashStandings } from "@app/screens/game/cash-standings";
import type { BurningRisk } from "./burning-risk";
import { cityBurnTurnsRemaining } from "./city-scene";

/** 盾防合计未及防御条第一道短刻时才单独提醒低防。 */
export const DEFENSE_TICK = 5;

export type CityRisk =
  | { tileIndex: number; kind: "fire" | "low"; rank: string | null }
  | { tileIndex: number; kind: "debt"; buyer: BoardSeat; amount: number; gap: number };

/** 到达和托管均已公开才关联交易城。金额取本笔应付和现银，变卖预选不影响缺口。 */
export function tradeDebtRisk(tileIndex: number, buyer: BoardSeat, amount: number): CityRisk {
  return { tileIndex, kind: "debt", buyer, amount, gap: amount - buyer.cash };
}

/** 只比较当前城匾和左翼已揭晓的读数。旧火保城机会由 burningRisks 按结算顺序分配。 */
export function primaryCityRisk(
  cities: SeatBoard["cities"],
  standings: CashStandings,
  fires: ReadonlyMap<number, BurningRisk> | undefined,
): CityRisk | null {
  if (!standings) return null;
  const candidates = [];
  for (const { owner, capital, tile } of cities) {
    if (!owner || owner.defense === 0) continue;
    const standing = standings[owner.seat];
    if (!standing) continue;
    const points = owner.defense + shieldPointsOf(owner.shield);
    const fire = fires?.get(tile.index);
    const breach = fire === "breach" || fire === "protection";
    const turns = owner.burning ? cityBurnTurnsRemaining(owner.burning.progress) : 0;
    const due = fire === "defense" && turns === 1;
    if (!breach && !due && points >= DEFENSE_TICK) continue;
    candidates.push({
      tileIndex: tile.index,
      burning: breach || due,
      breach,
      turns: breach || due ? turns : 0,
      capital: capital !== null,
      standing,
      points,
    });
  }
  // 可能破防、到期扣防、其余低防。相同期限优先都城，再看领跑和最近追赶席。
  candidates.sort(
    (a, b) =>
      Number(b.breach) - Number(a.breach) ||
      Number(b.burning) - Number(a.burning) ||
      a.turns - b.turns ||
      Number(b.capital) - Number(a.capital) ||
      Number(b.standing.lead !== null) - Number(a.standing.lead !== null) ||
      Number(b.standing.chase !== null) - Number(a.standing.chase !== null) ||
      a.points - b.points,
  );
  if (!candidates.length) return null;
  const { tileIndex, burning, standing } = candidates[0];
  return {
    tileIndex,
    kind: burning ? "fire" : "low",
    rank: standing.chase === null ? standing.lead : "最近追赶者",
  };
}
