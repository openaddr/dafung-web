// 效果注册表:时机框架的「效果」半边。技能(TriggerSkill.effect)通过 EffectId 查到这里,
// 由派发器(authority.ts dispatchMoment)调用。设计见 docs/explanation/时机框架.md。
//
// 约定:
//  - 效果只能通过引擎公共方法改状态 + 事件宣告(emitGameEvent,浮字由 fx 面消费派生);
//    技能击发行由派发器记录，现金在实际落账时记录;
//  - 返回 true = 生效(派发器记战报/冷却);false = 条件不满足,静默跳过(不记战报/冷却);
//  - 零兜底:EffectId 查不到(派发器抛错)、必填 params 缺项(req 抛错)都是数据 bug,直接崩。
import type { GameEngine } from "./authority";
import type { GameMoment, MomentCtx } from "./timing";
import { emitGameEvent } from "./game-events";
import { formatMoney } from "./money";
import { skillById } from "./skills";

/** owner、skillId 唯一定位被派发的持技，subject 仍是触发时机的主体。 */
export interface EffectCtx extends MomentCtx {
  moment: GameMoment;
  owner: number;
  skillId: string;
}

/** 同步效果函数返回本次是否生效。 */
export type EffectFn = (
  engine: GameEngine,
  ctx: EffectCtx,
  params: Record<string, number>,
) => boolean;

/** 必填参数读取:缺项=数据 bug,直接抛错(零兜底)。 */
function req(params: Record<string, number>, key: string): number {
  const v = params[key];
  if (v === undefined) throw new Error(`效果参数缺失:${key}(params=${JSON.stringify(params)})`);
  return v;
}

/** 技能现金结算与浮字共用实际余额差，不派发得银或失银时机。 */
export function grantSkillCash(
  engine: GameEngine,
  seat: number,
  amount: number,
  ctx: EffectCtx,
  counterpartSeat?: number,
): void {
  const player = engine.players[seat];
  const ownerId = engine.players[ctx.owner].id;
  const skill = skillById(ctx.skillId);
  const before = player.cash;
  player.cash += amount;
  const delta = player.cash - before;
  emitGameEvent(engine, seat, {
    kind: "cashChanged",
    delta,
    reason: "skill",
    ...(counterpartSeat === undefined ? {} : { counterpartSeat }),
  });
  if (delta === 0) return;
  const action = delta > 0 ? "获得" : "失去";
  engine.logEvent(
    "system",
    player.guohao,
    `${player.guohao} 因【${skill.name}】${action} ${formatMoney(Math.abs(delta))}`,
    `skillCash owner=${ownerId} seat=${seat} skill=${skill.id} moment=${ctx.moment} delta=${delta} cashAfter=${player.cash}`,
    delta,
  );
}

export const EFFECTS: Record<string, EffectFn> = {
  /** 行军加成:BeforeMarch 时机累计步数,rollAndMove 掷骰后并入移动步数。params: { steps } */
  moveBonus: (engine, _ctx, params) => {
    engine.addMarchBonus(req(params, "steps"));
    return true;
  },
  /** 得银:属主 +amount。params: { amount } */
  gainCash: (engine, ctx, params) => {
    engine.grantSkillCash(ctx.owner, req(params, "amount"), ctx);
    return true;
  },
  /** 条件得银:DieRolled 时机,骰面恰为 face 时属主 +amount。params: { face, amount } */
  gainIfFace: (engine, ctx, params) => {
    if (ctx.die !== req(params, "face")) return false; // 条件不满足:静默跳过(不记战报/冷却)
    engine.grantSkillCash(ctx.owner, req(params, "amount"), ctx);
    return true;
  },
  // ── 技能扩展内容包(#1145,spec #1144 拆票 A/五):城池与锦囊被动 ──

  /** 访客实际离开己城时，城主获得银两(#1145 深沟高垒)。params: { amount } */
  cashOnOwnCityPassed: (engine, ctx, params) => {
    if (ctx.ownerSeat !== ctx.owner) return false;
    engine.grantSkillCash(ctx.owner, req(params, "amount"), ctx);
    return true;
  },
  /** 被锦囊指向得银(#1145 处变不惊):JinnangAnnounced 时机(scope=others:主体≠属主,
   *  自己用计不触发),属主 ∈ targetSeats 时 +amount 两;未被指向返回 false 静默跳过。
   *  params: { amount } */
  cashIfTargetedByJinnang: (engine, ctx, params) => {
    if (ctx.targetSeats == null)
      throw new Error("处变不惊:JinnangAnnounced 派发缺 targetSeats(时机载荷契约违反)");
    if (!ctx.targetSeats.includes(ctx.owner)) return false;
    engine.grantSkillCash(ctx.owner, req(params, "amount"), ctx);
    return true;
  },
};
