import type { GameEngine } from "./authority";
import { emitGameEvent } from "./game-events";
import { HELD_SKILL_LIMIT } from "./held-skills";
import { resumeAfterRoundSkillDraft, type NextRoundTurn } from "./turn-end";

interface RoundSkillOffer {
  seat: number;
  candidates: string[];
  confirmedSkillId: string | null;
}

/** 权威存档保留整桌原候选、原回答和本轮尚未消费的行军顺序。 */
export interface PendingRoundSkillDraft {
  offers: RoundSkillOffer[];
  nextTurn: NextRoundTurn;
}

export interface ChooseRoundSkill {
  type: "chooseRoundSkill";
  seat: number;
  skillId: string;
}

/** 所有候选先按座位序抽完。只有一项候选的席位与全桌同时习得。 */
export function openRoundSkillDraft(g: GameEngine, nextTurn: NextRoundTurn): boolean {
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
    g.pendingRoundSkillDraft = { offers, nextTurn };
    g.turnPhase = "AwaitingRoundSkillDraft";
    emitGameEvent(g, g.roundAnchor, { kind: "roundSkillDraftOpened" });
    return true;
  }
  grantRoundSkills(g, offers);
  return false;
}

function grantRoundSkills(g: GameEngine, offers: readonly RoundSkillOffer[]): void {
  for (const { seat, confirmedSkillId } of offers) {
    if (confirmedSkillId === null) throw new Error("结算轮首选技时仍有席位未确认");
    g.gainSkill(seat, confirmedSkillId);
  }
}

export function roundSkillAnswerError(g: GameEngine, seat: number, skillId: string): string | null {
  if (g.turnPhase !== "AwaitingRoundSkillDraft") return "本轮选技已结束";
  const offer = g.pendingRoundSkillDraft!.offers.find((entry) => entry.seat === seat);
  if (!offer || offer.confirmedSkillId !== null) return "本席没有待确认的轮首技能";
  return offer.candidates.includes(skillId) ? null : "本轮本席没有此候选技能";
}

export function chooseRoundSkill(g: GameEngine, seat: number, skillId: string): string | void {
  const reason = roundSkillAnswerError(g, seat, skillId);
  if (reason !== null) return reason;
  const draft = g.pendingRoundSkillDraft!;
  const offer = draft.offers.find((entry) => entry.seat === seat)!;
  offer.confirmedSkillId = skillId;
  if (draft.offers.some((entry) => entry.confirmedSkillId === null)) return;
  grantRoundSkills(g, draft.offers);
  g.pendingRoundSkillDraft = null;
  g.turnPhase = "EndTurn";
  resumeAfterRoundSkillDraft(g, draft.nextTurn);
}

/** bot 使用本席已抽出的第一项；回答顺序不会消耗对局骰源。 */
export function botRoundSkillCommand(g: GameEngine, seat: number): ChooseRoundSkill {
  const offer = g.pendingRoundSkillDraft!.offers.find((entry) => entry.seat === seat);
  if (!offer || offer.confirmedSkillId !== null) throw new Error(`座位 ${seat} 没有待选技能`);
  return { type: "chooseRoundSkill", seat, skillId: offer.candidates[0] };
}

/** 程序化驱动可按自身控制的座位筛选；房间只替 bot 或托管席作答。 */
export function pendingRoundSkillSeats(g: GameEngine): number[] {
  return g
    .pendingRoundSkillDraft!.offers.filter((offer) => offer.confirmedSkillId === null)
    .map((offer) => offer.seat);
}
