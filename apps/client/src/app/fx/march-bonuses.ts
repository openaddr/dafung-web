import type { BroadcastRecord } from "@dafung/core/engine/broadcast-record";
import { eventSeat } from "@dafung/core/engine/event-tiers";
import type { GameEvent } from "@dafung/core/engine/game-events";
import { jinnangCardOf } from "@dafung/core/engine/jinnang";
import { isTriggerSkill, skillById } from "@dafung/core/engine/skills";
import type { SeatSnapshot } from "@dafung/core/protocol/seat-record";

export type MarchBonus =
  | { kind: "trend"; steps: number }
  | { kind: "jinnang"; cardId: string; steps: number }
  | { kind: "skill"; seat: number; skillId: string; steps: number };

/** 急行令在公开宣布后立即生效。预览和行军按牌名合计同一实际回合的增步。 */
export function addMarchOrder(bonuses: MarchBonus[], cardId: string) {
  const { effect } = jinnangCardOf(cardId);
  if (effect.kind !== "marchBonus") return;
  const order = bonuses.find((bonus) => bonus.kind === "jinnang" && bonus.cardId === cardId);
  if (order) order.steps += effect.steps;
  else bonuses.push({ kind: "jinnang", cardId, steps: effect.steps });
}

export function addMarchSkill(bonuses: MarchBonus[], seat: number, skillId: string) {
  const skill = skillById(skillId);
  if (!isTriggerSkill(skill) || skill.when !== "BeforeMarch" || skill.effect !== "moveBonus")
    return false;
  const steps = skill.params?.steps;
  if (steps === undefined) throw new Error(`行军技能 ${skillId} 缺少增步`);
  bonuses.push({ kind: "skill", seat, skillId, steps });
  return true;
}

/** 只认当时已公开的牌、已触发的技能和掷骰时生效的大势。 */
export function recordMarchBonus(
  bonuses: MarchBonus[],
  event: GameEvent | BroadcastRecord,
  players: readonly unknown[],
) {
  if (event.kind === "jinnangAnnounced") addMarchOrder(bonuses, event.cardId);
  if (event.kind === "skillFired" && event.moment === "BeforeMarch")
    addMarchSkill(bonuses, eventSeat(players, event), event.skillId);
  if (event.kind === "diceRolled" && event.trendBonus !== undefined)
    bonuses.push({ kind: "trend", steps: event.trendBonus });
}

/** 归座时只回读本次行军。掷骰前保留已打出的急行令，拦检中恢复到掷骰时为止。 */
export function currentMarchBonuses(
  { log, turnNumber, players }: SeatSnapshot,
  stage: "pending" | "inspection" = "inspection",
) {
  let first = log.length;
  while (first > 0 && log[first - 1].turn === turnNumber) first--;
  const bonuses: MarchBonus[] = [];
  for (let index = first; index < log.length; index++) {
    const { broadcast } = log[index];
    if (!broadcast) continue;
    for (const event of broadcast) {
      if (stage === "pending" && (event.kind === "diceRolled" || event.kind === "turnEnded"))
        return [];
      recordMarchBonus(bonuses, event, players);
      if (event.kind === "diceRolled") return bonuses;
    }
  }
  return bonuses;
}
