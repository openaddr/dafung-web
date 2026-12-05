import type { GameEngine } from "./authority";
import { emitGameEvent } from "./game-events";
import { availableSkillIds } from "./held-skills";

export type SkillSwapAnswer =
  | { action: "keep" }
  | { action: "replace"; oldSkillId: string; newSkillId: string };

/** 出牌即掷定。权威保存候选，直至行动者明确保留或换技。 */
export interface PendingSkillSwap {
  candidates: string[];
}

export function skillSwapUnavailable(g: GameEngine, seat: number): string | undefined {
  if (g.players[seat].heldSkills.length === 0) return "尚未持有技能";
  if (availableSkillIds(g, seat).length === 0) return "本局没有尚未获得的技能";
  return undefined;
}

export function openSkillSwap(g: GameEngine): void {
  const candidates = g.drawSkillCandidates(g.activeIndex);
  if (candidates.length === 0) throw new Error("随机应变已出牌却没有候选技能");
  g.pendingSkillSwap = { candidates };
  g.turnPhase = "AwaitingSkillSwap";
  emitGameEvent(g, g.activeIndex, { kind: "skillSwapOpened" });
}

export function skillSwapAnswerError(g: GameEngine, answer: SkillSwapAnswer): string | null {
  const pending = g.pendingSkillSwap;
  if (g.turnPhase !== "AwaitingSkillSwap" || pending === null) return "当前没有待决的随机应变";
  if (answer.action === "keep") return null;
  if (!pending.candidates.includes(answer.newSkillId)) return "请选择本次随机应变的候选技能";
  if (!g.activePlayer.heldSkills.some(({ skillId }) => skillId === answer.oldSkillId))
    return "请选择自己当前持有的技能";
  return null;
}

export function resolveSkillSwap(g: GameEngine, answer: SkillSwapAnswer): string | void {
  const reason = skillSwapAnswerError(g, answer);
  if (reason !== null) return reason;
  if (answer.action === "replace")
    g.replaceSkill(g.activeIndex, answer.oldSkillId, answer.newSkillId);
  else {
    const player = g.activePlayer;
    g.logEvent(
      "skill",
      player.guohao,
      `${player.guohao} 保留原有技能`,
      `skillSwapKeep player=${player.id}`,
    );
  }
  g.pendingSkillSwap = null;
  g.settleJinnangExit();
}
