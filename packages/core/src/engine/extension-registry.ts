import { SKILLS, isTriggerSkill, type SkillDef } from "./skills";
import { EFFECTS } from "./effects";
import { MOMENTS, MOMENT_STAGES } from "./timing";
import type { ExtensionAuthorityModule, ExtensionManifest } from "./extension-contract";

/** 已装包台账:包 id → 其贡献(精确卸载/冲突检测用)。 */
const installed = new Map<
  string,
  {
    manifest: ExtensionManifest;
    skills: SkillDef[];
    effectIds: string[];
  }
>();

/** 已装包清单(装载完成后的诊断/日志读口;数组序 = 装载序)。 */
export function registeredExtensionPackages(): readonly ExtensionManifest[] {
  return [...installed.values()].map((p) => p.manifest);
}

/** 权威侧注册入口(零兜底:形状/冲突/引用任一不合法即抛,装载中止)。 */
export function registerExtensionAuthorityModule(mod: ExtensionAuthorityModule): void {
  const { manifest } = mod;
  if (manifest.id === "" || manifest.id.includes("/") || manifest.id.includes("\\"))
    throw new Error(`扩展注册:非法包 id「${manifest.id}」`);
  if (installed.has(manifest.id))
    throw new Error(
      `扩展注册:包 id「${manifest.id}」重复装载(已装版本 ${installed.get(manifest.id)!.manifest.version})`,
    );

  const skills = mod.skills ?? [];
  const effects = mod.effects ?? {};
  const effectIds = Object.keys(effects);

  const seenSkillIds = new Set<string>();
  for (const s of skills) {
    if (typeof s.id !== "string" || s.id === "")
      throw new Error(`扩展注册:${manifest.id} 包内存在缺 id 的技能(包数据 bug)`);
    if (seenSkillIds.has(s.id))
      throw new Error(`扩展注册:${manifest.id} 包内技能 id 重复:「${s.id}」`);
    seenSkillIds.add(s.id);
    if (SKILLS.some((x) => x.id === s.id))
      throw new Error(`扩展注册:${manifest.id} 技能 id「${s.id}」与技能表冲突(内置或已装包)`);
  }
  const seenEffectIds = new Set<string>();
  for (const id of effectIds) {
    if (id === "") throw new Error(`扩展注册:${manifest.id} 包内存在空效果 id(包数据 bug)`);
    if (seenEffectIds.has(id))
      throw new Error(`扩展注册:${manifest.id} 包内效果 id 重复:「${id}」`);
    seenEffectIds.add(id);
    if (id in EFFECTS)
      throw new Error(`扩展注册:${manifest.id} 效果 id「${id}」与效果注册表冲突(内置或已装包)`);
  }

  // 引用校验(把派发期数据 bug 提前到装载点):被动技 when 必须是登记时机、effect 必须可解析
  // (内置 ∪ 本包 ∪ 已装包);技效描述必非空(#604 desc 挂技自带,扩展包是裸 JS 类型层
  // 守不住,装载点补位)。
  for (const s of skills) {
    if (isTriggerSkill(s)) {
      if (!MOMENTS.includes(s.when))
        throw new Error(
          `扩展注册:${manifest.id} 技能「${s.id}」挂了未登记时机「${s.when}」(查 core/timing.ts MOMENTS)`,
        );
      if (!MOMENT_STAGES.includes(s.stage))
        throw new Error(`扩展注册:${manifest.id} 技能「${s.id}」挂了未登记时机阶段「${s.stage}」`);
      if (!(s.effect in EFFECTS) && !(s.effect in effects))
        throw new Error(
          `扩展注册:${manifest.id} 技能「${s.id}」引用了不可解析效果「${s.effect}」(内置表与本包均无)`,
        );
      const effect = EFFECTS[s.effect];
      if (effect != null && "choiceMoment" in effect && effect.choiceMoment !== s.when)
        throw new Error(
          `扩展注册:${manifest.id} 技能「${s.id}」的待决效果 ${s.effect} 只允许时机 ${effect.choiceMoment}`,
        );
    }
    if (s.desc == null || s.desc.length === 0)
      throw new Error(`扩展注册:${manifest.id} 技能「${s.id}」缺技效描述(desc)`);
    // 主动技的 kind 结算案穷尽由 core/jinnang-execution.ts 的 never 守卫在编译期/结算期逼出,
    // 此处不重复登记第二份 kind 清单(单一事实源纪律)。
  }
  SKILLS.push(...skills);
  Object.assign(EFFECTS, effects);
  installed.set(manifest.id, {
    manifest,
    skills,
    effectIds,
  });
}

/** 卸载(测试隔离/将来热卸载):按台账精确摘除本包贡献;未装过的 id = bug,炸出。 */
export function unregisterExtensionPackage(id: string): void {
  const pkg = installed.get(id);
  if (pkg == null) throw new Error(`扩展卸载:包「${id}」未装载(状态机 bug)`);
  for (const s of pkg.skills) {
    const idx = SKILLS.indexOf(s);
    if (idx < 0) throw new Error(`扩展卸载:技能「${s.id}」不在注册表(状态机 bug)`);
    SKILLS.splice(idx, 1);
  }
  for (const eid of pkg.effectIds) delete EFFECTS[eid];
  installed.delete(id);
}
