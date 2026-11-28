export const MATCH_CARD_ART_ATLAS = "/assets/jinnang/v27-card-art-atlas.webp";

interface StillArt {
  src: string;
  alt: string;
}

type JinnangStoryArt = StillArt | (StillArt & { column: 0 | 1 | 2 | 3; row: 0 | 1 });

/** 目录牌名与 V27 的画心一一对应，详情和常态牌面共用。 */
export const JINNANG_STORY_ART: ReadonlyMap<string, JinnangStoryArt> = new Map([
  ["连环计", { src: "/assets/jinnang/v27-duel.webp", alt: "两名将领隔着军案掷骰" }],
  ["缓兵之计", { src: "/assets/jinnang/v27-delay.webp", alt: "马车陷在泥路上，骑手驻足等待" }],
  ["窃玉偷香", { src: "/assets/jinnang/v27-steal.webp", alt: "蒙面人从漆匣中取出一枚玉璧" }],
  ["半路杀出", { src: "/assets/jinnang/v27-ambush.webp", alt: "城外关卡的守军用拒马拦下一名骑手" }],
  [
    "挟天子以令诸侯",
    { src: "/assets/jinnang/v27-imperial.webp", alt: "曹操向端坐殿上的汉献帝奉上诏书" },
  ],
  ["火烧连营", { src: MATCH_CARD_ART_ATLAS, column: 0, row: 0, alt: "烈焰从城楼屋顶腾起" }],
  ["军情密探", { src: MATCH_CARD_ART_ATLAS, column: 1, row: 0, alt: "带红缨的骑手策马疾驰" }],
  ["袭扰", { src: MATCH_CARD_ART_ATLAS, column: 1, row: 0, alt: "带红缨的骑手策马疾驰" }],
  [
    "识破诡计",
    { src: MATCH_CARD_ART_ATLAS, column: 2, row: 0, alt: "双手解开系着印章和红绳的竹简" },
  ],
  ["横征暴敛", { src: MATCH_CARD_ART_ATLAS, column: 3, row: 0, alt: "朱色羽扇和燃烧的铜灯" }],
  ["求贤令", { src: MATCH_CARD_ART_ATLAS, column: 2, row: 1, alt: "身着蓝色铠袍的年轻将领" }],
]);

export const JINNANG_ART_URLS = [
  ...new Set(Array.from(JINNANG_STORY_ART.values(), ({ src }) => src)),
];
