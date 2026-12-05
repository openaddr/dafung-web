import type { GameEngine } from "./authority";
import { shuffle } from "./dice";
import { emitGameEvent } from "./game-events";
import type { Player } from "./model";
import { skillById } from "./skills";

/** 玩家当前持有的一项技能。上次发动轮次为空表示尚未发动。 */
export interface HeldSkill {
  skillId: string;
  lastFiredRound: number | null;
  marks: number;
}

export const HELD_SKILL_LIMIT = 5;
export const SKILL_CANDIDATE_LIMIT = 3;

export function heldSkillOf(player: Pick<Player, "heldSkills">, skillId: string): HeldSkill {
  const skill = player.heldSkills.find((entry) => entry.skillId === skillId);
  if (skill === undefined) throw new Error(`未持有技能 ${skillId}`);
  return skill;
}

/** 候选资格只取决于这名玩家在本局实际获得过哪些技能。 */
export function availableSkillIds(g: GameEngine, seat: number): string[] {
  const { learnedSkillIds } = g.players[seat];
  return g.skillPoolIds.filter((id) => !learnedSkillIds.includes(id));
}

export function drawSkillCandidates(g: GameEngine, seat: number): string[] {
  return shuffle(availableSkillIds(g, seat), g.dice.nextFloat).slice(0, SKILL_CANDIDATE_LIMIT);
}

/** 权威结算和座位副本按相同顺序记录技能。换技沿用旧技的位置。 */
export function applySkillGain(
  held: HeldSkill[],
  skillId: string,
  replacedSkillId: string | null,
): void {
  const next = { skillId, lastFiredRound: null, marks: 0 };
  if (replacedSkillId === null) {
    if (held.length >= HELD_SKILL_LIMIT) throw new Error(`最多持有 ${HELD_SKILL_LIMIT} 项技能`);
    held.push(next);
    return;
  }
  const index = held.findIndex((entry) => entry.skillId === replacedSkillId);
  if (index < 0) throw new Error(`未持有要换下的技能 ${replacedSkillId}`);
  held[index] = next;
}

export function acquireSkill(
  g: GameEngine,
  seat: number,
  skillId: string,
  replacedSkillId: string | null,
): void {
  const player = g.players[seat];
  if (!g.skillPoolIds.includes(skillId)) throw new Error(`本局技能池无 ${skillId}`);
  const skill = skillById(skillId);
  if (player.isBankrupt) throw new Error(`座位 ${seat} 已离场，无法获得技能`);
  if (player.learnedSkillIds.includes(skillId)) throw new Error(`本局已获得【${skill.name}】`);
  const replaced = replacedSkillId === null ? null : skillById(replacedSkillId);
  applySkillGain(player.heldSkills, skillId, replacedSkillId);
  player.learnedSkillIds.push(skillId);
  const detail = `skillGained player=${player.id} skill=${skillId}`;
  g.logEvent(
    "skill",
    player.guohao,
    replaced === null
      ? `${player.guohao} 习得【${skill.name}】`
      : `${player.guohao} 以【${skill.name}】换下【${replaced.name}】`,
    replaced === null ? detail : `${detail} replaced=${replaced.id}`,
  );
  emitGameEvent(g, seat, { kind: "skillGained", skillId, replacedSkillId });
}
