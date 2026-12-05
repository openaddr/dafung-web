import type { GameCommand, GameEngine } from "../engine/authority";
import { sellValueOf } from "../engine/economy";
import { guidePriceOf } from "../engine/treasures";

export type BankruptcyDecisionCommand = Extract<
  GameCommand,
  { type: "confirmBankruptcySettle" | "declareBankruptcy" }
>;

export function isBankruptcyDecisionCommand(cmd: {
  type?: unknown;
}): cmd is BankruptcyDecisionCommand {
  return cmd.type === "confirmBankruptcySettle" || cmd.type === "declareBankruptcy";
}

export interface BankruptcySaleOption {
  kind: "treasure" | "property";
  id: string;
  name: string;
  level: number;
  price: number;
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
  const player = engine.activePlayer;
  const assets: BankruptcySaleOption[] = player.treasures.map(({ id, name, level }) => ({
    kind: "treasure",
    id,
    name,
    level,
    price: guidePriceOf(level),
  }));
  for (const { propertyId, level } of player.properties) {
    const tileIndex = engine.tileIndexOfProperty(propertyId);
    if (tileIndex === player.capitalIndex) continue;
    const definition = engine.catalog.get(propertyId);
    if (definition === null) throw new Error(`清算:目录无城池 ${propertyId}`);
    assets.push({
      kind: "property",
      id: propertyId,
      name: engine.board.at(tileIndex).name,
      level,
      price: sellValueOf(definition, level),
    });
  }
  const creditorSeat =
    pendingDebt.creditor === null ? null : engine.players.indexOf(pendingDebt.creditor);
  if (creditorSeat === -1) throw new Error("清算债主不在本局");
  return {
    kind: "bankruptcy",
    cash: player.cash,
    debt: { amount: pendingDebt.amount, creditorSeat },
    assets,
  };
}
