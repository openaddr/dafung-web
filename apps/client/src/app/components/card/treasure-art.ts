import { TREASURES } from "@dafung/core/engine/treasures";
import { MATCH_CARD_ART_ATLAS } from "./jinnang-art";

const V27_TREASURE_IMAGES = new Set([
  "duanxian",
  "edict",
  "hat",
  "hu",
  "hubing",
  "liangce",
  "lychee",
  "pushan",
  "qingmei",
  "qingnang",
  "suanchou",
  "suoyi",
]);

/** 牌面和预热共用同一批图稿。手册仍展示目录大图。 */
export function treasureCardArt({ id, image }: (typeof TREASURES)[number]) {
  if (id === "zhuojiu" || id === "seal")
    return { kind: "atlas", src: MATCH_CARD_ART_ATLAS, column: id === "zhuojiu" ? 0 : 1 } as const;
  if (V27_TREASURE_IMAGES.has(id))
    return { kind: "card", src: `/assets/treasures/v27-${id}.webp` } as const;
  if (!image) throw new Error(`珍宝「${id}」缺少目录画心`);
  return { kind: "catalog", src: image } as const;
}

export const TREASURE_ART_URLS = [...new Set(TREASURES.map((item) => treasureCardArt(item).src))];
export const TREASURE_CATALOG_ART_URLS = TREASURES.map(({ image }) => image).filter(
  (image) => !TREASURE_ART_URLS.includes(image),
);
