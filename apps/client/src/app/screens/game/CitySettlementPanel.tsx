import { TreasureCardFace } from "@app/components/card/TreasureCardFace";
import type {
  BankruptcySettlement,
  CitySettlementReadout,
  CitySettlementRow,
  LandingCashSettlement,
  RoundSettlement,
  TreasureTradeSettlement,
} from "@app/fx/city-settlement";
import { fullDefenseOf } from "@dafung/core/engine/defense";
import { formatMoney } from "@dafung/core/engine/money";
import type { SeatBoard } from "@dafung/core/protocol/seat-queries";
import { TESTIDS } from "./testids";
import { TileThumb } from "./TileThumb";
import "./city-settlement-panel.css";

function signedMoney(amount: number): string {
  return `${amount >= 0 ? "+" : "−"}${formatMoney(Math.abs(amount))}`;
}

function CityReceipt({ row, board }: { row: CitySettlementRow; board: SeatBoard }) {
  const city = board.cities[row.tileIndex];
  const { holding, cash } = row;
  const owner = holding == null ? null : { ...board.seats[holding.seat], ...holding };
  return (
    <div className="city-settlement-row">
      {holding !== undefined && (
        <TileThumb city={{ ...city, owner }} className="city-settlement-thumb" />
      )}
      <div className="city-settlement-change">
        <p>
          {city.tile.name} · {row.change}
        </p>
        {owner !== null && (
          <p className="city-settlement-bonus">
            {owner.guohao} · {owner.level} 级 · 防御 {owner.defense}/{fullDefenseOf(owner.level)}
            {owner.shield !== undefined && ` · 护盾 ${owner.shield.points}`}
          </p>
        )}
        {cash.map((payment, index) => {
          const { seat, amount, kind } = payment;
          return (
            <p key={index} className={amount < 0 ? "text-danger" : "text-attr-cash"}>
              {kind === "capitalLoss" && "失去银子 · "}
              {kind === "damage" && "即时奖励 · "}
              {kind === "conquest" && "攻陷奖励 · "}
              {kind === "pool" && "结算分池 · "}
              {board.seats[seat].guohao} {signedMoney(amount)}
              {kind === "capitalLoss" && payment.toTreasury && " · 归国库"}
            </p>
          );
        })}
      </div>
    </div>
  );
}

export function CitySettlementPanel({
  readout,
  seatBoard,
}: {
  readout: CitySettlementReadout;
  seatBoard: SeatBoard;
}) {
  return (
    <section
      className="city-settlement-panel"
      data-testid={TESTIDS.citySettlement}
      aria-label="结算"
      aria-live="polite"
    >
      <ol className="city-settlement-entries">
        {readout.map((entry, index) => {
          switch (entry.kind) {
            case "city": {
              const previous = readout[index - 1];
              const showHeading = previous?.kind !== "city" || previous.origin !== entry.origin;
              const skill =
                entry.origin === "fireWall"
                  ? "火烧连营"
                  : entry.origin === "fireBlast"
                    ? "火攻"
                    : null;
              return (
                <li key={entry.id}>
                  {showHeading && (
                    <h2>
                      {entry.actorSeat !== null &&
                        (entry.origin === "jinnang" || skill !== null) &&
                        `${seatBoard.seats[entry.actorSeat].guohao} · `}
                      {skill ?? "城池结算"}
                    </h2>
                  )}
                  <CityReceipt row={entry} board={seatBoard} />
                </li>
              );
            }
            case "trade":
              return (
                <li key={entry.id}>
                  <TradeReceipt trade={entry} board={seatBoard} />
                </li>
              );
            case "landingCash":
              return (
                <li key={entry.id}>
                  <LandingReceipt cash={entry} board={seatBoard} />
                </li>
              );
            case "round":
              return (
                <li key={entry.id}>
                  <RoundReceipt round={entry} board={seatBoard} />
                </li>
              );
            case "bankruptcy":
              return (
                <li key={entry.id}>
                  <BankruptcyReceipt clearance={entry} board={seatBoard} />
                </li>
              );
            case "notice":
              return (
                <li key={entry.id} className="city-settlement-notice">
                  {entry.text}
                </li>
              );
          }
        })}
      </ol>
    </section>
  );
}

export function landingCashText(cash: LandingCashSettlement, board: SeatBoard): string {
  return `${board.seats[cash.seat].guohao} ${signedMoney(cash.amount)} · ${cash.reason === "stock" ? "商市行情" : "都城补给"}`;
}

function LandingReceipt({ cash, board }: { cash: LandingCashSettlement; board: SeatBoard }) {
  return (
    <p className="city-settlement-change">
      {cash.arrival !== null && `${board.cities[cash.arrival.tileIndex].tile.name} · `}
      {landingCashText(cash, board)}
    </p>
  );
}

function TradeReceipt({ trade, board }: { trade: TreasureTradeSettlement; board: SeatBoard }) {
  const { buyerSeat, sellerSeat, price, treasure, arrival } = trade;
  const buyer = board.seats[buyerSeat].guohao;
  const seller = board.seats[sellerSeat].guohao;
  return (
    <>
      <h2>珍宝成交{arrival !== null && ` · ${board.cities[arrival.tileIndex].tile.name}`}</h2>
      <div className="city-settlement-trade">
        <TreasureCardFace treasure={treasure} />
        <div className="city-settlement-change">
          <p>{buyer} 购得</p>
          <p className="text-attr-cash">
            {seller} {signedMoney(price)}
          </p>
          <p className="text-danger">
            {buyer} {signedMoney(-price)}
          </p>
        </div>
      </div>
    </>
  );
}

function BankruptcyReceipt({
  clearance,
  board,
}: {
  clearance: BankruptcySettlement;
  board: SeatBoard;
}) {
  const { arrival, seat, saleProceeds, cashAfter } = clearance;
  return (
    <>
      <h2>
        {arrival === null ? "清偿完成" : `${board.cities[arrival.tileIndex].tile.name} · 商市清算`}
      </h2>
      <p className="city-settlement-change">
        {board.seats[seat].guohao}
        {saleProceeds > 0 && ` · 变卖所得 ${formatMoney(saleProceeds)}`}
      </p>
      <p className="city-settlement-change">清偿后余银 {formatMoney(cashAfter)}</p>
    </>
  );
}

function RoundReceipt({ round, board }: { round: RoundSettlement; board: SeatBoard }) {
  const income = new Map<number, number>();
  for (const { seat, amount } of round.cash) income.set(seat, (income.get(seat) ?? 0) + amount);
  return (
    <div className="city-settlement-income">
      <h2>第 {round.number} 轮结算</h2>
      <p>守城收益</p>
      <ul>
        {Array.from(income, ([seat, amount]) => (
          <li key={seat}>
            {board.seats[seat].guohao} {signedMoney(amount)}
          </li>
        ))}
      </ul>
    </div>
  );
}
