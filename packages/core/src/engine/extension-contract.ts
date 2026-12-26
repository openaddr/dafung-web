// 扩展包的清单、权威入口与校验规则（ADR-0022）。
// packages/core/extensions/ 下每个包各占一个目录，manifest.json 的 entry
// 指向包根下的 JavaScript 文件，默认导出 ExtensionAuthorityContribution。
// 客户端构建时纳入，服务端从磁盘装载。两端通过 extension-registry.ts 注册技能和效果。
import type { EffectFn } from "./effects";
import type { SkillDef } from "./skills";

/** 扩展包清单。id 全局唯一，entry 为不含路径分隔符的文件名。 */
export interface ExtensionManifest {
  /** 包 id:全局唯一(重复装载同名包 = 数据 bug,当场炸)。 */
  id: string;
  /** 显示名(日志/诊断用,不进对局 UI)。 */
  name: string;
  /** 包版本(semver 风格字符串,契约不解析)。 */
  version: string;
  /** 权威侧入口:包根下平铺 JS 文件名(默认导出 ExtensionAuthorityContribution)。 */
  entry: string;
}

/** 权威侧贡献(包入口模块的默认导出):技能与效果,经 extension-registry
 *  注册进引擎既有注册面(SKILLS 技表 / EFFECTS 效果注册表)。
 *  扩展效果同步返回是否生效(EffectFn)，经引擎公共方法改状态。新待决效果由核心逻辑
 *  提供对应时机和可序列化续接。扩展在权威进程内执行，只装载可信代码，禁用 DOM 和 React。 */
export interface ExtensionAuthorityContribution {
  /** 开局纳入全场技能池的主动技、触发型被动技或常驻技能。可以直接登记单项技能。 */
  skills?: SkillDef[];
  /** 追加进效果注册表的效果(TriggerSkill.effect 按 id 查用)。 */
  effects?: Record<string, EffectFn>;
}

/** 权威侧装载单元:manifest(来自 manifest.json)+ 贡献(来自入口模块)——
 *  extension-registry.registerExtensionAuthorityModule 的入参。 */
export interface ExtensionAuthorityModule extends ExtensionAuthorityContribution {
  manifest: ExtensionManifest;
}

/** manifest 必为非空字符串字段(装载面统一校验:缺/空/带路径分隔符 = 包数据 bug,炸出)。 */
function assertPlainFilename(value: unknown, label: string, pkgDir: string): string {
  if (typeof value !== "string" || value === "")
    throw new Error(`扩展包 ${pkgDir}:manifest.${label} 缺失或非非空字符串(包格式 bug)`);
  if (value.includes("/") || value.includes("\\") || value.includes(".."))
    throw new Error(`扩展包 ${pkgDir}:manifest.${label} 必须是包根下平铺文件名(得「${value}」)`);
  return value;
}

/** manifest 形状校验(装载器与注册面共用单源):字段缺失/平铺名违规当场炸(零兜底)。 */
export function assertExtensionManifest(m: unknown, pkgDir: string): ExtensionManifest {
  if (m == null || typeof m !== "object" || Array.isArray(m))
    throw new Error(`扩展包 ${pkgDir}:manifest.json 不是 JSON 对象(包格式 bug)`);
  const raw = m as Record<string, unknown>;
  const id = assertPlainFilename(raw.id, "id", pkgDir);
  for (const key of ["name", "version"] as const) {
    const v = raw[key];
    if (typeof v !== "string" || v === "")
      throw new Error(`扩展包 ${pkgDir}:manifest.${key} 缺失或非非空字符串(包格式 bug)`);
  }
  const entry = assertPlainFilename(raw.entry, "entry", pkgDir);
  const manifest: ExtensionManifest = {
    id,
    name: raw.name as string,
    version: raw.version as string,
    entry,
  };
  return manifest;
}
