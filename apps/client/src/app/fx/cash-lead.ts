import { formatCashChange, formatMoney } from "@dafung/core/engine/money";
import type { SeatPresentationPlayer } from "@dafung/core/protocol/seat-record";
import { Motion } from "@dafung/core/engine/theme";
import { CITY_REWARD_NAMES } from "./settlement-receipt";
import type { PublicAction, PublicActionGroup } from "./public-actions";
import { receiptCash, readCashVisibility, type CashPlayback } from "./cash-visibility";
import { settlementCash } from "./settlement-reading";
import { cashLeaders, racingCash } from "@app/screens/game/cash-standings";

// 比 --dur-fx 浮字动画提前 50ms 一起清理金额和领跑提示，避免闪尾。
export const CASH_FEEDBACK_MS = Motion.dur.fx - 50;
type CashSeat = Pick<SeatPresentationPlayer, "guohao" | "cash" | "isBankrupt">;

interface Payment {
  id: string;
  actionId: number;
  group: PublicActionGroup;
  title: string;
  skill?: string;
  combined?: "city" | "round";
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
  const paid = new Set<string>();
  const fresh: Payment[] = [];
  const add = (
    key: string,
    title: string,
    amounts: Payment["amounts"],
    details?: Pick<Payment, "skill" | "combined">,
  ) => {
    if (!amounts.length || paid.has(key)) return;
    paid.add(key);
    fresh.push({ id: `${id}/${key}`, actionId: id, group, title, amounts, ...details });
  };
  type Row = PublicAction["receipts"][number];
  const pay = (row: Extract<Row, { kind: "trade" | "bankruptcy" }>) =>
    add(
      String(row.id),
      row.kind === "trade" ? `${row.treasure.name}成交` : "清偿",
      receiptCash(row),
    );
  const notice = (row: Extract<Row, { kind: "notice" }>) => {
    const title =
      row.cashReason === "levyAll" && source.kind === "jinnang"
        ? source.cardId
        : row.trigger
          ? row.trigger.name
          : row.title;
    add(String(row.id), title, receiptCash(row), { skill: row.trigger?.name });
  };
  for (const row of receipts) {
    const key = String(row.id);
    switch (row.kind) {
      case "city":
        for (const item of row.cash) {
          if (deferred?.has(item)) continue;
          add(`${key}/${item.kind}/${item.seat}`, cityTitles[item.kind], [item], {
            combined: "city",
          });
          // 分池与即时奖励回填在城损行，实扣触发的渔利却先于分池结算。
          if (item.kind === "capitalLoss" && row.payment)
            for (const entry of receipts)
              if (entry.kind === "notice" && entry.trigger?.loss?.payment === row.payment)
                notice(entry);
        }
        break;
      case "round":
        for (const item of row.cash)
          add(`${key}/${item.tileIndex}`, "守城收益", [item], { combined: "round" });
        break;
      case "landingCash":
        add(key, row.reason === "supply" ? "都城补给" : "商市行情", receiptCash(row));
        break;
      case "notice": {
        // 先付清才得宝，银行债也先实扣再派渔利。补发的付款行只提前到本笔触发前。
        const gain = row.trigger?.gain?.transfer;
        const cause = gain?.kind === "treasureTraded" ? gain : row.trigger?.loss?.payment;
        if (cause?.kind === "treasureTraded" || cause?.kind === "bankruptcySettled") {
          const payment = receipts.find((item) => item.payment === cause);
          if (payment?.kind !== "trade" && payment?.kind !== "bankruptcy")
            throw new Error("技能收入缺少本次实付");
          pay(payment);
        }
        notice(row);
        break;
      }
      case "trade":
      case "bankruptcy":
        pay(row);
        break;
    }
  }
  if (bankruptcy) add("sweep", "破产清算", settlementCash(bankruptcy));
  return fresh;
}

export interface CashShift {
  id: string;
  actionId: number;
  turn: number;
  skill?: string;
  amount: number;
  /** 同次行动同拍归账的城池收支或守城收益。独立技能、补给和成交不并入。 */
  total?: number;
  description: string;
  signal: "lead" | "up" | "down";
}

/** 从已揭晓的余额按公开顺序逐笔撤回本拍回执。成交双方一起变动，不插入一方尚未收款的名次。 */
function shifts(players: readonly CashSeat[], target: number, revealed: Payment[]) {
  const result = new Map<number, CashShift[]>();
  const balances = racingCash(players);
  if (!balances) return result;
  let leaders = cashLeaders(balances);
  for (let i = revealed.length - 1; i >= 0; i--) {
    const { id, actionId, group, title, amounts, skill, combined } = revealed[i];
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
      let signal: CashShift["signal"] = "lead";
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
      if (!labels.length) continue;
      const parts =
        combined &&
        revealed.filter(
          (payment) =>
            payment.actionId === actionId &&
            payment.combined === combined &&
            payment.amounts[0].seat === seat,
        );
      const total =
        parts && parts.length > 1
          ? parts.reduce((sum, part) => sum + part.amounts[0].amount, 0)
          : undefined;
      const description = `${title} ${formatCashChange(amount)}，${labels.join("，")}，现金 ${formatMoney(cash)}`;
      const list = result.get(seat);
      const shift = { id, actionId, turn: group.turn, skill, amount, total, description, signal };
      if (list) list.unshift(shift);
      else result.set(seat, [shift]);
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
  reveal(state: CashPlayback, current: Map<number, CashShift[]>) {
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
    const next = shifts(players, this.target, fresh);
    // 补给、到期燃烧和守城收益可连续提交到同一帧，保留这一实际回合仍在显示的转折。
    for (const [seat, prior] of current) {
      if (prior[0].turn !== fresh.at(-1)!.group.turn) continue;
      if (
        fresh.some(
          ({ actionId, amounts, group }) =>
            actionId !== prior[0].actionId &&
            group.kind !== "roundEnd" &&
            amounts.some((p) => p.seat === seat),
        )
      )
        continue;
      const added = next.get(seat);
      next.set(seat, added ? prior.concat(added) : prior);
    }
    return next;
  }
}
