import type { VictoryReason } from "@dafung/core/engine/authority";
import type { TileDef } from "@dafung/core/engine/board";
import type { BroadcastRecord } from "@dafung/core/engine/broadcast-record";
import { eventSeat } from "@dafung/core/engine/event-tiers";
import type { MatchStatistics } from "@dafung/core/engine/match-statistics";
import type { LogEvent } from "@dafung/core/engine/model";

interface FinalResult {
  players: { id: string; guohao: string; cash: number }[];
  winner: string | null;
  winReason: VictoryReason;
  statistics: MatchStatistics;
}

type Conquest = Extract<BroadcastRecord, { kind: "propertyDamaged" }> & {
  city: string;
  seat: number;
  successor: number | null;
};

interface TurnCash {
  seat: number;
  brief: string;
  before: number;
  amount: number;
  after: number;
}

/** 成交即结束本次落地。买卖双方的简报在技能派发后补写，货款实际在买家得宝前结清。 */
function tradeCashOrder(
  lines: readonly LogEvent[],
  trade: Extract<BroadcastRecord, { kind: "treasureTraded" }>,
  players: FinalResult["players"],
) {
  const { buyerSeat, sellerSeat, price, treasureId } = trade;
  const delivery = lines.findIndex((line) =>
    line.broadcast?.some(
      (fact) =>
        fact.kind === "treasureGained" && fact.seat === buyerSeat && fact.treasureId === treasureId,
    ),
  );
  const receipts = lines.slice(delivery + 1);
  const payment = receipts.find(
    (line) =>
      line.category === (trade.fromReserve ? "system" : "trade") &&
      line.player === players[buyerSeat].guohao &&
      line.amount === -price,
  );
  const proceeds = receipts.find(
    (line) =>
      line.category === "trade" &&
      line.player === players[sellerSeat].guohao &&
      line.amount === price,
  );
  if (delivery === -1 || !payment || !proceeds)
    throw new Error(`第 ${lines[0].turn} 回合缺少珍宝交割或收支记录。`);
  const ordered = lines.filter((line) => line !== payment && line !== proceeds);
  ordered.splice(delivery, 0, payment, proceeds);
  return ordered;
}

export function victoryCause(
  winReason: Exclude<VictoryReason, "None" | "aborted">,
  statistics: MatchStatistics,
) {
  if (winReason === "LastStanding") return "群雄尽灭";
  return statistics.duels.length > 0 ? "决胜拼点获胜" : "身价达标";
}

