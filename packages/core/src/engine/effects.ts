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
import type { PendingSkillChoice } from "./choices";
import { heroById } from "./heroes";
import { formatMoney } from "./money";
import { addSkillMarks, heroSlotOf } from "./roster";
import { skillById } from "./skills";

/** 效果执行上下文:moment=当前时机;owner=技能属主座位;skillId/slotHeroId=击发技与
 *  其麾下槽位(#1377,效果需按实例落账——技能标记记槽);其余字段(MomentCtx)按时机
 *  语义携带——subject=时机主体座位,die=骰面(DieRolled),amount=金额(CashLost/CashGained/
 *  TreasureSold/TradeSettled/BankruptcySettle),passedSeat/ownerSeat/buyerSeat/sellerSeat=
 *  相关座位,propertyId/treasureId/heroId=涉事资产 id,tileIndex=涉事格。各时机的字段清单
 *  见 timing.ts GameMoment 注释与 docs 分类目录。 */
export interface EffectCtx extends MomentCtx {
  moment: GameMoment;
  owner: number;
  skillId: string;
  slotHeroId: string;
}

/** 同步效果函数返回本次是否生效。 */
export type EffectFn = (
  engine: GameEngine,
  ctx: EffectCtx,
  params: Record<string, number>,
) => boolean;

type ChoiceEffect = (...args: Parameters<EffectFn>) => false | PendingSkillChoice;
type ChoiceEffectFn = ChoiceEffect & { readonly choiceMoment: GameMoment };

/** 原生待决效果只挂在提供对应续接的时机。 */
export function defineChoiceEffect(moment: GameMoment, resolve: ChoiceEffect): ChoiceEffectFn {
  return Object.assign((...args: Parameters<EffectFn>) => resolve(...args), {
    choiceMoment: moment,
  });
}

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
): void {
  const player = engine.players[seat];
  const ownerId = engine.players[ctx.owner].id;
  const hero = heroById(ctx.slotHeroId);
  const skill = skillById(ctx.skillId);
  const before = player.cash;
  player.cash += amount;
  const delta = player.cash - before;
  emitGameEvent(engine, seat, { kind: "cashChanged", delta, reason: "skill" });
  if (delta === 0) return;
  const action = delta > 0 ? "获得" : "支出";
  engine.logEvent(
    "system",
    player.guohao,
    `${player.guohao} 因「${hero.name}」的【${skill.name}】${action} ${formatMoney(Math.abs(delta))}`,
    `skillCash owner=${ownerId} seat=${seat} hero=${hero.id} skill=${skill.id} moment=${ctx.moment} delta=${delta} cashAfter=${player.cash}`,
    delta,
  );
}

export const EFFECTS: Record<string, EffectFn | ChoiceEffectFn> = {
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
  /** 体力回复(#133 华佗):属主 +amount(clamp 0~100 由 addStamina 保证;只加不减,不触发耗竭)。
   *  params: { amount }。落账恒走 ctx.owner(技能持有者)——RoundStart 的 subject=轮次锚点,
   *  与持有者无关。浮字由 staminaChanged(reason=skill) 事件在 fx 面派生,
   *  零实际差无演出(#568)。 */
  regenStamina: (engine, ctx, params) => {
    const before = engine.players[ctx.owner].stamina;
    const after = engine.addStamina(ctx.owner, req(params, "amount"));
    emitGameEvent(engine, ctx.owner, {
      kind: "staminaChanged",
      delta: after - before,
      reason: "skill",
    }); // 事件流(#384):体力变更(被动技,夹紧后实际增减)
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

  // 「你可」可选发动命中时返回待决，由当前时机开窗。

  /** 放逐攒怒(#1377):StaminaLoss 时机(scope=self,伤害=主公损失体力),损失额
   *  (delta 取绝对值)累入本槽技能标记;达 params.threshold 挂「你可」待决。
   *  发动归零与选人罚跳归应答命令。未达阈值返回 false 静默跳过
   *  (不记战报/冷却)。params: { threshold }。ctx.delta 缺失或非负=派发契约违反,炸出。 */
  fangzhuMark: defineChoiceEffect("StaminaLoss", (engine, ctx, params) => {
    if (ctx.delta == null || ctx.delta >= 0)
      throw new Error("放逐:StaminaLoss 派发缺 delta 或非损失方向(时机载荷契约违反)");
    const total = addSkillMarks(
      heroSlotOf(engine.players[ctx.owner], ctx.slotHeroId),
      ctx.skillId,
      -ctx.delta,
    );
    emitGameEvent(engine, ctx.owner, {
      kind: "skillMarksChanged",
      heroId: ctx.slotHeroId,
      skillId: ctx.skillId,
      marks: total,
    });
    if (total < req(params, "threshold")) return false;
    return {
      skillId: ctx.skillId,
      heroId: ctx.slotHeroId,
      ownerSeat: ctx.owner,
      subjectSeat: ctx.subject,
    };
  }),
  /** 行殇询问(#1377):TurnSkipImposed 时机(scope=others,一名其他诸侯进入休整),
   *  原因=耗竭(卧床入休)才挂「你可」待决,目标=被跳者(既定,应答免选人);
   *  缓兵之计(jinnang)与行殇本笔(xingshang)均不触发——后者兼防递归
   *  (发动落账追加的同时机笔不再问)。ctx.reason 缺失=派发契约违反,炸出。 */
  xingshangOffer: defineChoiceEffect("TurnSkipImposed", (_engine, ctx) => {
    if (ctx.reason == null) throw new Error("行殇:TurnSkipImposed 派发缺 reason(时机载荷契约违反)");
    if (ctx.reason !== "exhaustion") return false;
    return {
      skillId: ctx.skillId,
      heroId: ctx.slotHeroId,
      ownerSeat: ctx.owner,
      subjectSeat: ctx.subject,
      targetSeat: ctx.subject,
    };
  }),
};
