// 锦囊牌面的陈列数据。牌名和效果正文从 core 的锦囊目录读取。
import type { JinnangTag, JinnangTargetDomain } from "@dafung/core/engine/jinnang";

/**
 * 剥离 text 的计法别称前缀:按第一个全角冒号「:」切分——冒号前是四字计名别称
 * (如「二虎竞食」),后是效果正文。牌面笺脚只渲染 body(2026-09-24 原型评审定:
 * 牌名+别称双层命名在 120×160 上既挤又惑),别称随全文进详情(detail 渲染 def.text 原文)。
 * 无冒号时 alias=null、body=全文。
 */
export function jinnangAliasSplit(text: string): { alias: string | null; body: string } {
  const i = text.indexOf(":");
  if (i < 0) return { alias: null, body: text };
  return { alias: text.slice(0, i), body: text.slice(i + 1) };
}

/** 五族映射:族色 token、章字、CSS 族色类(jinnang-card.css 的 .f-*,单测钉 CSS 镜像)。
 *  牌面族色 = tags[0]。 */
export const JINNANG_FAMILY: Record<
  JinnangTag,
  { token: string; label: string; faceClass: string }
> = {
  谋: { token: "--color-seal-qing", label: "谋", faceClass: "f-mou" }, // 黛青
  攻: { token: "--color-danger", label: "攻", faceClass: "f-gong" }, // 朱砂
  守: { token: "--color-road-side", label: "守", faceClass: "f-shou" }, // 赭石
  援: { token: "--color-money", label: "援", faceClass: "f-yuan" }, // 青绿
  即时: { token: "--color-jishi", label: "即时", faceClass: "f-shi" }, // 靛青(#281 反应锦囊正式族)
};

/** 目标域中文(牌面用语规范口径,与 core/jinnang.ts 文件头注释同一版)。 */
export const JINNANG_TARGET_LABEL: Record<JinnangTargetDomain, string> = {
  self: "自身",
  one: "指定一名其他诸侯",
  "two-others": "指定两名其他诸侯",
  "all-others": "其余所有诸侯",
  "one-city": "指定任意一座城",
  reaction: "反应窗打出",
};