/** 终榜和本机归档共读座位公开日志。收付只记 amount，按公开事实核对交割顺序和归属。 */
export function readVictoryTurns(log: readonly LogEvent[], tiles: readonly TileDef[]) {
  const final = log.find((line) => line.category === "final");
  if (!final) throw new Error("没有终局记录，请确认对局已结束且已收到完整日志。");
  const { players, statistics, winner, winReason } = JSON.parse(final.detail) as FinalResult;
  if (winReason === "aborted") throw new Error("对局作废，胜负未分。");
  const victor = players.find((player) => player.id === winner);
  if (!victor || !statistics || (winReason !== "LastStanding" && winReason !== "TargetNetWorth"))
    throw new Error("缺少胜者、胜因或终局统计。");
  const balances = statistics.seats.map(({ economy }) => economy.startingCash);
  const earned = players.map(() => 0);
  const rows = new Map<number, LogEvent[]>();
  let sequence = 0;
  for (const line of log) {
    if (line.broadcast) {
      for (const fact of line.broadcast)
        if (fact.seq !== sequence++) throw new Error(`第 ${line.turn} 回合的公开记录不连续。`);
    }
    const group = rows.get(line.turn);
    if (group) group.push(line);
    else rows.set(line.turn, [line]);
    if (line === final) break;
  }
  const bankrupt = new Set<number>();
  const leaders = () => {
    const highest = Math.max(...balances.filter((_, seat) => !bankrupt.has(seat)));
    return players
      .filter((_, seat) => !bankrupt.has(seat) && balances[seat] === highest)
      .map(({ guohao }) => guohao)
      .join("、");
  };
  const turns = [];
  let targetReceipt: TurnCash | undefined;
  for (const [turn, lines] of rows) {
    const before = leaders();
    const cash: TurnCash[] = [];
    const conquests: Conquest[] = [];
    const exits: number[] = [];
    const income = new Map<number, number>();
    const facts: BroadcastRecord[] = [];
    for (const line of lines) if (line.broadcast) facts.push(...line.broadcast);
    const trade = facts.find((fact) => fact.kind === "treasureTraded");
    for (const line of trade ? tradeCashOrder(lines, trade, players) : lines) {
      if (line.amount === undefined) continue;
      const seat = players.findIndex(({ guohao }) => guohao === line.player);
      if (seat === -1) throw new Error(`收支缺少座位 ${line.player}`);
      const prior = balances[seat];
      const after = prior + line.amount;
      if (
        trade &&
        line.category === "trade" &&
        seat === trade.sellerSeat &&
        after !== trade.sellerCashAfter
      )
        throw new Error(`第 ${turn} 回合的珍宝实收与交割余额不符。`);
      balances[seat] = after;
      if (line.amount > 0) earned[seat] += line.amount;
      const receipt = { seat, brief: line.brief, before: prior, amount: line.amount, after };
      cash.push(receipt);
      // 只标记封盘胜者最后一次越过目标的那笔。途中达标又跌回不产生胜负。
      if (
        turn === final.turn &&
        winReason === "TargetNetWorth" &&
        players[seat].id === winner &&
        prior < statistics.targetCash &&
        after >= statistics.targetCash
      )
        targetReceipt = receipt;
    }
    if (turn === 0) continue;
    const start = facts.find((fact) => fact.kind === "turnStarted");
    if (!start) throw new Error(`缺少第 ${turn} 回合的行动者。`);
    for (const [index, fact] of facts.entries()) {
      if (fact.kind === "playerBankrupt") {
        const seat = eventSeat(players, fact);
        bankrupt.add(seat);
        exits.push(seat);
      }
      if (fact.kind === "cashChanged" && fact.reason === "city-income") {
        const seat = eventSeat(players, fact);
        income.set(seat, (income.get(seat) ?? 0) + fact.delta);
      }
      if (
        fact.kind !== "propertyDamaged" ||
        (fact.impact !== "capitalBreached" && fact.impact !== "conquest")
      )
        continue;
      const tile = tiles.find(({ propertyId }) => propertyId === fact.propertyId);
      if (!tile) throw new Error(`地图缺少第 ${turn} 回合的攻陷城池。`);
      const seat = eventSeat(players, fact);
      let successor: number | null = seat;
      if (fact.impact === "conquest") {
        const transfer = facts[index + 1];
        if (
          transfer?.kind !== "assetTransferred" ||
          transfer.propertyId !== fact.propertyId ||
          transfer.seat !== seat ||
          transfer.conquest !== fact.origin
        )
          throw new Error(`第 ${turn} 回合缺少攻陷归属记录。`);
        successor = transfer.toSeat;
      }
      conquests.push({ ...fact, city: tile.name, seat, successor });
    }
    const after = leaders();
    if (after !== before || conquests.length > 0 || turn === final.turn)
      turns.push({
        turn,
        round: lines[0].round,
        actor: eventSeat(players, start),
        before,
        after,
        cash,
        conquests,
        exits,
        income: Array.from(income, ([seat, amount]) => ({ seat, amount })),
      });
  }
  if (rows.size !== final.turn + 1 || !turns.length) throw new Error("缺少开局或实际回合记录。");
  for (const [seat, player] of players.entries()) {
    if (balances[seat] !== player.cash || earned[seat] !== statistics.seats[seat].economy.earned)
      throw new Error(`${player.guohao}的公开收支与终榜不符。`);
  }
  return { players, victor, winReason, statistics, targetReceipt, turns: turns.reverse() };
}
