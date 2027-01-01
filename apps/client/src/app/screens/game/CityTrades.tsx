import type { ContextType } from "react";
import { visibleActions, visibleStrikeAction } from "@app/fx/action-visibility";
import { useFxStore } from "@app/fx/fxStore";
import { liveTurnGroups } from "@app/fx/public-actions";
import { formatCashChange, formatMoney } from "@dafung/core/engine/money";
import { TREASURE_TRADE_LABELS } from "@dafung/core/engine/treasure-trade";
import type { BoardSeat, SeatCity } from "@dafung/core/protocol/seat-queries";
import type { CityInspectionContext } from "./city-inspection";
import { MatchSeal } from "./MatchHeading";
import { TradeModeMark, tradeResult, type BoardTrade } from "./TreasureTransfer";

type CityTrade =
  | BoardTrade
  | {
      kind: "upgraded";
      sellerSeat: number;
      buyerSeat: number;
      upgrade: NonNullable<BoardTrade["upgrade"]>;
    };

export function CityTrades({
  city,
  seats,
  inspection: { groups, turn, progress, pendingTrade, playback },
}: {
  city: SeatCity;
  seats: readonly BoardSeat[];
  inspection: NonNullable<ContextType<typeof CityInspectionContext>>;
}) {
  const { first, turns } = liveTurnGroups(visibleActions(groups, progress), turn);
  const moving = useFxStore((state) => state.marchReadout?.stage === "moving");
  const rows: { id: number | string; turn: number; trade: CityTrade }[] = [];
  if (!moving && pendingTrade?.tileIndex === city.tile.index)
    rows.push({ id: "pending", turn, trade: pendingTrade });
  for (const group of turns) {
    for (const action of group.actions) {
      if (action.visit?.tileIndex !== city.tile.index) continue;
      const visible = visibleStrikeAction(action, playback, progress?.seq);
      const trade = tradeResult(visible, playback, progress?.seq);
      if (trade) rows.push({ id: action.id, turn: action.visit.turn, trade });
      // 货款起飞前只列已揭晓的升级，挂债时合入托管行。
      else if (visible.tradeUpgrade && !(pendingTrade && action.visit.turn === turn))
        rows.push({
          id: action.id,
          turn: action.visit.turn,
          trade: {
            kind: "upgraded",
            sellerSeat: action.visit.sellerSeat,
            buyerSeat: action.visit.seat,
            upgrade: visible.tradeUpgrade,
          },
        });
    }
  }
  if (!rows.length) return null;
  return (
    <section className="city-turn-detail">
      <h3>珍宝交涉 · 第 {first === turn ? turn : `${first} 至 ${turn}`} 回合</h3>
      <ol aria-label="本城交涉">
        {rows.map(({ id, turn, trade }) => (
          <li key={id}>
            <p className="city-trade-parties">
              <span>第 {turn} 回合</span>
              <span>
                城主
                <MatchSeal player={seats[trade.sellerSeat]} />
              </span>
              <span>
                访客
                <MatchSeal player={seats[trade.buyerSeat]} />
              </span>
            </p>
            {"mode" in trade && (
              <p className="trade-mode-title text-gold">
                <TradeModeMark mode={trade.mode} />
                {TREASURE_TRADE_LABELS[trade.mode]}
                {trade.kind === "paid" && !trade.fromReserve && " · 直接付清"}
              </p>
            )}
            {"saleProceeds" in trade && trade.saleProceeds > 0 && (
              <p>
                {seats[trade.buyerSeat].guohao}变卖{" "}
                <span className="text-money">{formatCashChange(trade.saleProceeds)}</span>
                {trade.kind === "paid" && " · 付清"}
              </p>
            )}
            {trade.kind === "waiting" && <p>等待城主答复</p>}
            {trade.kind === "refused" && <p>城主拒售</p>}
            {trade.kind === "reserved" && (
              <p>
                {trade.treasure.name}托管中 · 访客待付 {formatMoney(trade.price)}
              </p>
            )}
            {trade.kind === "paying" && (
              <p>
                货款 {formatMoney(trade.price)} 在途 · {trade.treasure.name}待交割
              </p>
            )}
            {trade.kind === "paid" && (
              <>
                <p>
                  {seats[trade.buyerSeat].guohao}得{trade.treasure.name}
                </p>
                <p>
                  {seats[trade.sellerSeat].guohao}收货款{" "}
                  <span className="text-money">{formatCashChange(trade.price)}</span>
                </p>
                {[...trade.income, ...trade.lossIncome].map(({ seat, skill, amount }) => (
                  <p key={`${seat}/${skill}`}>
                    {seats[seat].guohao}
                    {skill} <span className="text-money">{formatCashChange(amount)}</span>
                  </p>
                ))}
              </>
            )}
            {trade.kind === "returned" && (
              <>
                <p>
                  {seats[trade.buyerSeat].guohao}破产 · {trade.treasure.name}未成交，退回牌堆
                </p>
                <p>
                  {seats[trade.sellerSeat].guohao}收余银{" "}
                  {trade.sweptCash === 0 ? (
                    formatMoney(0)
                  ) : (
                    <span className="text-money">{formatCashChange(trade.sweptCash)}</span>
                  )}
                  {trade.treasureCount > 0 && (
                    <>
                      {" "}
                      · 珍宝 <span className="text-money">+{trade.treasureCount} 件</span>
                    </>
                  )}
                </p>
              </>
            )}
            {trade.upgrade && (
              <p>{trade.kind === "returned" ? trade.upgrade.retained : trade.upgrade.completed}</p>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}
