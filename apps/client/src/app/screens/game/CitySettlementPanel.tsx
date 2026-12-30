import { TreasureCardFace } from "@app/components/card/TreasureCardFace";
import { cityDamageComparison, cityLevelReading } from "@app/fx/city-settlement";
import { CITY_REWARD_NAMES, CityRewardIcon } from "@app/fx/CityRewardMarks";
import type {
  BankruptcySettlement,
  CitySettlementReadout,
  CitySettlementRow,
  LandingCashSettlement,
  RoundSettlement,
  TreasureTradeSettlement,
} from "@app/fx/city-settlement";
import { shieldPointsOf } from "@dafung/core/engine/city-shield";
import { fullDefenseOf } from "@dafung/core/engine/defense";
import { formatMoney } from "@dafung/core/engine/money";
import type { BoardSeat, SeatBoard } from "@dafung/core/protocol/seat-queries";
import { TESTIDS } from "./testids";
import { TileThumb } from "./TileThumb";

export function signedMoney(amount: number): string {
  return `${amount >= 0 ? "+" : "−"}${formatMoney(Math.abs(amount))}`;
}

/** 上沿和播报共用本笔的前后值，后续受击、护盾到期不改写旧回执。 */
export function upgradeSummary(
  { tileIndex, previous, holding }: CitySettlementRow,
  board: SeatBoard,
) {
  if (!previous || !holding || previous.level >= holding.level) return null;
  const before = `${previous.defense}/${fullDefenseOf(previous.level)}`;
  const after = `${holding.defense}/${fullDefenseOf(holding.level)}`;
  const shield = holding.shield === undefined ? "" : ` · 护盾 ${shieldPointsOf(holding.shield)}`;
  return {
    seat: board.seats[holding.seat],
    title: `${board.cities[tileIndex].tile.name} ${previous.level}→${holding.level} 级`,
    secondary: `防 ${before}→${after}${shield}`,
  };
}

function ReceiptAmount({ amount }: { amount: number }) {
  return (
    <span className={amount < 0 ? "text-danger" : "text-attr-cash"}>{signedMoney(amount)}</span>
  );
}

export function CityPayments({
  cash,
  seats,
}: {
  cash: CitySettlementRow["cash"];
  seats: readonly BoardSeat[];
}) {
  return cash.map((payment, index) => {
    const { seat, amount, kind } = payment;
    return (
      <p key={index}>
        {kind === "purchase" && "购地 · "}
        {kind === "capitalLoss" && "失去银子 · "}
        {kind !== "purchase" && kind !== "capitalLoss" && (
          <>
            <CityRewardIcon kind={kind} /> {CITY_REWARD_NAMES[kind]} ·{" "}
          </>
        )}
        {seats[seat].guohao} <ReceiptAmount amount={amount} />
        {kind === "capitalLoss" && payment.toTreasury && " · 归国库"}
      </p>
    );
  });
}

function CityReceipt({ row, board }: { row: CitySettlementRow; board: SeatBoard }) {
  const city = board.cities[row.tileIndex];
  const { holding, previous, cash, conquest } = row;
  const source = row.actorSeat === null ? null : board.seats[row.actorSeat].guohao;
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
        {conquest && (
          <p>
            {board.seats[conquest.formerOwner].guohao} 防 {conquest.previousDefense}→0
            {source !== null && row.actorSeat !== holding?.seat && ` · ${source}最后一击`}
            {conquest.decision && owner && (
              <> · 累计伤害 {cityDamageComparison(conquest.decision, owner.guohao, source)}</>
            )}
          </p>
        )}
        {owner !== null && (
          <p className="city-settlement-bonus">
            {owner.guohao} ·{" "}
            {previous
              ? `${cityLevelReading(previous.level, previous.defense)}${previous.level > owner.level ? " → 0" : ""} → ${cityLevelReading(owner.level, owner.defense)}`
              : `${owner.level} 级 · 防御 ${owner.defense}/${fullDefenseOf(owner.level)}`}
            {owner.shield !== undefined && ` · 护盾 ${shieldPointsOf(owner.shield)}`}
          </p>
        )}
        <CityPayments cash={cash} seats={board.seats} />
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
    <div className="city-settlement-panel" data-testid={TESTIDS.citySettlement}>
      <ol className="broadcast-facts city-settlement-entries">
        {readout.map((entry) => {
          switch (entry.kind) {
            case "city":
              return (
                <li key={entry.id}>
                  <CityReceipt row={entry} board={seatBoard} />
                </li>
              );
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
              return <li key={entry.id}>{entry.text}</li>;
          }
        })}
      </ol>
    </div>
  );
}

function LandingReceipt({ cash, board }: { cash: LandingCashSettlement; board: SeatBoard }) {
  return (
    <p className="city-settlement-change">
      {cash.arrival !== null && `${board.cities[cash.arrival.tileIndex].tile.name} · `}
      {board.seats[cash.seat].guohao} <ReceiptAmount amount={cash.amount} />
      {cash.reason === "stock" ? " · 商市行情" : " · 都城补给"}
    </p>
  );
}

function TradeReceipt({ trade, board }: { trade: TreasureTradeSettlement; board: SeatBoard }) {
  const { buyerSeat, sellerSeat, price, treasure, arrival } = trade;
  const buyer = board.seats[buyerSeat].guohao;
  const seller = board.seats[sellerSeat].guohao;
  return (
    <div className="city-settlement-trade">
      <TreasureCardFace treasure={treasure} />
      <div className="city-settlement-change">
        <p>
          {arrival !== null && `${board.cities[arrival.tileIndex].tile.name} · `}
          {buyer} 购得
        </p>
        <p>
          {buyer} <ReceiptAmount amount={-price} />
        </p>
        <p>
          {seller} <ReceiptAmount amount={price} />
        </p>
      </div>
    </div>
  );
}

function BankruptcyReceipt({
  clearance,
  board,
}: {
  clearance: BankruptcySettlement;
  board: SeatBoard;
}) {
  const { seat, amountPaid, saleProceeds, cashAfter } = clearance;
  return (
    <>
      <p className="city-settlement-change">
        {board.seats[seat].guohao} · 清偿 {formatMoney(amountPaid)}
        {saleProceeds > 0 && ` · 变卖所得 ${formatMoney(saleProceeds)}`}
      </p>
      <p className="city-settlement-change">清偿后余银 {formatMoney(cashAfter)}</p>
    </>
  );
}

export function RoundIncome({ round, board }: { round: RoundSettlement; board: SeatBoard }) {
  const income = new Map<number, number>();
  for (const { seat, amount } of round.cash) income.set(seat, (income.get(seat) ?? 0) + amount);
  return (
    <span className="city-settlement-income">
      {Array.from(income, ([seat, amount]) => (
        <span key={seat} className="whitespace-nowrap">
          {board.seats[seat].guohao} <ReceiptAmount amount={amount} />
        </span>
      ))}
    </span>
  );
}

function RoundReceipt({ round, board }: { round: RoundSettlement; board: SeatBoard }) {
  return (
    <div>
      <p>守城收益</p>
      <RoundIncome round={round} board={board} />
      <ul className="broadcast-facts" aria-label="逐城收益">
        {round.cash.map(({ seat, tileIndex, level, amount }) => (
          <li key={tileIndex}>
            {board.seats[seat].guohao} · {board.cities[tileIndex].tile.name} {level} 级{" "}
            <ReceiptAmount amount={amount} />
          </li>
        ))}
      </ul>
    </div>
  );
}
