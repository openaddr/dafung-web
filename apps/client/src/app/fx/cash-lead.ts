import { formatCashChange, formatMoney } from "@dafung/core/engine/money";
import type { SeatPresentationPlayer } from "@dafung/core/protocol/seat-record";
import { Motion } from "@dafung/core/engine/theme";
import { CITY_REWARD_NAMES } from "./settlement-receipt";
import type { SkillIncomeSource } from "./presentation";
import type { BroadcastNotice } from "./broadcast-notice";
import type { PublicAction, PublicActionGroup } from "./public-actions";
import { receiptCash, readCashVisibility, type CashPlayback } from "./cash-visibility";
import { settlementCash } from "./settlement-reading";
import { orderedCashReceipts } from "./skill-income";
import { cashLeaders, racingCash } from "@app/screens/game/cash-standings";

// 比 --dur-fx 浮字动画提前 50ms 一起清理金额和领跑提示，避免闪尾。
export const CASH_FEEDBACK_MS = Motion.dur.fx - 50;
type CashSeat = Pick<SeatPresentationPlayer, "guohao" | "cash" | "isBankrupt">;

interface CashSource {
  kind:
    | "city"
    | "purchase"
    | "round"
    | "supply"
    | "stock"
    | "trade"
    | "bankruptcy"
    | "levy"
    | "skill"
    | "notice";
  skillSeq?: number;
  mark?: SkillIncomeSource["kind"];
}

function skillMark(trigger: BroadcastNotice["trigger"]): CashSource["mark"] {
  if (trigger?.loss) return "loss";
  if (trigger?.gain) return "treasure";
  switch (trigger?.moment) {
    case "MarchPassedCity":
      return "city";
    case "JinnangAnnounced":
      return "card";
    case "DieRolled":
      return "die";
  }
  return undefined;
}

interface Payment extends CashSource {
  id: string;
  actionId: number;
  group: PublicActionGroup;
  title: string;
  city?: keyof typeof cityTitles;
  amounts: readonly { seat: number; amount: number }[];
}

const cityTitles = {
  purchase: "购地",
  ...CITY_REWARD_NAMES,
  capitalLoss: "都城失守",
};

/** 只在本次新增或续写的行动中读取收付。逐城与逐笔奖励可能分批揭晓，行号内仍要区分。 */
function readPayments(
  action: PublicAction,
  group: PublicActionGroup,
  deferred?: ReturnType<typeof readCashVisibility>["deferred"],
) {
  const { id, source, receipts, bankruptcy } = action;
  const fresh: Payment[] = [];
  const add = (
    key: string,
    title: string,
    amounts: Payment["amounts"],
    details: CashSource & Pick<Payment, "city">,
  ) => {
    if (!amounts.length) return;
    fresh.push({ id: `${id}/${key}`, actionId: id, group, title, amounts, ...details });
  };
  type Row = PublicAction["receipts"][number];
  const pay = (row: Extract<Row, { kind: "trade" | "bankruptcy" }>) =>
    add(
      String(row.id),
      row.kind === "trade" ? `${row.treasure.name}成交` : "清偿",
      receiptCash(row),
      { kind: row.kind },
    );
  const notice = (row: Extract<Row, { kind: "notice" }>) => {
    const title =
      row.cashReason === "levyAll" && source.kind === "jinnang"
        ? source.cardId
        : row.trigger
          ? row.trigger.name
          : row.title;
    if (row.cashReason === "skill") {
      if (row.seq === undefined) throw new Error("技能收入缺少公开序号");
      add(String(row.id), title, receiptCash(row), {
        kind: "skill",
        skillSeq: row.seq,
        mark: skillMark(row.trigger),
      });
    } else {
      add(String(row.id), title, receiptCash(row), {
        kind: row.cashReason === "levyAll" ? "levy" : "notice",
      });
    }
  };
  for (const [row, part] of orderedCashReceipts(receipts)) {
    const key = String(row.id);
    switch (row.kind) {
      case "city": {
        const item = row.cash[part];
        if (deferred?.has(item)) continue;
        add(`${key}/${item.kind}/${item.seat}`, cityTitles[item.kind], [item], {
          // 购地实付独立于接城奖励。连营等同一击的多城奖励仍按席合计。
          kind: item.kind === "purchase" ? "purchase" : "city",
          city: item.kind,
        });
        break;
      }
      case "round":
        for (const item of row.cash)
          add(`${key}/${item.tileIndex}`, "守城收益", [item], { kind: "round" });
        break;
      case "landingCash":
        add(key, row.reason === "supply" ? "都城补给" : "商市行情", receiptCash(row), {
          kind: row.reason,
        });
        break;
      case "notice":
        notice(row);
        break;
      case "trade":
      case "bankruptcy":
        pay(row);
        break;
    }
  }
  if (bankruptcy) add("sweep", "破产清算", settlementCash(bankruptcy), { kind: "bankruptcy" });
  return fresh;
}

