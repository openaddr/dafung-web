import type { GameCommand, GameEngine } from "@dafung/core/engine/authority";
import { isActiveSkill, skillById } from "@dafung/core/engine/skills";

/** 跨轮用例确认当前轮次的真实候选，优先主动技，避免引入额外轮首被动效果。 */
export function answerRoundSkillDraft(
  engine: GameEngine,
  submit: (cmd: GameCommand) => void = (cmd) => engine.submitCommand(cmd),
) {
  const draft = engine.pendingRoundSkillDraft;
  if (draft === null) throw new Error("当前没有轮首选技");
  for (const { seat, candidates, confirmedSkillId } of draft.offers) {
    if (confirmedSkillId !== null) continue;
    const skillId = candidates.find((id) => isActiveSkill(skillById(id))) ?? candidates[0];
    submit({ type: "chooseRoundSkill", seat, skillId });
  }
  return engine.gameEvents;
}
