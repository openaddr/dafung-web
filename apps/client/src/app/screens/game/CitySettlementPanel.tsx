import { useId } from "react";
import type { CitySettlementRow, RoundSettlement } from "@app/fx/city-settlement";
import { useFxStore } from "@app/fx/fxStore";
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
  const immediate = cash.filter(({ kind }) => kind === "purchase" || kind === "damage");
  const conquest = cash.filter(({ kind }) => kind === "conquest");
  const pool = cash.filter(({ kind }) => kind === "pool");
  const listed = (payments: typeof cash) =>
    payments
      .map(({ seat, amount }) => `${board.seats[seat].guohao} ${signedMoney(amount)}`)
      .join("，");
  return (
    <li className="city-settlement-row">
      {holding !== undefined && (
        <TileThumb city={{ ...city, owner }} className="city-settlement-thumb" />
      )}
      <div className="city-settlement-change">
        <p>
          {city.tile.name} · {row.change}
          {immediate.length > 0 && (
            <span className={immediate[0].amount < 0 ? "text-danger" : "text-attr-cash"}>
              ，{listed(immediate)}
            </span>
          )}
        </p>
        {holding != null && (
          <span className="sr-only">
            {holding.level} 级，防御 {holding.defense}/{fullDefenseOf(holding.level)}
          </span>
        )}
        {conquest.length > 0 && (
          <p className="city-settlement-bonus">攻陷奖励 · {listed(conquest)}</p>
        )}
        {pool.length > 0 && <p className="city-settlement-bonus">结算分池 · {listed(pool)}</p>}
      </div>
    </li>
  );
}

export function CitySettlementPanel({ seatBoard }: { seatBoard: SeatBoard }) {
  const readout = useFxStore((state) => state.citySettlement);
  const titleId = useId();
  if (readout === null) return null;
  const { rows, rounds, notice } = readout;
  const showCityHeading = rows.length > 0 || notice !== null;
  const fireWall = rows.length > 0 && rows.every(({ origin }) => origin === "fireWall");
  const title = fireWall ? "火烧连营" : "城池结算";

  return (
    <section
      className="city-settlement-panel"
      data-testid={TESTIDS.citySettlement}
      aria-labelledby={titleId}
      aria-live="polite"
    >
      {showCityHeading && <h2 id={titleId}>{title}</h2>}
      {notice !== null && <p className="city-settlement-notice">{notice}</p>}
      {rows.length > 0 && (
        <ul className="city-settlement-cities">
          {rows.map((row) => (
            <CityReceipt key={row.id} row={row} board={seatBoard} />
          ))}
        </ul>
      )}
      {rounds.map((round, index) => (
        <RoundReceipt
          key={round.number}
          round={round}
          board={seatBoard}
          headingId={!showCityHeading && index === 0 ? titleId : undefined}
        />
      ))}
    </section>
  );
}

function RoundReceipt({
  round,
  board,
  headingId,
}: {
  round: RoundSettlement;
  board: SeatBoard;
  headingId: string | undefined;
}) {
  const income = new Map<number, number>();
  for (const { seat, amount } of round.cash) income.set(seat, (income.get(seat) ?? 0) + amount);
  const Heading = headingId === undefined ? "h3" : "h2";
  return (
    <div className="city-settlement-income">
      <Heading id={headingId}>第 {round.number} 轮结算</Heading>
      <p>{round.complete && income.size === 0 ? "本轮无守城收益" : "守城收益"}</p>
      {income.size > 0 && (
        <ul>
          {Array.from(income, ([seat, amount]) => (
            <li key={seat}>
              {board.seats[seat].guohao} {signedMoney(amount)}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