interface CashPart {
  id: string;
  amount: number;
  city?: keyof typeof cityTitles;
  description: string;
  signal?: "lead" | "tie" | "lost" | "up" | "down";
}

/** 一次揭晓中相邻的城池收付、守城收益各自合计。每一笔的来源、转折和当时余额留在分项上。 */
export interface SeatCashReceipt extends CashSource {
  id: string;
  actionId: number;
  turn: number;
  amount: number;
  parts: CashPart[];
}

/** 查阅可分批揭晓同轮守城收益。沿用本轮已经公开的合计，转折分项仍各自到期。 */
export function seatCashReadings(
  receipts: SeatCashReceipt[] | undefined,
  income: number | undefined,
) {
  if (!receipts || income === undefined) return receipts;
  const rounds = receipts.filter((row) => row.kind === "round");
  const first = rounds[0];
  if (!first || (rounds.length === 1 && first.amount === income)) return receipts;
  const combined = { ...first, amount: income, parts: rounds.flatMap((item) => item.parts) };
  return receipts.flatMap((row) =>
    row === first ? [combined] : row.kind === "round" ? [] : [row],
  );
}

/** 从已揭晓的余额按公开顺序逐笔撤回本拍回执。成交双方一起变动，不插入一方尚未收款的名次。 */
function seatReceipts(players: readonly CashSeat[], target: number, revealed: Payment[]) {
  const result = new Map<number, SeatCashReceipt[]>();
  const balances = racingCash(players);
  if (!balances) return result;
  let leaders = cashLeaders(balances);
  for (let i = revealed.length - 1; i >= 0; i--) {
    const { id, actionId, group, title, amounts, city, ...origin } = revealed[i];
    const paid = amounts.flatMap(({ seat, amount }) => {
      const cash = balances[seat];
      if (cash === null || amount === 0) return [];
      balances[seat] = cash - amount;
      return [{ seat, amount, cash }];
    });
    const before = cashLeaders(balances);
    const changed = leaders.length !== before.length || leaders.some((s, i) => s !== before[i]);
    for (const { seat, amount, cash } of paid) {
      const labels = [];
      // 交易两端同时记账。只有曾领跑或现在领跑的一端发生名次转折。
      let signal: CashPart["signal"];
      if (changed) {
        if (leaders.includes(seat)) signal = leaders.length > 1 ? "tie" : "lead";
        else if (before.includes(seat)) signal = "lost";
      }
      const reached = cash >= target;
      const wasReached = balances[seat]! >= target;
      if (reached !== wasReached) {
        signal = reached ? "up" : "down";
        labels.push(reached ? "达标待结算" : "跌回目标以下");
      }
      if (changed) {
        const names = leaders.map((s) => players[s].guohao).join("、");
        labels.push(names + (leaders.length > 1 ? "并列领跑" : "领跑"));
      }
      labels.push(`现金 ${formatMoney(cash)}`);
      const description = `${title} ${formatCashChange(amount)}，${labels.join("，")}`;
      const part = { id, city, amount, description, signal };
      const list = result.get(seat);
      const next = list?.[0];
      if (
        next?.actionId === actionId &&
        next.kind === origin.kind &&
        (origin.kind === "city" || origin.kind === "round")
      ) {
        next.parts.unshift(part);
        next.amount += amount;
      } else {
        const receipt = { id, actionId, turn: group.turn, ...origin, amount, parts: [part] };
        if (list) list.unshift(receipt);
        else result.set(seat, [receipt]);
      }
    }
    leaders = before;
  }
  return result;
}

