import type { GameEngine } from "./authority";
import { ROUND_SKILL_DRAFT_ROUNDS } from "./constants";
import { emitGameEvent } from "./game-events";
import { availableSkillIds, HELD_SKILL_LIMIT } from "./held-skills";

interface RoundSkillOffer {
  seat: number;
  candidates: string[];
  confirmedSkillId: string | null;
}

/** 权威存档保留整桌原候选与已确认的回答。 */
export interface PendingRoundSkillDraft {
  offers: RoundSkillOffer[];
}

export interface ChooseRoundSkill {
  type: "chooseRoundSkill";
  seat: number;
  skillId: string;
}

/** 只预告需要本席选择的轮次。仅剩一项时会自动选定，不提前抽取候选。 */
export function nextSkillDraftRound(g: GameEngine, seat: number): number | null {
  const player = g.players[seat];
  if (g.isOver || player.isBankrupt) return null;
  const round = ROUND_SKILL_DRAFT_ROUNDS.find((candidate) => candidate > g.round);
  if (round === undefined) return null;
  // 本轮已发候选的玩家要等全桌确认才会习得，预告时先计入这一项。
  const pendingGain = roundSkillOfferOf(g, seat) === undefined ? 0 : 1;
  if (player.heldSkills.length + pendingGain >= HELD_SKILL_LIMIT) return null;
  if (availableSkillIds(g, seat).length - pendingGain < 2) return null;
  return round;
}

/** 所有候选先按座位序抽完。只有一项候选的席位与全桌同时习得。 */
export function openRoundSkillDraft(g: GameEngine): boolean {
  if (!ROUND_SKILL_DRAFT_ROUNDS.includes(g.round)) return false;
  const offers: RoundSkillOffer[] = [];
  for (const [seat, player] of g.players.entries()) {
    if (player.isBankrupt || player.heldSkills.length >= HELD_SKILL_LIMIT) continue;
    const candidates = g.drawSkillCandidates(seat);
    if (candidates.length > 0) {
      offers.push({
        seat,
        candidates,
        confirmedSkillId: candidates.length === 1 ? candidates[0] : null,
      });
    }
  }
  if (offers.some((offer) => offer.confirmedSkillId === null)) {
    g.pendingRoundSkillDraft = { offers };
    g.turnPhase = "AwaitingRoundSkillDraft";
    emitGameEvent(g, g.roundAnchor, { kind: "roundSkillDraftOpened" });
    return true;
  }
  grantRoundSkills(g, offers);
  return false;
}

export function grantRoundSkills(g: GameEngine, offers: readonly RoundSkillOffer[]): void {
  for (const { seat, confirmedSkillId } of offers) {
    if (confirmedSkillId === null) throw new Error("结算轮首选技时仍有席位未确认");
    g.gainSkill(seat, confirmedSkillId);
  }
}

/** 确认后的候选仍可供本席查看，直到全桌选完。 */
export function roundSkillOfferOf(g: GameEngine, seat: number): RoundSkillOffer | undefined {
  if (g.turnPhase !== "AwaitingRoundSkillDraft") return undefined;
  return g.pendingRoundSkillDraft!.offers.find((entry) => entry.seat === seat);
}

export function pendingRoundSkillOffer(g: GameEngine, seat: number): RoundSkillOffer | undefined {
  const offer = roundSkillOfferOf(g, seat);
  return offer && offer.confirmedSkillId === null ? offer : undefined;
}

export function roundSkillAnswerError(g: GameEngine, seat: number, skillId: string): string | null {
  if (g.turnPhase !== "AwaitingRoundSkillDraft") return "本轮选择技能的时机已过";
  const offer = pendingRoundSkillOffer(g, seat);
  if (!offer) return "你没有需要确认的技能";
  return offer.candidates.includes(skillId) ? null : "本轮本席没有此候选技能";
}

/** bot 使用本席已抽出的第一项；回答顺序不会消耗对局骰源。 */
export function botRoundSkillCommand(g: GameEngine, seat: number): ChooseRoundSkill {
  const offer = pendingRoundSkillOffer(g, seat);
  if (!offer) throw new Error(`座位 ${seat} 没有待选技能`);
  return { type: "chooseRoundSkill", seat, skillId: offer.candidates[0] };
}

/** 程序化驱动可按自身控制的座位筛选；房间只替 bot 或托管席作答。 */
export function pendingRoundSkillSeats(g: GameEngine): number[] {
  return g
    .pendingRoundSkillDraft!.offers.filter((offer) => offer.confirmedSkillId === null)
    .map((offer) => offer.seat);
}
