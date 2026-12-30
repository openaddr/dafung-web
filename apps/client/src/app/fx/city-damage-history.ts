import type { StrikePlayback } from "./city-strike";
import type { BroadcastNotice } from "./broadcast-notice";
import type { CitySettlementRow, LandingCashSettlement, RoundSettlement } from "./city-settlement";
import type { ActionProgress, CapitalSupply, SeatChange } from "./presentation";
import { visibleStrikeAction } from "./action-visibility";
import { actionsInTurn, type PublicAction, type PublicActionGroup } from "./public-actions";
import { inspectedStrike } from "./settlement-reading";

export interface CityHit {
  readonly actionId: number;
  readonly id: number;
  readonly source: PublicAction["source"];
  readonly damage: NonNullable<CitySettlementRow["damage"]>;
  readonly protected: boolean;
  readonly borrowedCard?: string;
  readonly zeroCapitalLoss: boolean;
  readonly holding: Exclude<CitySettlementRow["holding"], undefined>;
  readonly conquest?: {
    reason: NonNullable<CitySettlementRow["conquest"]>["reason"];
    laterDepartures: readonly number[];
  };
  readonly cash: CitySettlementRow["cash"];
}

export interface CityAid extends Pick<CityHit, "actionId" | "id" | "source"> {
  aid: NonNullable<BroadcastNotice["cityAid"]>;
}

type CityPayment = Pick<CityHit, "actionId" | "id"> &
  (
    | { purchase: CitySettlementRow["cash"] }
    | { income: RoundSettlement["cash"][number] | LandingCashSettlement }
  );

export type CityTurnChange = CityHit | CityAid | CityPayment;

/** 投石、冲车一手只击一城，收牌看同一手已揭晓的原城主回执。 */
function borrowedCard(shown: PublicAction, damage: CityHit["damage"]) {
  if (damage.origin !== "jinnang") return undefined;
  for (const row of shown.receipts)
    if (row.kind === "notice" && row.seat === damage.seat && row.outcome?.kind === "borrow")
      return row.outcome.cardId;
  return undefined;
}

/** 点城与开疆拓土共用落印和归账时点。查阅过的同城行动可先于其他城结清。 */
export function revealedCityAction(
  action: PublicAction,
  playback: StrikePlayback,
  progress: ActionProgress | null,
  pendingSeats: readonly SeatChange[],
) {
  if (
    progress &&
    action.id > progress.actionId &&
    !(action.strike && inspectedStrike(action.strike.target))
  )
    return null;
  if (action.purchase && pendingSeats.some(({ purchase }) => purchase === action.purchase))
    return null;
  return visibleStrikeAction(action, playback, progress?.seq);
}

/** 实时与归座都从公开行动中逐城读取已经揭晓的回执。 */
export function readCityDamage(
  groups: readonly PublicActionGroup[],
  turn: number,
  tileIndex: number,
  playback: StrikePlayback,
  progress: ActionProgress | null,
  pendingSupplies: readonly CapitalSupply[] = [],
  pendingSeats: readonly SeatChange[] = [],
) {
  const changes: CityTurnChange[] = [];
  for (const action of actionsInTurn(groups, turn)) {
    const shown = revealedCityAction(action, playback, progress, pendingSeats);
    if (!shown) continue;
    for (const row of shown.receipts) {
      if (row.kind === "round" && row.complete) {
        const income = row.cash.find((payment) => payment.tileIndex === tileIndex);
        if (income) changes.push({ actionId: action.id, id: row.id, income });
      }
      if (
        row.kind === "landingCash" &&
        row.reason === "supply" &&
        row.arrival?.tileIndex === tileIndex &&
        !pendingSupplies.some((item) => item.seat === row.seat && item.turn === row.turn)
      )
        changes.push({ actionId: action.id, id: row.id, income: row });
      if (row.kind === "notice" && row.cityAid?.tileIndex === tileIndex)
        changes.push({ actionId: action.id, id: row.id, source: action.source, aid: row.cityAid });
      if (row.kind !== "city" || row.tileIndex !== tileIndex) continue;
      if (row.origin === undefined) {
        if (row.cash.some(({ kind }) => kind === "purchase"))
          changes.push({ actionId: action.id, id: row.id, purchase: row.cash });
        continue;
      }
      if (!row.damage || row.holding === undefined)
        throw new Error(`城池受击缺少当时城况：${tileIndex}`);
      // 见底到保旗之间，扣银回执尚未揭晓，不能把空列表读成零实扣。
      const inFlight =
        row.damage.impact === "capitalBreached" &&
        playback.pending.some(
          (payment) => payment.kind === "strikeResult" && payment.strike === action.strike?.target,
        );
      changes.push({
        actionId: action.id,
        id: row.id,
        // 同一次回合收尾可结算不同玩家留下的燃烧。每城只认当击的施火者。
        source:
          row.damage.origin === "burning"
            ? { kind: "settlement", seat: row.damage.sourceSeat }
            : action.source,
        damage: row.damage,
        protected: row.damage.protected,
        borrowedCard: borrowedCard(shown, row.damage),
        zeroCapitalLoss:
          row.damage.impact === "capitalBreached" &&
          !inFlight &&
          !row.cash.some(({ kind }) => kind === "capitalLoss"),
        holding: row.holding,
        conquest: row.conquest && {
          reason: row.conquest.reason,
          // 回查时有人已经出局。只撤去交接之后才发生的破产印。
          laterDepartures: groups.flatMap(({ actions }) =>
            actions.flatMap(({ id, bankruptcy }) =>
              bankruptcy && id > action.id ? [bankruptcy.seat] : [],
            ),
          ),
        },
        cash: row.cash,
      });
    }
  }
  return { changes, hits: changes.filter((row) => "damage" in row) };
}
