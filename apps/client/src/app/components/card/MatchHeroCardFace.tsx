import { heroById, type HeroDef } from "@dafung/core/engine/heroes";
import { Lihui } from "./HeroCardFace";
import { MatchCardAtlasArt, MatchCardFrame } from "./MatchCardFrame";
import { MATCH_CARD_ART_ATLAS } from "./jinnang-art";

const HERO_ATLAS_COLUMNS: ReadonlyMap<string, 2 | 3> = new Map([
  ["zhouyu", 2],
  ["huatuo", 3],
]);

const HERO_PORTRAITS: ReadonlyMap<string, string> = new Map([
  ["caopi", "/assets/heroes/v27-caopi.webp"],
  ["caoren", "/assets/heroes/v27-caoren.webp"],
  ["dengai", "/assets/heroes/v27-dengai.webp"],
  ["zhugeliang", "/assets/heroes/v27-zhugeliang.webp"],
]);

/** 对局名将沿用 V27 画稿。原型未画到的名将继续使用目录立绘。 */
export function MatchHeroPortrait({ hero: { id, name, image } }: { hero: HeroDef }) {
  const column = HERO_ATLAS_COLUMNS.get(id);
  if (column === undefined) return <Lihui src={HERO_PORTRAITS.get(id) ?? image} name={name} />;
  return (
    <div className="match-hero-atlas">
      <MatchCardAtlasArt src={MATCH_CARD_ART_ATLAS} alt={`${name}画像`} column={column} row={1} />
    </div>
  );
}

export function MatchHeroCardFace({
  heroId,
  size,
}: {
  heroId: string;
  size?: "standard" | "detail";
}) {
  const hero = heroById(heroId);
  return (
    <MatchCardFrame
      name={hero.name}
      size={size}
      className="match-card-hero"
      art={<MatchHeroPortrait hero={hero} />}
    />
  );
}
