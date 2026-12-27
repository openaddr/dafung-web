export const MATCH_CARD_ART_ATLAS = "/assets/jinnang/v27-card-art-atlas.webp";

interface StillArt {
  src: string;
  alt: string;
}

type JinnangStoryArt = StillArt | (StillArt & { column: 0 | 1 | 2 | 3; row: 0 | 1 });

/** 目录牌名与画心一一对应，详情和常态牌面共用。 */
export const JINNANG_STORY_ART: ReadonlyMap<string, JinnangStoryArt> = new Map<
  string,
  JinnangStoryArt
>([
  ["兵粮寸断", { src: "/assets/jinnang/v27-delay.webp", alt: "马车陷在泥路上，骑手驻足等待" }],
  ["窃玉偷香", { src: "/assets/jinnang/v27-steal.webp", alt: "蒙面人从漆匣中取出一枚玉璧" }],
  ["半路杀出", { src: "/assets/jinnang/v27-ambush.webp", alt: "城外关卡的守军用拒马拦下一名骑手" }],
  [
    "挟天子以令诸侯",
    { src: "/assets/jinnang/v27-imperial.webp", alt: "曹操向端坐殿上的汉献帝奉上诏书" },
  ],
  ["火烧连营", { src: MATCH_CARD_ART_ATLAS, column: 0, row: 0, alt: "烈焰从城楼屋顶腾起" }],
  ["军情密探", { src: "/assets/jinnang/scout.webp", alt: "密探手握密札，隔着城墙遥望月下的敌楼" }],
  [
    "识破诡计",
    { src: MATCH_CARD_ART_ATLAS, column: 2, row: 0, alt: "双手解开系着印章和红绳的竹简" },
  ],
  ["横征暴敛", { src: MATCH_CARD_ART_ATLAS, column: 3, row: 0, alt: "朱色羽扇和燃烧的铜灯" }],
  ["随机应变", { src: "/assets/jinnang/counter.webp", alt: "几人围坐灯下，展开竹简商议军策" }],
  ["投石", { src: "/assets/jinnang/stone-shot.webp", alt: "投石飞向城墙，石缝扬起尘土" }],
  ["冲车", { src: "/assets/jinnang/ram.webp", alt: "装着撞木的冲车抵近城门" }],
  ["急行令", { src: "/assets/jinnang/march-order.webp", alt: "执红旗的骑手沿山路疾驰" }],
  ["临阵磨枪", { src: "/assets/jinnang/sharpen-spear.webp", alt: "城门前的士兵在磨石上磨枪" }],
  ["布防", { src: "/assets/jinnang/fortify.webp", alt: "守军在城门内加固门闩" }],
  ["修缮", { src: "/assets/jinnang/city-mend.webp", alt: "工匠在城墙脚手架上修补垛口" }],
  ["增援", { src: "/assets/jinnang/reinforce.webp", alt: "载着修城物料的车沿路驶向城门" }],
  ["净化", { src: "/assets/jinnang/purify.webp", alt: "执羽扇的谋士站在雨后城墙上，远处薄雾散去" }],
  ["略胜一筹", { src: "/assets/jinnang/roll-bonus.webp", alt: "谋士在骰子旁添上一支竹筹" }],
  ["寻宝", { src: "/assets/jinnang/seek-treasure.webp", alt: "油灯照亮漆匣里的玉璧" }],
  ["过河拆桥", { src: "/assets/jinnang/dismantle.webp", alt: "折断的木桥与湍流" }],
]);

export const JINNANG_ART_URLS = [
  ...new Set(Array.from(JINNANG_STORY_ART.values(), ({ src }) => src)),
];
