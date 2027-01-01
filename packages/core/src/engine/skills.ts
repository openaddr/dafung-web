// 主动技与被动技同表同目录。主动技在出牌阶段手动发动，被动技按时机或持有状态生效。
// 每局把已注册的技能 id 记入全场技能池，玩家按座位直接记录本局获得的技能。
// 新增技 = 往 SKILLS 加一条纯数据(效果查 packages/core/src/engine/effects.ts 注册表;扩展指南见
// docs/explanation/时机框架.md);新时机/新效果才需要动 timing.ts / effects.ts,
// 本文件永远只是纯数据 + 按 id 的读口。
import type { Player } from "./model";
import { DEFAULT_DIE_FACES, YINGZI_DIE_FACES } from "./dice";
import type { GameMoment, MomentStage } from "./timing";

// ── 技能系统:技能即数据(时机框架)。技能 = 「什么时机(when)触发什么效果(effect,查
// packages/core/src/engine/effects.ts 注册表)+ 纯数据参数(params)」;派发器统一在 authority.ts dispatchMoment。
export interface TriggerSkill {
  id: string; // 唯一 id(如 "zhijin";同时是玩家持技的冷却键)
  name: string; // 技名(如 "六六大顺";UI 技名 chips 与规则页用,#358;纯展示,不参与判定)
  desc: string; // 技效说明(玩家可见;卡面技能区和技能全览消费;#604 每技自带)
  stage: MomentStage;
  when: GameMoment; // 触发时机(查 packages/core/src/engine/timing.ts)
  effect: string; // EffectId,查 packages/core/src/engine/effects.ts 注册表;未知 id 派发时直接抛错(数据 bug)
  params?: Record<string, number>; // 效果参数(纯数据,可序列化)
  cooldown?: number; // 冷却(单位:轮，记于玩家持技 lastFiredRound)
  /** 技能属主(owner)与时机主体(subject)/当前行动者的关系;缺省 = "self":
   *  - "self":属主是时机主体(我的骰/我的失银/我的回合…)
   *  - "others":时机主体不是属主(别人失银/别人掷骰…)
   *  - "any":主体不限(任何人,含属主自己)
   *  - "actor":时机主体为当前行动玩家，属主不限。 */
  scope?: "self" | "actor" | "others" | "any";
}

/** 玩家主动技(#188 档 3):数据声明,与被动技(TriggerSkill·时机驱动)同表并存。
 *  主动技走各自的机制结算，相关时机由该结算点派发。
 *  目标校验单源在 choices.ts(引擎命令提交时复核,UI/bot 永不裁决,ADR-0013)。 */
export type ActiveSkillDef = {
  id: string; // 唯一(同时是玩家持技的冷却键)
  name: string; // 技名，如火攻
  cooldown: number; // 冷却(轮):发动后过 cooldown 轮才可再发动
  desc: string; // 卷轴文案(效果自证,与结算互证)
} & (
  | { target: "city"; kind: "fireBlast"; params: { range: number; damage: number } }
  | { target: "hand"; kind: "exchange" }
);

/** 静态被动(#1390 八面威风首例):无时机、无结算、无冷却——持有即恒常改一条**推导值**
 *  (现役唯一=骰面数,查询口 skillDieFaces 单源推导,不入快照/不经派发/无快照双源)。
 *  与时机驱动的被动技共用牌面类型。 */
export interface StaticSkillDef {
  id: string; // 唯一(查询口按 id 判持有,如 skillDieFaces 判 yingzi)
  name: string; // 八面威风(卡面/全览/手册展示,#358)
  desc: string; // 技效说明(玩家可见;#604 每技自带)
}

/** 技能表条目，查得后经
 *  isTriggerSkill/isActiveSkill/isStaticSkill 收窄。 */
export type SkillDef = TriggerSkill | ActiveSkillDef | StaticSkillDef;

export function isTriggerSkill(skill: SkillDef): skill is TriggerSkill {
  return "when" in skill;
}

export function isActiveSkill(skill: SkillDef): skill is ActiveSkillDef {
  return "kind" in skill;
}

export function isStaticSkill(skill: SkillDef): skill is StaticSkillDef {
  return !isTriggerSkill(skill) && !isActiveSkill(skill);
}

/** 冷却以本席这项技能上次实际发动的轮次计算。 */
export function skillCooldownLeft(
  round: number,
  lastFired: number | null | undefined,
  cooldown: number,
): number {
  if (lastFired == null) return 0;
  return Math.max(0, cooldown - (round - lastFired));
}

