// 被动技(TriggerSkill·时机驱动)、主动技(ActiveSkillDef·出牌阶段手动)与静态被动
// (StaticSkillDef·持有即恒常改一条推导值,#1390 英姿)同表同目录;
// 每局把已注册的技能 id 记入全场技能池，诸侯按座位直接记录本局获得的技能。
// 新增技 = 往 SKILLS 加一条纯数据(效果查 packages/core/src/engine/effects.ts 注册表;扩展指南见
// docs/explanation/时机框架.md);新时机/新效果才需要动 timing.ts / effects.ts,
// 本文件永远只是纯数据 + 按 id 的读口。
import type { GameEngine } from "./authority";
import { DEFAULT_DIE_FACES } from "./dice";
import type { GameMoment, MomentStage } from "./timing";

// ── 技能系统:技能即数据(时机框架)。技能 = 「什么时机(when)触发什么效果(effect,查
// packages/core/src/engine/effects.ts 注册表)+ 纯数据参数(params)」;派发器统一在 authority.ts dispatchMoment。
export interface TriggerSkill {
  id: string; // 唯一 id(如 "jixing";同时是诸侯持技的冷却键)
  name: string; // 技名(如 "疾行";UI 技名 chips 与规则页用,#358;纯展示,不参与判定)
  desc: string; // 技效说明(玩家可见;卡面技能区和技能全览消费;#604 每技自带)
  stage: MomentStage;
  when: GameMoment; // 触发时机(查 packages/core/src/engine/timing.ts)
  effect: string; // EffectId,查 packages/core/src/engine/effects.ts 注册表;未知 id 派发时直接抛错(数据 bug)
  params?: Record<string, number>; // 效果参数(纯数据,可序列化)
  cooldown?: number; // 冷却(单位:轮，记于诸侯持技 lastFiredRound)
  /** 技能属主(owner)与时机主体(subject)/当前行动者的关系;缺省 = "self":
   *  - "self":属主是时机主体(我的骰/我的失银/我的回合…)
   *  - "others":时机主体不是属主(别人失银/别人掷骰…)
   *  - "any":主体不限(任何人,含属主自己)
   *  - "actor":时机主体为当前行动诸侯，属主不限。 */
  scope?: "self" | "actor" | "others" | "any";
  /** 「你可」应答确认发动时，将这项技能的标记归零。 */
  fireResetsMarks?: boolean;
}

/** 诸侯主动技(#188 档 3):数据声明,与被动技(TriggerSkill·时机驱动)同表并存。
 *  主动技走各自的机制结算，相关时机由该结算点派发。
 *  目标校验单源在 choices.ts(引擎命令提交时复核,UI/bot 永不裁决,ADR-0013)。 */
export interface ActiveSkillDef {
  id: string; // 唯一(同时是诸侯持技的冷却键)
  name: string; // 技名，如火攻
  cooldown: number; // 冷却(轮):发动后过 cooldown 轮才可再发动
  desc: string; // 卷轴文案(效果自证,与结算互证)
  /** 目标域:none=无目标(发动即结算);other=一名其他存活玩家;any=任一存活玩家(含自己);
   *  city=一座合法城(#1388 T2 城目标域:候选=合法城清单,谓词单源 choices.skillCityTargets
   *  ——距离 ≤ params.range 且城主为他人;提交通道=目标城 tileIndex)。 */
  target: "none" | "other" | "any" | "city";
  /** 结算路径(游戏内唯一定义处):fireBlast=对目标城造成 params.damage 点火焰伤害
   *  (结算单点 defense.applyCityDamage,#1388;#1389 起火烧连营锦囊路同走该单点);
   *  relief=付费恢复体力。 */
  kind: "fireBlast" | "relief";
  /** 技能参数(纯数据,可序列化):fireBlast={range,damage};relief={cost,stamina}。 */
  params?: Record<string, number>;
}

/** 静态被动(#1390 英姿首例):无时机、无结算、无冷却——持有即恒常改一条**推导值**
 *  (现役唯一=骰面数,查询口 skillDieFaces 单源推导,不入快照/不经派发/无快照双源)。
 *  与 TriggerSkill(时机驱动)、ActiveSkillDef(出牌手动)同表三形;卡面/全览/手册
 *  按形制渲染(非 active 非 trigger = 静态)。 */
export interface StaticSkillDef {
  id: string; // 唯一(查询口按 id 判持有,如 skillDieFaces 判 yingzi)
  name: string; // 英姿(卡面/全览/手册展示,#358)
  desc: string; // 技效说明(玩家可见;#604 每技自带)
}

