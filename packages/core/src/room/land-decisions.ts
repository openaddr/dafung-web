import type { GameCommand, GameEngine } from "../engine/authority";
import type { ChoiceOption } from "../engine/choices";
import type { PendingLand } from "../engine/movement-flow";
import { expansionRewardOf } from "../engine/trend-expansion";

const LAND_COMMANDS = {
  buy: "buyProperty",
  upgrade: "upgradeProperty",
  skip: "endDecision",
} as const satisfies Record<string, GameCommand["type"]>;

export const LAND_DECISION_COMMANDS = Object.freeze(Object.values(LAND_COMMANDS));
type LandCommandType = (typeof LAND_DECISION_COMMANDS)[number];
export type LandDecisionCommand = Extract<GameCommand, { type: LandCommandType }>;

export function isLandDecisionCommand(cmd: { type?: unknown }): cmd is LandDecisionCommand {
  return LAND_DECISION_COMMANDS.some((type) => type === cmd.type);
}

export type LandDecisionOption = {
  command: LandCommandType;
  label: string;
  cost: number;
} & ({ available: true } | { available: false; reason: string });

export interface LandDecision {
  kind: "landDecision";
  landing: PendingLand & { tileIndex: number };
  /** 买下后才发放，不能抵扣选项的全价。 */
  expansionCash: number;
  options: readonly LandDecisionOption[];
}

function requirePendingLand(engine: GameEngine) {
  const pending = engine.pendingLand;
  if (engine.turnPhase !== "AwaitingDecision" || pending === null)
    throw new Error("地产决策点缺少权威落格上下文");
  return pending;
}

function commandOf({ id }: ChoiceOption): LandCommandType {
  if (!Object.hasOwn(LAND_COMMANDS, id)) throw new Error(`未知地产选项 ${id}`);
  return LAND_COMMANDS[id as keyof typeof LAND_COMMANDS];
}

function unavailableReason({ id, reason }: ChoiceOption): string {
  if (reason === undefined) throw new Error(`地产选项 ${id} 缺少不可用原因`);
  return reason;
}

/** 提交只核对当前选项与可用性。城格和费用仅在下行时装配。 */
export function landSubmissionError(engine: GameEngine, cmd: LandDecisionCommand) {
  requirePendingLand(engine);
  const option = engine.choicesFor().find((choice) => commandOf(choice) === cmd.type);
  if (option === undefined)
    return { reasonCode: "invalidCandidate", reason: "本次落格没有此城池选项" } as const;
  if (option.available) return null;
  return {
    reasonCode: cmd.type === "buyProperty" ? "insufficientFunds" : "invalidCandidate",
    reason: unavailableReason(option),
  } as const;
}

/** 下行复用本席当拍的选项集。 */
export function landDecisionOf(
  engine: GameEngine,
  choices: readonly ChoiceOption[] = engine.choicesFor(),
): LandDecision {
  const pending = requirePendingLand(engine);
  const property = engine.pendingLandDef();
  const reward =
    pending.kind === "PropertyAvailable"
      ? expansionRewardOf(engine.trend, engine.activeIndex, property.id)
      : null;
  const options = choices.map((option): LandDecisionOption => {
    const command = commandOf(option);
    const base = {
      command,
      label: option.label,
      cost: command === "buyProperty" ? property.purchasePrice : 0,
    };
    if (option.available) return { ...base, available: true };
    return { ...base, available: false, reason: unavailableReason(option) };
  });
  return {
    kind: "landDecision",
    landing: { ...pending, tileIndex: engine.tileIndexOfProperty(property.id) },
    expansionCash: reward === null ? 0 : reward.amount,
    options,
  };
}