/** 技表(id 全局唯一由本表自证;扩展经 extension-registry 注册并入同表)。 */
export const SKILLS: SkillDef[] = [
  // ── 被动技(时机驱动)──
  {
    id: "yuli",
    name: "渔翁得利",
    desc: "每轮每名对手首次失去银子时，你获得 15 两。主动支出不计。",
    when: "CashLost",
    stage: "during",
    effect: "gainCash",
    params: { amount: 15 },
    scope: "others",
  },
  {
    id: "zhijin",
    name: "六六大顺",
    desc: "任一玩家行军掷出 6 点时，你获得 50 两。",
    when: "DieRolled",
    stage: "during",
    effect: "gainIfFace",
    params: { face: 6, amount: 50 },
    scope: "any",
  },
  {
    id: "delongwangshu",
    name: "招财进宝",
    desc: "每得一件珍宝，你获得 75 两。",
    when: "TreasureGained",
    stage: "during",
    effect: "gainCash",
    params: { amount: 75 },
    scope: "self",
  },
  {
    id: "shengougolei",
    name: "车水马龙",
    desc: "对手每经过你的一座城池，你获得 30 两。",
    when: "MarchPassedCity",
    stage: "during",
    effect: "cashOnOwnCityPassed",
    params: { amount: 30 },
    // scope="any":主体=行人,受益人=城主(ctx.ownerSeat);落点格不派、拦停即止皆框架语义。
    scope: "any",
  },
  {
    id: "chubianbujing",
    name: "处变不惊",
    desc: "你或己城成为对手锦囊的目标时，你立即获得 15 两。每张锦囊限一次。",
    when: "JinnangAnnounced",
    stage: "during",
    effect: "cashIfTargetedByJinnang",
    params: { amount: 15 },
    // scope="others":主体=用计者,自己用计不触发;「属主 ∈ targetSeats」在效果内判。
    scope: "others",
  },
  {
    id: "kongchengji",
    name: "空城计",
    desc: "敌方的攻击或燃烧将使己城破防时，该城保留 1 点防御值。",
    when: "PropertyThreatened",
    stage: "during",
    effect: "preserveLastDefense",
    cooldown: 3,
    scope: "self",
  },
  {
    id: "caochuanjiejian",
    name: "草船借箭",
    desc: "己城受到【投石】或【冲车】的伤害后，你获得对方打出的原牌。",
    when: "SiegeHit",
    stage: "during",
    effect: "borrowArrows",
    cooldown: 1,
    scope: "self",
  },
  {
    id: "suifeng",
    name: "细水长流",
    desc: "任一玩家的回合开始时，你获得 8 两。",
    when: "TurnStart",
    stage: "during",
    effect: "gainCash",
    params: { amount: 8 },
    scope: "any",
  },
  // ── 被动技(常驻)：skillDieFaces 按持有状态推导骰面数。 ──
  {
    id: "yingzi",
    name: "八面威风",
    desc: "你的骰子改为八面骰。",
  },
  // ── 主动技(出牌阶段手动,#188 档 3)──
  {
    id: "huogong",
    name: "火攻",
    cooldown: 5,
    // 目标由 choices.skillCityTargets 校验，结算走统一城池伤害。
    desc: "出牌阶段，你可对 3 格内的一座敌城造成 10 点火焰伤害。若未破防，点燃该城或延长燃烧。",
    target: "city",
    kind: "fireBlast",
    params: { range: 3, damage: 10 },
  },
  {
    id: "zhiheng",
    name: "制衡",
    cooldown: 1,
    desc: "出牌阶段，你可弃置至少一张锦囊，再摸等量锦囊。",
    target: "hand",
    kind: "exchange",
  },
];

/** 按技 id 查技(表含扩展注册;查无 = 数据 bug,炸出)。 */
export function skillById(id: string): SkillDef {
  const skill = SKILLS.find((s) => s.id === id);
  if (skill == null)
    throw new Error(`技能目录外 id:${id}（见 packages/core/src/engine/skills.ts 的 SKILLS）`);
  return skill;
}

/** 按技 id 查主动技(技 id 同时是玩家持技的冷却键,与 TriggerSkill.id 同口径);
 *  查无/非主动 = 数据 bug,炸出。 */
export function activeSkillById(id: string): ActiveSkillDef {
  const skill = skillById(id);
  if (!isActiveSkill(skill)) throw new Error(`技能 ${id} 不是主动技(数据 bug)`);
  return skill;
}

// ── 骰面数查询口(#1390 八面威风;掷骰面数唯一单源)──

/** 八面威风的技能 id(面数推导的持有判据;与 SKILLS 表条目同源,常量供查询口与测试引用)。 */
export const YINGZI_SKILL_ID = "yingzi";

/** 持有八面威风的玩家在行军、拼点和探宝时使用八面骰。 */
export function skillDieFaces(
  e: { readonly players: readonly Pick<Player, "heldSkills">[] },
  seat: number,
): number {
  const p = e.players[seat];
  if (p == null) throw new Error(`skillDieFaces:座位 ${seat} 不存在(共 ${e.players.length} 席)`);
  const hasYingzi = p.heldSkills.some(({ skillId }) => skillId === YINGZI_SKILL_ID);
  return hasYingzi ? YINGZI_DIE_FACES : DEFAULT_DIE_FACES;
}
