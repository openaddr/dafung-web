import { TreasureCardFace } from "@app/components/card/TreasureCardFace";
import { useFxStore } from "@app/fx/fxStore";
import { deliveredTreasure, type TreasureTradeSettlement } from "@app/fx/city-settlement";
import type { StrikePlayback } from "@app/fx/city-strike";
import { visibleStrikeAction, visibleTradeUpgrade } from "@app/fx/action-visibility";
import type { PublicAction, PublicActionGroup } from "@app/fx/public-actions";
import type { GameSnapshot } from "@app/store/gameStore";
import { tileIndexOfProperty, type Board } from "@dafung/core/engine/board";
import { formatCashChange, formatMoney } from "@dafung/core/engine/money";
import { treasureCatalogEntryOf, type TreasureDef } from "@dafung/core/engine/treasures";
import { Sym } from "../shared/Sym";
import { MatchSeal } from "./MatchHeading";
import { TESTIDS } from "./testids";

export type BoardTrade = {
  tileIndex: number;
  sellerSeat: number;
  buyerSeat: number;
  upgrade?: PublicAction["tradeUpgrade"];
} & (
  | { kind: "waiting" }
  | { kind: "refused" }
  | { kind: "returned"; treasure: TreasureDef; sweptCash: number }
  | { kind: "reserved"; treasure: TreasureDef; price: number; cash: number }
  | ({ kind: "paid"; fromReserve: boolean } & Pick<
      TreasureTradeSettlement,
      "treasure" | "price" | "income"
    >)
);

/** 城主尚未答复时没有收付回执。沙盘和查城只读公开的来访和托管，不取本席草选。 */
export function pendingTrade(
  snapshot: GameSnapshot,
  tileIndex: number,
  groups: readonly PublicActionGroup[],
  playback: StrikePlayback,
): BoardTrade {
  const { treasureVisitor, pendingDebt, activeIndex, turnNumber } = snapshot;
  if (treasureVisitor === null) throw new Error("珍宝交易缺少来访记录");
  const visit = { tileIndex, sellerSeat: treasureVisitor.ownerIdx, buyerSeat: activeIndex };
  if (pendingDebt === null) return { ...visit, kind: "waiting" };
  if (pendingDebt.reservedTreasureId === null) throw new Error("珍宝交易待付款缺少托管珍宝");
  return {
    ...visit,
    kind: "reserved",
    treasure: treasureCatalogEntryOf(pendingDebt.reservedTreasureId),
    price: pendingDebt.amount,
    cash: snapshot.players[activeIndex].cash,
    upgrade: visibleTradeUpgrade(groups, turnNumber, playback),
  };
}

/** 在途铜钱仍带着完整交割事件，只有可见回执里出现的成交才算付清。 */
export function tradeResult(visible: PublicAction): BoardTrade | null {
  const { visit, refusedBy, bankruptcy, receipts, tradeUpgrade } = visible;
  if (!visit) return null;
  const parties = {
    tileIndex: visit.tileIndex,
    sellerSeat: visit.sellerSeat,
    buyerSeat: visit.seat,
  };
  if (refusedBy !== undefined) return { kind: "refused", ...parties };
  if (bankruptcy?.returned)
    return {
      kind: "returned",
      ...parties,
      treasure: bankruptcy.returned,
      sweptCash: bankruptcy.sweptCash,
      upgrade: tradeUpgrade,
    };
  const trade = deliveredTreasure(receipts);
  if (!trade || trade.arrival === null) return null;
  return {
    ...trade,
    kind: "paid",
    tileIndex: trade.arrival.tileIndex,
    fromReserve: visible.trade!.payment.fromReserve,
    upgrade: tradeUpgrade,
  };
}

/** 落城后只读公开交涉。归账和明细同拍，下一次出牌或行军让出亮牌位置。 */
export function useBoardTrade(
  snapshot: GameSnapshot,
  board: Board,
  groups: readonly PublicActionGroup[],
): BoardTrade | null {
  const progress = useFxStore((state) => state.progress);
  const playback = useFxStore((state) => state.strike);
  const moving = useFxStore((state) => state.marchReadout?.stage === "moving");
  const prelude = useFxStore((state) => state.victoryPresentation?.phase === "prelude");
  if ((snapshot.phase !== "Playing" && !prelude) || moving || snapshot.pendingReaction) return null;
  const { treasureVisitor } = snapshot;
  const turn = progress === null ? snapshot.turnNumber : progress.turn;
  if (treasureVisitor !== null && turn === snapshot.turnNumber) {
    return pendingTrade(
      snapshot,
      tileIndexOfProperty(board, treasureVisitor.propertyId),
      groups,
      playback,
    );
  }
  for (const group of groups) {
    if (group.turn < turn - (prelude ? 0 : 1)) break;
    if (group.kind !== "turn") continue;
    for (const action of group.actions) {
      if (progress && action.id > progress.actionId) continue;
      if (action.source.kind === "settlement") continue;
      if (action.source.kind !== "trade") return null;
      return tradeResult(visibleStrikeAction(action, playback, progress?.seq));
    }
  }
  return null;
}

