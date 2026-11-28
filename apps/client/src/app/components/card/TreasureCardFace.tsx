// 组件收口：牌面为纯展示，右栏及公开详情由各自容器提供交互。
import type { ComponentProps } from "react";
import { isSkillBook, type TreasureDef } from "@dafung/core/engine/treasures";
import { skillById } from "@dafung/core/engine/skills";
import { MatchCardAtlasArt, MatchCardFrame } from "./MatchCardFrame";
import { MATCH_CARD_ART_ATLAS } from "./jinnang-art";
import { TreasureArt } from "./TreasureArt";
import { treasureArtId } from "./treasure-art";
import "./treasure-card-face.css";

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

function TreasureIllustration({ treasure }: { treasure: TreasureDef }) {
  const id = treasureArtId(treasure.id);
  if (id === "zhuojiu" || id === "seal") {
    return (
      <MatchCardAtlasArt
        src={MATCH_CARD_ART_ATLAS}
        alt={treasure.name}
        column={id === "zhuojiu" ? 0 : 1}
        row={1}
      />
    );
  }
  if (V27_TREASURE_IMAGES.has(id)) {
    return <img src={`/assets/treasures/v27-${id}.webp`} alt="" draggable={false} />;
  }
  return <TreasureArt treasure={treasure} className="match-treasure-catalog-art" />;
}

interface TreasureCardFaceProps {
  treasure: TreasureDef;
  quantity?: number;
  size?: ComponentProps<typeof MatchCardFrame>["size"];
}

export function TreasureCardFace({ treasure, quantity = 1, size }: TreasureCardFaceProps) {
  const bookSkill = isSkillBook(treasure) ? skillById(treasure.skillId) : null;
  return (
    <MatchCardFrame
      className="match-treasure-card"
      size={size}
      name={bookSkill === null ? treasure.name : `《${bookSkill.name}》`}
      art={
        bookSkill === null ? (
          <TreasureIllustration treasure={treasure} />
        ) : (
          <>
            <img src="/assets/treasures/v27-skill-book.webp" alt="" draggable={false} />
            <span className="match-treasure-inscription" aria-hidden="true">
              {bookSkill.name}
            </span>
          </>
        )
      }
      corner={
        <>
          <span>{bookSkill === null ? `${treasure.level} 级` : "技能书"}</span>
          {quantity > 1 && <span className="match-treasure-quantity">×{quantity}</span>}
        </>
      }
    />
  );
}
