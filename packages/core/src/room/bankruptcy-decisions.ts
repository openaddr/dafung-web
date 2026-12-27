import type { GameCommand, GameEngine } from "../engine/authority";
import { bankruptcySaleOptions, type BankruptcySaleOption } from "../engine/bankruptcy";

export type BankruptcyDecisionCommand = Extract<
  GameCommand,
  { type: "confirmBankruptcySettle" | "declareBankruptcy" }
>;

export function isBankruptcyDecisionCommand(cmd: {
  type?: unknown;
}): cmd is BankruptcyDecisionCommand {
  return cmd.type === "confirmBankruptcySettle" || cmd.type === "declareBankruptcy";
}

export interface BankruptcyDecision {
  kind: "bankruptcy";
  cash: number;
  debt: { amount: number; creditorSeat: number | null };
  assets: readonly BankruptcySaleOption[];
}

/** 只将引擎当前持有的可变卖资产及其变卖价交给欠款席。 */
export function bankruptcyDecisionOf(engine: GameEngine): BankruptcyDecision {
  const { pendingDebt } = engine;
  if (engine.turnPhase !== "AwaitingBankruptcySettle" || pendingDebt === null)
    throw new Error("清算决策点缺少权威债务");
  const creditorSeat =
    pendingDebt.creditor === null ? null : engine.players.indexOf(pendingDebt.creditor);
  if (creditorSeat === -1) throw new Error("清算债主不在本局");
  return {
    kind: "bankruptcy",
    cash: engine.activePlayer.cash,
    debt: { amount: pendingDebt.amount, creditorSeat },
    assets: bankruptcySaleOptions(engine),
  };
}
