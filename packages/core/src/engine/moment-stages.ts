import type { GameEngine } from "./authority";
import { formatBorrowedCard } from "./borrow-arrows";
import { EFFECTS, type EffectCtx } from "./effects";
import { emitGameEvent, noteMomentEvent } from "./game-events";
import { applySkillFire, canCollectYuli } from "./held-skills";
import { isTriggerSkill, skillById, skillCooldownLeft, type TriggerSkill } from "./skills";
import { MOMENT_STAGES, type GameMoment, type MomentCtx, type MomentStage } from "./timing";

interface MomentSkill {
  ownerSeat: number;
  skillId: string;
}

/** 座位序 × 当前技能持有序，各阶段独立沿用同一顺序。 */
function skillsForMoment(g: GameEngine, moment: GameMoment): MomentSkill[] {
  const stages: Record<MomentStage, MomentSkill[]> = { before: [], during: [], after: [] };
  for (let ownerSeat = 0; ownerSeat < g.players.length; ownerSeat++) {
    const owner = g.players[ownerSeat];
    if (owner.isBankrupt) continue;
    for (const { skillId } of owner.heldSkills) {
      const skill = skillById(skillId);
      if (isTriggerSkill(skill) && skill.when === moment)
        stages[skill.stage].push({ ownerSeat, skillId });
    }
  }
  return MOMENT_STAGES.flatMap((stage) => stages[stage]);
}

export function dispatchMoment(g: GameEngine, moment: GameMoment, ctx: MomentCtx): void {
  if (g.momentDispatchDepth >= 2) throw new Error(`时机派发嵌套超过 2 层(${moment})`);
  g.momentDispatchDepth += 1;
  try {
    const skills = skillsForMoment(g, moment);
    noteMomentEvent(g, moment, ctx);
    for (const skill of skills) fireMomentSkill(g, moment, ctx, skill);
  } finally {
    g.momentDispatchDepth -= 1;
  }
}

function fireMomentSkill(
  g: GameEngine,
  moment: GameMoment,
  ctx: MomentCtx,
  entry: MomentSkill,
): void {
  const { ownerSeat, skillId } = entry;
  const owner = g.players[ownerSeat];
  const held = owner.heldSkills.find((item) => item.skillId === skillId);
  if (owner.isBankrupt || held === undefined) return;
  const skill = skillById(skillId);
  if (!isTriggerSkill(skill)) throw new Error(`时机 ${moment} 的技能 ${skillId} 未声明触发时机`);
  if (!scopePasses(g, skill.scope, ctx.subject, ownerSeat)) return;
  if (skillId === "yuli" && !canCollectYuli(held, g.round, ctx.subject)) return;
  if (
    skill.cooldown !== undefined &&
    skillCooldownLeft(g.round, held.lastFiredRound, skill.cooldown) > 0
  )
    return;

  const effect = EFFECTS[skill.effect];
  if (effect == null)
    throw new Error(`未知效果 EffectId "${skill.effect}"(技能 ${skillId}):注册表查不到=数据 bug`);
  const params = skill.params ?? {};
  const effectCtx: EffectCtx = { ...ctx, moment, owner: ownerSeat, skillId };
  const fired = effect(g, effectCtx, params);
  if (typeof fired !== "boolean") throw new Error(`同步效果 ${skill.effect} 须返回布尔值`);
  if (!fired) return;
  const payerSeat = skillId === "yuli" ? ctx.subject : undefined;
  applySkillFire(held, g.round, payerSeat);
  const { protectedCity: city, collected } = effectCtx;
  if (moment === "MarchPassedCity" && ctx.tileIndex === undefined)
    throw new Error("途经城池的技能缺少离城位置");
  emitGameEvent(g, ownerSeat, {
    kind: "skillFired",
    skillId,
    moment,
    ...(payerSeat !== undefined && { payerSeat }),
    ...(city !== undefined && { propertyId: city.propertyId }),
    ...(moment === "MarchPassedCity" && { propertyId: g.board.at(ctx.tileIndex!).propertyId }),
    ...collected,
  });
  let result = "";
  if (city !== undefined) result = `，「${city.name}」保留 1 点防御值`;
  if (collected !== undefined) result = `，${formatBorrowedCard(collected.borrowed)}`;
  g.logEvent(
    "skill",
    owner.guohao,
    `${owner.guohao} 触发【${skill.name}】${result}`,
    `skillFire owner=${owner.id} skill=${skillId} moment=${moment} subject=${g.players[ctx.subject].id} die=${ctx.die ?? "-"} amount=${ctx.amount ?? "-"} params=${JSON.stringify(params)}`,
  );
}

function scopePasses(
  g: GameEngine,
  scope: TriggerSkill["scope"],
  subject: number,
  ownerSeat: number,
): boolean {
  switch (scope ?? "self") {
    case "self":
      return ownerSeat === subject;
    case "others":
      return ownerSeat !== subject;
    case "actor":
      return subject === g.activeIndex;
    case "any":
      return true;
  }
}
