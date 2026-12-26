// 锦囊牌面的陈列数据。牌名和效果正文从 core 的锦囊目录读取。
import type { JinnangTag, JinnangTargetDomain } from "@dafung/core/engine/jinnang";

/** 以 tags[0] 确定牌面的族色、章字和 CSS 类。 */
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

/** 牌面显示的目标范围。 */
export const JINNANG_TARGET_LABEL: Record<JinnangTargetDomain, string> = {
  self: "自身",
  one: "单人目标",
  "all-others": "其余所有玩家",
  "one-city": "指定一座城池",
  reaction: "应答时打出",
};
