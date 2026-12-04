// 锦囊牌面的陈列数据。牌名和效果正文从 core 的锦囊目录读取。
import type { JinnangTag, JinnangTargetDomain } from "@dafung/core/engine/jinnang";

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
  one: "单人目标",
  "two-others": "指定两名其他诸侯",
  "all-others": "其余所有诸侯",
  "one-city": "指定一座城池",
  reaction: "反应窗打出",
};