/** 只登记本批追加的行动或收付。留在队列中的付款跨批沿用原公开行号，
 *  校准或补页不经过这一路，不能重新触发已归账的金额。 */
export class CashReveals {
  private waiting = new Set<string>();
  private groups: readonly PublicActionGroup[] = [];
  private players: CashSeat[] = [];
  private target = 0;

  queue(
    previous: readonly PublicActionGroup[],
    groups: readonly PublicActionGroup[],
    players: readonly SeatPresentationPlayer[],
    target: number,
  ) {
    const before = new Map(
      previous.flatMap((group) => group.actions.map((row) => [row.id, row] as const)),
    );
    const active = new Set(this.groups.flatMap(({ actions }) => actions.map(({ id }) => id)));
    const waiting = new Set<string>();
    this.groups = groups.flatMap((group) => {
      if (group.kind === "opening") return [];
      const actions = group.actions.filter((action) => {
        const prior = before.get(action.id);
        if (prior === action && !active.has(action.id)) return false;
        const known = prior && new Set(readPayments(prior, group).map(({ id }) => id));
        const size = waiting.size;
        for (const { id } of readPayments(action, group))
          if (this.waiting.has(id) || !known?.has(id)) waiting.add(id);
        return size !== waiting.size;
      });
      return actions.length ? [{ ...group, actions }] : [];
    });
    this.waiting = waiting;
    this.players = players.map(({ guohao, cash, isBankrupt }) => ({ guohao, cash, isBankrupt }));
    this.target = target;
  }

  /** 入队、铜钱抵达、主动对齐都沿用左翼同一份可见规则。只在还有待揭晓收付时读取。 */
  reveal(state: CashPlayback, current: Map<number, SeatCashReceipt[]>) {
    if (!this.waiting.size) return current;
    const { groups, deferred, heldBalances } = readCashVisibility(this.groups, this.players, state);
    const fresh: Payment[] = [];
    for (let g = groups.length - 1; g >= 0; g--) {
      const group = groups[g];
      for (let i = group.actions.length - 1; i >= 0; i--) {
        for (const payment of readPayments(group.actions[i], group, deferred))
          if (this.waiting.delete(payment.id)) fresh.push(payment);
      }
    }
    if (!this.waiting.size) this.groups = [];
    if (!fresh.length) return current;
    const players = this.players.map(({ guohao, cash, isBankrupt }, seat) => {
      const held = heldBalances.get(seat);
      return {
        guohao,
        cash: held === undefined ? cash : held,
        isBankrupt: isBankrupt && !state.changes.some((row) => row.seat === seat && row.departure),
      };
    });
    // 合批追平时只提示最后一个实际回合，早先的收支已经反映在本回合的起始余额里。
    const turn = fresh.at(-1)!.group.turn;
    const next = seatReceipts(
      players,
      this.target,
      fresh.filter((row) => row.group.turn === turn),
    );
    // 接着出牌、补给和守城收益都不重置上一笔转折款的可读时间。
    for (const [seat, prior] of current) {
      if (prior[0].turn !== turn) continue;
      const added = next.get(seat);
      next.set(seat, added ? prior.concat(added) : prior);
    }
    return next;
  }
}
