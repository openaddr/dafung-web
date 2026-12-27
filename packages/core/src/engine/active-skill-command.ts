import type { GameEngine } from "./authority";
import { activeSkillOf, type ChoiceOption } from "./choices";
import { SINGLE_TARGET } from "./jinnang";
import type { ExchangeDiscard } from "./jinnang-exchange";
import type { CommandWarningCode } from "./model";
import type { ActiveSkillDef } from "./skills";

export interface SkillHandCard {
  handIndex: number;
  cardId: string;
}

export interface ActiveSkillCommand {
  type: "useSkill";
  skillId: string;
  targets?: number[];
  cards?: SkillHandCard[];
  cancel?: boolean;
}

type ActiveSkillPlan =
  | { kind: "select" }
  | { kind: "cancel" }
  | { kind: "fire"; skill: Extract<ActiveSkillDef, { target: "city" }>; tileIndex: number }
  | {
      kind: "exchange";
      skill: Extract<ActiveSkillDef, { target: "hand" }>;
      discard: Required<ExchangeDiscard>;
    }
  | { kind: "reject"; reason: string; code: CommandWarningCode; detail: string };

/** 房间只公开 reason，直接命令的告警保留代码和权威日志详情。 */
function reject(code: CommandWarningCode, reason: string, detail: string): ActiveSkillPlan {
  return { kind: "reject", reason, code, detail };
}

function blockedReason(option: ChoiceOption): string {
  if (option.reason === undefined) throw new Error(`主动技选项 ${option.id} 缺少不可用原因`);
  return option.reason;
}

/** 只读当前步骤和权威选项。房间预检与引擎执行前各按当时的局面判定。 */
export function planActiveSkill(
  g: GameEngine,
  { skillId, targets, cards, cancel }: Omit<ActiveSkillCommand, "type">,
): ActiveSkillPlan {
  if (g.pendingJinnang !== null)
    return reject(
      "targetStepMismatch",
      "请先结束当前锦囊目标步骤",
      `锦囊目标段内收到技能命令:${skillId}`,
    );
  const player = g.activePlayer;
  const skill = activeSkillOf(player, skillId);
  if (g.pendingSkill === null) {
    if (cancel || targets !== undefined || cards !== undefined) {
      const reason = "当前没有技能目标步骤";
      return reject("targetStepMismatch", reason, reason);
    }
    if (skill === null)
      return reject(
        "activeSkillUnavailable",
        "本席未持有此主动技",
        `${player.guohao} 未持有主动技:${skillId}`,
      );
    const option = g.choicesFor().find((item) => item.skillId === skillId);
    if (option === undefined) throw new Error(`出牌阶段缺少已持有的主动技 ${skillId}`);
    if (!option.available) {
      const reason = blockedReason(option);
      return reject(
        "activeSkillUnavailable",
        reason,
        `${player.guohao} 主动技【${skill.name}】不可用:${reason}`,
      );
    }
    return { kind: "select" };
  }

  const mismatch = (reason: string) =>
    reject("targetStepMismatch", reason, `技能目标段命令与载荷不符:${skillId}`);
  if (skillId !== g.pendingSkill.skillId) return mismatch("本次操作与已选主动技不符");
  if (cancel)
    return targets === undefined && cards === undefined
      ? { kind: "cancel" }
      : mismatch("作罢时不能指定技能目标");
  const missing = "本次主动技没有此候选目标";
  if (skill === null) return mismatch(missing);
  if (skill.target === "hand") {
    if (targets !== undefined) return mismatch("选牌时不能指定城池");
    if (cards === undefined || cards.length === 0) return mismatch("请至少选择一张锦囊");
    const choices = g.choicesFor();
    const positions = new Set<number>();
    for (const { handIndex, cardId } of cards) {
      if (positions.has(handIndex)) return mismatch("不能重复选择同一张锦囊");
      const option = choices.find((item) => item.handIndex === handIndex && item.id === cardId);
      if (option === undefined || !Number.isSafeInteger(handIndex))
        return mismatch("所选锦囊不在该位置");
      if (!option.available)
        return reject("targetUnavailable", blockedReason(option), `锦囊不可选:${handIndex}`);
      positions.add(handIndex);
    }
    // 从后往前移除，前一张牌的原位不会受影响。
    return {
      kind: "exchange",
      skill,
      discard: {
        discardedCardIds: cards.map(({ cardId }) => cardId).sort(),
        handIndices: [...positions].sort((a, b) => b - a),
      },
    };
  }
  if (cards !== undefined) return mismatch("选城时不能指定手牌");
  if (targets === undefined || targets.length !== SINGLE_TARGET.max)
    return mismatch("请选择一项技能目标");
  const [tileIndex] = targets;
  const option = g
    .choicesFor()
    .find((item) => item.targetTileIndex !== undefined && item.targetTileIndex === tileIndex);
  if (option === undefined || !option.available) {
    const reason = option === undefined ? missing : blockedReason(option);
    return reject("targetUnavailable", reason, `目标不可用:${tileIndex}`);
  }
  return { kind: "fire", skill, tileIndex };
}
