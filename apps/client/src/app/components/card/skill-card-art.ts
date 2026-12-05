/** 画心随技能 ID 登记，各自用于常态和详情牌框。 */
const SKILL_ART: ReadonlyMap<string, string> = new Map([
  ["jixing", "战马疾驰扬起尘土"],
  ["yuli", "渔网从水中兜起一枚银锭"],
  ["zhijin", "六点骰子掷落在铜钱上方"],
  ["delongwangshu", "打开的宝匣里放着玉坠"],
  ["shengougolei", "壕沟后筑起木栅和壁垒"],
  ["taoguangyanghui", "闭窗下裹在布里的带鞘剑"],
  ["chubianbujing", "风中书卷旁的茶盏"],
  ["suifeng", "俸禄簿上摆着铜秤和银锭"],
  ["fangzhu", "独行者穿过关门"],
  ["xingshang", "柳枝上垂挂一盏白灯"],
  ["yingzi", "墨绿漆盘里的象牙色骰子"],
  ["huogong", "烈焰映照城垒"],
  ["qingnang", "青色药囊与草药"],
]);

function skillArtUrl(skillId: string): string {
  return `/assets/skills/${skillId}.webp`;
}

export const SKILL_ART_URLS = Array.from(SKILL_ART.keys(), skillArtUrl);

export function skillCardArt(skillId: string) {
  const alt = SKILL_ART.get(skillId);
  if (alt === undefined) throw new Error(`技能「${skillId}」缺少技能卡画心`);
  return { src: skillArtUrl(skillId), alt };
}