/** 技能(被动 ∪ 主动 ∪ 静态被动)统一形状:技表条目;查得后经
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
    id: "jixing",
    name: "疾行",
    desc: "行军前，本次行军的步数加 1。",
    when: "BeforeMarch",
    stage: "during",
    effect: "moveBonus",
    params: { steps: 1 },
    scope: "self",
  },
  {
    id: "yuli",
    name: "渔利",
    desc: "其他诸侯失银时，你获得 50 两。",
    when: "CashLost",
    stage: "during",
    effect: "gainCash",
    params: { amount: 50 },
    scope: "others",
  },
  {
    id: "zhijin",
    name: "掷金",
    desc: "任一诸侯行军时掷出 6 点，你获得 20 两。",
    when: "DieRolled",
    stage: "during",
    effect: "gainIfFace",
    params: { face: 6, amount: 20 },
    scope: "any",
  },
  {
    id: "delongwangshu",
    name: "得陇望蜀",
    desc: "你每获得一件珍宝，获得 100 两。",
    when: "TreasureGained",
    stage: "during",
    effect: "gainCash",
    params: { amount: 100 },
    scope: "self",
  },
  {
    id: "shengougolei",
    name: "深沟高垒",
    desc: "其他诸侯每经过一座你的城池且未在该城停下，你获得 20 两。",
    when: "MarchPassedCity",
    stage: "during",
    effect: "cashOnOwnCityPassed",
    params: { amount: 20 },
    // scope="any":主体=行人,受益人=城主(ctx.ownerSeat);落点格不派、拦停即止皆框架语义。
    scope: "any",
  },
  {
    id: "taoguangyanghui",
    name: "韬光养晦",
    desc: "你被强加跳回合时，每笔登记使你获得 100 两。",
    when: "TurnSkipImposed",
    stage: "during",
    effect: "gainCash",
    params: { amount: 100 },
    scope: "self",
  },
  {
    id: "chubianbujing",
    name: "处变不惊",
    desc: "其他诸侯宣布使用锦囊并指向你或你名下的城池时，你获得 10 两。",
    when: "JinnangAnnounced",
    stage: "during",
    effect: "cashIfTargetedByJinnang",
    params: { amount: 10 },
    // scope="others":主体=用计者,自己用计不触发;「属主 ∈ targetSeats」在效果内判。
    scope: "others",
  },
  {
    id: "suifeng",
    name: "岁俸",
    desc: "每个实际回合开始时，你获得 2 两。",
    when: "TurnStart",
    stage: "during",
    effect: "gainCash",
    params: { amount: 2 },
    scope: "any",
  },
  // 放逐在触发时可选择是否发动。
  {
    id: "fangzhu",
    name: "放逐",
    desc: "你损失体力时，获得等量的「放逐」标记。此时若已有至少 60 枚标记，你可指定一名其他诸侯，使其跳过下一个回合，并清空你的「放逐」标记。",
    when: "StaminaLoss",
    stage: "during",
    effect: "fangzhuMark",
    params: { threshold: 60 },
    scope: "self", // 伤害=主公损失体力:主体恒属主本人(体力唯一写口内派发)
    fireResetsMarks: true, // 发动重置「放逐」标记数(超出 60 的部分随归零舍弃)
  },
  {
    id: "xingshang",
    name: "行殇",
    desc: "其他诸侯因耗竭进入休整前，向你支付 100 两。现金不足时，支付其全部现金。",
    when: "BeforeExhaustionRest",
    stage: "during",
    effect: "collectCash",
    params: { amount: 100 },
    scope: "others",
  },
  // ── 静态被动:持有即恒常,无时机/无结算/无冷却——
  // 骰面数由持有状态经 skillDieFaces 推导(下方查询口单源),不入快照(免双源);
  // 不经 dispatchMoment(两形守卫皆 false,派发/出牌卷轴/技能卡三面天然跳过)。
  // ──
  {
    id: "yingzi",
    name: "英姿",
    desc: "你行军或拼点时使用七面骰，点数为 1 至 7。",
  },
  // ── 主动技(出牌阶段手动,#188 档 3)──
  {
    id: "huogong",
    name: "火攻",
    cooldown: 5,
    // 目标由 choices.skillCityTargets 校验，结算走统一城池伤害。
    desc: "出牌阶段，你可指定距离你 5 格以内的一座其他诸侯的城池，对其造成 10 点火焰伤害。实际扣除防御值且未破防时，施加燃烧或续火。",
    target: "city",
    kind: "fireBlast",
    params: { range: 5, damage: 10 },
  },
  {
    id: "qingnang",
    name: "青囊",
    cooldown: 3,
    desc: "出牌阶段，你可花费 100 两，令一名在场诸侯恢复 30 点体力。你可以指定自己。",
    target: "any",
    kind: "relief",
    params: { cost: 100, stamina: 30 },
  },
];

/** 按技 id 查技(表含扩展注册;查无 = 数据 bug,炸出)。 */
export function skillById(id: string): SkillDef {
  const skill = SKILLS.find((s) => s.id === id);
  if (skill == null) throw new Error(`技能目录外 id:${id}(core/skills.ts SKILLS 无此 id)`);
  return skill;
}

/** 按技 id 查主动技(技 id 同时是诸侯持技的冷却键,与 TriggerSkill.id 同口径);
 *  查无/非主动 = 数据 bug,炸出。 */
export function activeSkillById(id: string): ActiveSkillDef {
  const skill = skillById(id);
  if (!isActiveSkill(skill)) throw new Error(`技能 ${id} 不是主动技(数据 bug)`);
  return skill;
}

// ── 骰面数查询口(#1390 英姿;掷骰面数唯一单源)──

/** 英姿技 id(面数推导的持有判据;与 SKILLS 表条目同源,常量供查询口与测试引用)。 */
export const YINGZI_SKILL_ID = "yingzi";

/** 持有英姿的诸侯在行军、拼点和探宝时使用七面骰。 */
export function skillDieFaces(e: GameEngine, seat: number): number {
  const p = e.players[seat];
  if (p == null) throw new Error(`skillDieFaces:座位 ${seat} 不存在(共 ${e.players.length} 席)`);
  const hasYingzi = p.heldSkills.some(({ skillId }) => skillId === YINGZI_SKILL_ID);
  return hasYingzi ? DEFAULT_DIE_FACES + 1 : DEFAULT_DIE_FACES;
}
