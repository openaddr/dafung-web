// 珍宝系统:数据驱动的珍宝定义 + 牌堆管理。
// 新增珍宝 = 往 TREASURES 加一条 TreasureDef。牌堆自动初始化。
import { cityTradeTermsOf, type PropertyDef } from "./economy";

/** 珍宝定义(牌堆实例与玩家持有共用)。 */
export interface TreasureDef {
  id: string; // 牌堆展开后带唯一序号
  name: string;
  level: number; // 1–7
  count?: number; // 牌堆中数量(仅 TREASURES 表用)
  desc?: string; // 风味描述
  image?: string; // 静态珍宝目录画心(public 下)。
}

export const TREASURES: (TreasureDef & { image: string })[] = [
  {
    id: "edict",
    name: "带血的诏书",
    level: 6,
    count: 1,
    desc: "衣带诏,董承受命",
    image: "/assets/treasures/treasure-edict.webp",
  },
  {
    id: "seal",
    name: "传国玉玺",
    level: 7,
    count: 1,
    desc: "受命于天,既寿永昌",
    image: "/assets/treasures/treasure-seal.webp",
  },
  {
    id: "lychee",
    name: "新鲜的荔枝",
    level: 5,
    count: 3,
    desc: "一骑红尘妃子笑",
    image: "/assets/treasures/treasure-lychee.webp",
  },
  {
    id: "hu",
    name: "小斛",
    level: 2,
    count: 3,
    desc: "曹操小斛杀粮官",
    image: "/assets/treasures/treasure-hu.webp",
  },
  {
    id: "hat",
    name: "草帽",
    level: 1,
    count: 1,
    desc: "编草为生,布衣起家",
    image: "/assets/treasures/treasure-hat.webp",
  },
  {
    id: "qingnang",
    name: "青囊书残卷",
    level: 4,
    count: 5,
    desc: "华佗遗书,残缺不全",
    image: "/assets/treasures/treasure-qingnang.webp",
  },
  // ── 起手珍宝目录扩容(#1100):1 级八品种各 2 件 + 断弦琴/粮册,1 级池合计 17 件
  // (8 人局开局发放 16 件后余 1)。
  {
    id: "zhuojiu",
    name: "浊酒",
    level: 1,
    count: 2,
    desc: "一壶浊酒,笑谈古今",
    image: "/assets/treasures/treasure-zhuojiu.webp",
  },
  {
    id: "hubing",
    name: "胡饼",
    level: 1,
    count: 2,
    desc: "灵帝所好、京师争炊的胡饼",
    image: "/assets/treasures/treasure-hubing.webp",
  },
  {
    id: "suanchou",
    name: "算筹",
    level: 1,
    count: 2,
    desc: "账房先生握了一辈子的竹签",
    image: "/assets/treasures/treasure-suanchou.webp",
  },
  {
    id: "pushan",
    name: "蒲扇",
    level: 1,
    count: 2,
    desc: "夏夜摇来凉风的老蒲扇",
    image: "/assets/treasures/treasure-pushan.webp",
  },
  {
    id: "suoyi",
    name: "蓑衣",
    level: 1,
    count: 2,
    desc: "一蓑烟雨的老蓑衣",
    image: "/assets/treasures/treasure-suoyi.webp",
  },
  {
    id: "qingmei",
    name: "青梅",
    level: 1,
    count: 2,
    desc: "煮酒论英雄的同款青梅",
    image: "/assets/treasures/treasure-qingmei.webp",
  },
  {
    id: "shimo",
    name: "石磨",
    level: 1,
    count: 2,
    desc: "张飞悬肉压井的石磨",
    image: "/assets/treasures/treasure-shimo.webp",
  },
  {
    id: "doudai",
    name: "豆袋",
    level: 1,
    count: 2,
    desc: "云长落难时贩豆的袋子",
    image: "/assets/treasures/treasure-doudai.webp",
  },
  {
    id: "duanxian",
    name: "断弦琴",
    level: 5,
    count: 1,
    desc: "空城城头武侯抚琴的那张琴",
    image: "/assets/treasures/treasure-duanxian.webp",
  },
  {
    id: "liangce",
    name: "粮册",
    level: 3,
    count: 1,
    desc: "管粮官王垕的账册,小斛亏空笔笔在案",
    image: "/assets/treasures/treasure-liangce.webp",
  },
];

/** 展开的珍宝实例在目录编号末尾带流水号。 */
export function treasureCatalogEntryOf(id: string) {
  const catalogId = id.replace(/-\d+$/u, "");
  const entry = TREASURES.find((treasure) => treasure.id === catalogId);
  if (entry === undefined) throw new Error(`珍宝实例 ${id} 不在 TREASURES 目录`);
  return entry;
}

/** 珍宝等级对应的指导价（两）。 */
export const TREASURE_PRICE: Record<number, number> = {
  1: 100,
  2: 200,
  3: 300,
  4: 400,
  5: 600,
  6: 800,
  7: 1200,
};

/** 珍宝指导价(两):查表;缺等级 = 数据 bug,直接抛错(零兜底)。集中一处,供引擎/UI 复用。 */
export function guidePriceOf(level: number): number {
  const price = TREASURE_PRICE[level];
  if (price == null) throw new Error(`珍宝等级 ${level} 无指导价(TREASURE_PRICE 缺项,数据 bug)`);
  return price;
}

/** 坐地起价售价为指导价 × 当级乘数 + 当级加值，四舍五入。 */
export function premiumPriceOf(
  guidePrice: number,
  def: Pick<PropertyDef, "tradeAdd" | "tradeMult">,
  cityLevel: number,
): number {
  const { multiplier, addition } = cityTradeTermsOf(def, cityLevel);
  return Math.round(guidePrice * multiplier + addition);
}

/** 初始化牌堆:展开所有珍宝为单独实例(如 荔枝 ×3 → 3 张)。 */
export function createTreasureDeck(): TreasureDef[] {
  const deck: TreasureDef[] = [];
  let serial = 0;
  for (const def of TREASURES) {
    for (let i = 0; i < (def.count ?? 1); i++) {
      deck.push({ ...def, id: `${def.id}-${serial++}` });
    }
  }
  return deck;
}
