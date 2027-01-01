import type { BroadcastRecord } from "@dafung/core/engine/broadcast-record";
import { eventSeat } from "@dafung/core/engine/event-tiers";
import type { GameEvent } from "@dafung/core/engine/game-events";
import { jinnangCardOf } from "@dafung/core/engine/jinnang";
import { isTriggerSkill, skillById } from "@dafung/core/engine/skills";
import type { SeatSnapshot } from "@dafung/core/protocol/seat-record";
import type { MarchRoll } from "./presentation";

export type MarchBonus =
  | { kind: "trend"; steps: number }
  | { kind: "jinnang"; cardId: string; steps: number }
  | { kind: "skill"; seat: number; skillId: string; steps: number };

export type MarchStepSource = "die" | MarchBonus["kind"] | "bonus";

/** 原骰在前，加步按本次实际回合的公开来源排列。拦检和落地都不缩短计划。 */
export function marchStepSources({ die, totalSteps, bonuses }: MarchRoll): MarchStepSource[] {
  const steps = Array<MarchStepSource>(die).fill("die");
  // 只有原骰和计划数的摘要仍能区分加步，不能反推是哪张牌。
  if (!bonuses) return steps.concat(Array<MarchStepSource>(totalSteps - die).fill("bonus"));
  for (const bonus of bonuses) for (let i = 0; i < bonus.steps; i++) steps.push(bonus.kind);
  if (steps.length !== totalSteps) throw new Error("行军原骰与已公开的加步合计不符");
  return steps;
}

/** 沙盘和公开行动保留相同的原骰与计划，提前停下也不改写计划。 */
export function marchPlan(
  { die, totalSteps }: Pick<MarchRoll, "die" | "totalSteps">,
  bonuses: readonly MarchBonus[] | undefined,
) {
  return { die, totalSteps, ...(bonuses?.length && { bonuses }) };
}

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

/** 归座只回读本实际回合，公开的加步与原骰来自同一段记录。 */
function currentMarch({ log, turnNumber, players }: SeatSnapshot) {
  let first = log.length;
  while (first > 0 && log[first - 1].turn === turnNumber) first--;
  const bonuses: MarchBonus[] = [];
  for (let index = first; index < log.length; index++) {
    const { broadcast } = log[index];
    if (!broadcast) continue;
    for (const event of broadcast) {
      if (event.kind === "turnEnded") return { bonuses: [], roll: null };
      recordMarchBonus(bonuses, event, players);
      if (event.kind === "diceRolled") return { bonuses, roll: event };
    }
  }
  return { bonuses, roll: null };
}

export function currentMarchBonuses(
  snapshot: SeatSnapshot,
  stage: "pending" | "inspection" = "inspection",
) {
  const { bonuses, roll } = currentMarch(snapshot);
  return stage === "pending" && roll ? [] : bonuses;
}