function tradeReading(transfer: BoardTrade, seller: string, buyer: string) {
  switch (transfer.kind) {
    case "waiting":
      return { label: `${buyer}来访，等待城主${seller}决定是否交易`, mark: <span>…</span> };
    case "refused":
      return {
        label: `${seller}拒绝向${buyer}出售珍宝`,
        mark: <Sym name="close" size={18} className="text-danger" />,
      };
    case "reserved":
      return {
        label: `${transfer.treasure.name}托管，${buyer}待付${seller} ${formatMoney(transfer.price)}，现银 ${formatMoney(transfer.cash)}，还差 ${formatMoney(transfer.price - transfer.cash)}`,
        mark: (
          <svg
            viewBox="0 0 20 20"
            width="20"
            height="20"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            aria-hidden
          >
            <rect x="3" y="8" width="14" height="10" rx="2" />
            <path d="M6 8V6a4 4 0 0 1 8 0v2m-4 4v3" />
          </svg>
        ),
      };
    case "returned":
      return {
        label: `${buyer}破产，未成交，${transfer.treasure.name}归还牌堆，${seller}收余银 ${formatMoney(transfer.sweptCash)}`,
        mark: (
          <svg
            viewBox="0 0 24 24"
            width="24"
            height="24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            aria-hidden
          >
            <path d="M12 1v10m-4-4 4 4 4-4M6 11l-4 2 10 4 10-4-4-2M2 16l10 4 10-4M2 19l10 4 10-4" />
          </svg>
        ),
      };
    case "paid":
      return {
        label: `${seller}交付${transfer.treasure.name}给${buyer}，实收${buyer} ${formatMoney(transfer.price)}`,
        mark: <Sym name="back" className="rotate-180" size={18} />,
      };
  }
}

export function StolenTreasure({
  snapshot,
  victimSeat,
  thiefSeat,
  treasure,
}: {
  snapshot: GameSnapshot;
  victimSeat: number;
  thiefSeat: number;
  treasure: TreasureDef;
}) {
  const victim = snapshot.players[victimSeat];
  const thief = snapshot.players[thiefSeat];
  return (
    <div
      className="treasure-transfer"
      role="img"
      aria-label={`${thief.guohao}从${victim.guohao}窃得${treasure.name}`}
      data-testid={TESTIDS.treasureTransfer}
    >
      <TreasureCardFace treasure={treasure} />
      <MatchSeal player={victim} />
      <Sym name="back" className="rotate-180" size={18} />
      <MatchSeal player={thief} />
    </div>
  );
}

export function TreasureTransfer({
  transfer,
  snapshot,
  city,
}: {
  transfer: BoardTrade;
  snapshot: GameSnapshot;
  city: string;
}) {
  const { sellerSeat, buyerSeat, kind, upgrade } = transfer;
  const seller = snapshot.players[sellerSeat];
  const buyer = snapshot.players[buyerSeat];
  const { label, mark } = tradeReading(transfer, seller.guohao, buyer.guohao);
  const income =
    kind === "paid"
      ? transfer.income.map(
          ({ seat, skill, amount }) =>
            `${snapshot.players[seat].guohao}${skill} ${formatCashChange(amount)}`,
        )
      : [];
  const cityLabel = !upgrade ? city : kind === "returned" ? upgrade.retained : upgrade.completed;
  return (
    <div
      className="treasure-transfer"
      role="img"
      data-trade={kind}
      aria-label={[cityLabel, label, ...income].join("，")}
      data-testid={TESTIDS.treasureTransfer}
    >
      {"treasure" in transfer ? (
        <TreasureCardFace treasure={transfer.treasure} />
      ) : (
        <svg
          width="32"
          height="32"
          viewBox="0 0 32 32"
          stroke="currentColor"
          fill="none"
          strokeWidth="1.5"
          aria-hidden
        >
          <path d="M2 13 6 6h20l4 7v13H2ZM2 13h28M8 6l-2 7v13M24 6l2 7v13M13 13v5l3 2 3-2v-5" />
        </svg>
      )}
      <div className="grid justify-items-center gap-1">
        <span>
          {city}
          {upgrade &&
            (kind === "returned"
              ? ` 保留 ${upgrade.level} 级`
              : ` ${upgrade.previous}→${upgrade.level} 级`)}
        </span>
        <div className="flex items-center gap-1">
          <MatchSeal player={seller} />
          {mark}
          <MatchSeal player={buyer} />
        </div>
        {kind === "reserved" && (
          <div className="flex gap-2">
            <span className="text-paper">
              {transfer.cash}/{formatMoney(transfer.price)}
            </span>
            <span className="text-danger">差 {formatMoney(transfer.price - transfer.cash)}</span>
          </div>
        )}
        {kind === "paid" && (
          <div className="flex gap-2">
            <span className="text-money">{formatCashChange(transfer.price)}</span>
            <span className="text-danger">{formatCashChange(-transfer.price)}</span>
          </div>
        )}
        {income.map((item) => (
          <span className="text-money" key={item}>
            {item}
          </span>
        ))}
        {kind === "returned" && (
          <span>
            余银{" "}
            {transfer.sweptCash === 0 ? (
              formatMoney(0)
            ) : (
              <span className="text-money">{formatCashChange(transfer.sweptCash)}</span>
            )}
          </span>
        )}
      </div>
    </div>
  );
}
